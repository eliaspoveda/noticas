package com.grupico.noticas;

import android.app.Dialog;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.InputType;
import android.text.Spannable;
import android.text.SpannableString;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.text.style.ForegroundColorSpan;
import android.text.style.StyleSpan;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Full 1:1 Noticas task & note entry/editing screens matching `packages/board/src/task-screen.js`,
 * `note-screen.js`, and `image-views.js`:
 * - `.task-sheet`: keyboard-riding bottom sheet for a new task or a new note, in any list.
 * - `#task-screen.task-sheet-full`: full-screen auto-saving task editor with inline subtasks, links, images, reminder.
 * - `#note-screen`: full-screen reading/editing note screen with 120dp image gallery above title and auto-save/auto-delete.
 * - `dialog.image-viewer`: 97% black full-screen image viewer with counter, prev/next, and remove.
 */
final class TaskAndNoteScreens {

    private static final android.os.Handler imgMainHandler =
            new android.os.Handler(android.os.Looper.getMainLooper());

    interface Host {
        /** While the new-task sheet is open the keyboard lies over the board instead of resizing it. */
        default void setKeyboardOverlay(boolean on) {}
        ThemePalette palette();
        UiStyle.Fonts fonts();
        JSONObject currentBoard();
        boolean hapticsEnabled();
        boolean weekStartsMonday();
        boolean is24Hour();
        boolean isTabletMode();
        void dispatch(JSONObject action);
        /** Adds a new item together with its images, as one change: a note of only images is never saved without them. */
        void addItem(JSONObject add, List<ImageShrinker.Shrunk> images, Consumer<Boolean> onResult);
        /**
         * Takes an image off an item, with Undo shown over the open page. {@code onRestored} gets the item's images
         * once Undo has put it back.
         */
        void removeImage(JSONObject action, Consumer<JSONArray> onRestored);
        void attachStagedImages(String taskId, List<ImageShrinker.Shrunk> images, Runnable onDone);
        void loadImageAsync(String listSharedId, JSONObject imageRef, Consumer<byte[]> onLoaded);
        /**
         * `onPreparing` hears how many pictures were chosen, as they start being prepared; `onPicked` then always gets
         * the ones that could be read, which may be none.
         */
        void pickImagesForEditor(boolean takePhoto, int maxCount, java.util.function.IntConsumer onPreparing,
                Consumer<List<ImageShrinker.Shrunk>> onPicked);
        void openTaskById(String taskId);
        /**
         * Turns a task into a note ("note") or a note into a task ("task"), asking first when a task would lose its
         * subtasks (app.js turnItemKind, turnOpenItem). Once it has turned, {@code onTurned} updates the open
         * {@code page} in place while the card changes form on the board.
         */
        default void turnItemInto(String taskId, String kind, Dialog page, Runnable onTurned) {}
        /** Keeps an edited picture on this device as a new image and hands back its reference, or null if it couldn't. */
        void storeEditedImage(Bitmap edited, Consumer<JSONObject> onStored);
        default void registerOpenDialog(Dialog dialog, Runnable flushBeforeClose) {}
        default void registerPageKindSync(Dialog dialog, Runnable onKindChanged) {}
        default void unregisterOpenDialog(Dialog dialog) {}
    }

    /** Removes the image at {@code idx}; {@code onRestored}, which may be null, gets the images if Undo puts it back. */
    interface ImageRemover {
        void removeAt(int idx, Consumer<JSONArray> onRestored);
    }

    private TaskAndNoteScreens() {}

    // The core's limits (crates/noticas-core model.rs TITLE_LIMIT, DETAILS_LIMIT), counted in UTF-16 units as Java does.
    static final int TITLE_LIMIT = 1024;
    static final int DETAILS_LIMIT = 10_000;
    static final long EDIT_AUTOSAVE_DEBOUNCE_MS = 2_000L;

    /**
     * Whether a new task or note draft has enough valid content to be saved.
     * Tasks need a non-empty title or at least one image; notes can also be saved with only a description.
     */
    static boolean canSaveNewItem(String title, String details, int imageCount) {
        boolean hasTitle = title != null && !title.trim().isEmpty();
        boolean hasDetails = details != null && !details.trim().isEmpty();
        // Either a task or a note saves whenever it has a title, description, or image;
        // an untitled task with a description promotes its first line to the title (matching model.js toTask).
        return hasTitle || hasDetails || imageCount > 0;
    }

    /** Matches model.js promoteDetailsToTitle: promotes the first line of details into a task's title. */
    static String[] promoteDetailsToTitle(String rawDetails) {
        String trimmed = rawDetails != null ? rawDetails.trim() : "";
        if (trimmed.isEmpty()) return new String[]{"", ""};
        int nl = trimmed.indexOf('\n');
        String first = (nl >= 0 ? trimmed.substring(0, nl) : trimmed).trim().replaceFirst("^(?:\\u2022|[-*])\\s+", "");
        String rest = nl >= 0 ? trimmed.substring(nl + 1) : "";
        String overflow = "";
        if (first.length() > TITLE_LIMIT) {
            int cut = first.lastIndexOf(' ', TITLE_LIMIT);
            int limit = cut > 0 ? cut : TITLE_LIMIT;
            if (limit > 0 && limit < first.length() && Character.isHighSurrogate(first.charAt(limit - 1))) limit--;
            overflow = first.substring(limit).trim();
            first = first.substring(0, limit).trim();
        }
        StringBuilder detailsOut = new StringBuilder();
        if (!overflow.isEmpty()) detailsOut.append(overflow);
        if (!rest.isEmpty()) {
            if (detailsOut.length() > 0) detailsOut.append('\n');
            detailsOut.append(rest);
        }
        return new String[]{first, detailsOut.toString().trim()};
    }

    static String titleHint(boolean isNote) {
        return isNote ? "Title" : "Task";
    }

    static String detailsHint(boolean isNote) {
        return isNote ? "Note" : "Add description";
    }

    static int detailsTextSp(boolean isNote) {
        return isNote ? 17 : 15;
    }

    static float detailsLineHeightDp(boolean isNote) {
        return isNote ? 26f : 24f;
    }

    static int detailsPadVerticalDp(boolean isNote) {
        return isNote ? 9 : 10;
    }

    /** Active and completed subtasks of a parent task, preserving list order within each group. */
    static final class SubtaskPartition {
        final List<JSONObject> active;
        final List<JSONObject> completed;

        SubtaskPartition(List<JSONObject> active, List<JSONObject> completed) {
            this.active = active;
            this.completed = completed;
        }
    }

    static SubtaskPartition partitionSubtasks(JSONArray tasks, String parentId) {
        List<JSONObject> active = new ArrayList<>();
        List<JSONObject> completed = new ArrayList<>();
        if (tasks != null && parentId != null && !parentId.isEmpty()) {
            for (int i = 0; i < tasks.length(); i++) {
                JSONObject sub = tasks.optJSONObject(i);
                if (sub == null || !parentId.equals(sub.optString("parentId"))) continue;
                if (sub.optBoolean("done")) completed.add(sub);
                else active.add(sub);
            }
        }
        return new SubtaskPartition(active, completed);
    }

    /** Matches model.js normalizeNoteFields: moves a title-only note's title into details when there are no images. */
    static String[] normalizeNoteFields(String rawTitle, String rawDetails, int imageCount) {
        String t = rawTitle != null ? rawTitle.trim() : "";
        String d = rawDetails != null ? rawDetails.trim() : "";
        if (!t.isEmpty() && d.isEmpty() && imageCount <= 0) {
            return new String[]{"", t};
        }
        return new String[]{t, rawDetails != null ? rawDetails : ""};
    }

    // =========================================================================
    // 1. NEW TASK / NEW NOTE BOTTOM SHEET (`.task-sheet`, Section 2.1)
    // =========================================================================
    /**
     * The sheet for a new item. A button shows or hides its checkbox: with one it is a task, without one a note.
     * Subtasks are added once a task is saved.
     * It opens empty, or filled in for something shared to Noticas (app.js openTaskScreen, with or without a prefill).
     * {@code onClosed} gets the list the item was saved to and whether it was saved as a note, or null when discarded.
     */
    static void showNewItemSheet(
            Context ctx, String initialCategoryName, JSONObject initialList, boolean note, Host host,
            SharedTask.Prefill prefill, List<ImageShrinker.Shrunk> prefillImages,
            java.util.function.BiConsumer<String, Boolean> onClosed) {
        if (initialList == null) {
            if (onClosed != null) onClosed.accept(null, false);
            return;
        }
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();

        final String[] destCatName = {initialCategoryName != null ? initialCategoryName : "Category"};
        final JSONObject[] destList = {initialList};
        // A new item starts as the kind last saved to its list; switching lists adopts that list's kind until toggled.
        final boolean[] noteDraft = {note};
        final boolean[] kindPicked = {false};
        final JSONObject[] draftReminder = {null};
        final List<ImageShrinker.Shrunk> stagedImages = new ArrayList<>();
        final int[] preparing = {0};
        final String[] savedId = {null};

        // A tap above the sheet, swipe down, or Back saves a valid draft and closes an incomplete one, as on web.
        KeyboardBottomSheet kbs = new KeyboardBottomSheet(ctx, p);
        Dialog dialog = kbs.dialog;
        LinearLayout surface = kbs.surface;

        ScrollView scroll = UiStyle.bottomFadeScroll(ctx);
        scroll.setFillViewport(false);
        LinearLayout panel = new LinearLayout(ctx);
        panel.setOrientation(LinearLayout.VERTICAL);
        // .task-screen-panel: 12px 20px 0. Top row stays pinned above the scroll area so it never scrolls off screen.
        panel.setPadding(UiStyle.dp(ctx, 20), 0, UiStyle.dp(ctx, 20), 0);
        panel.setClipChildren(false);
        panel.setClipToPadding(false);
        scroll.addView(panel);

        // Top row: Category / List destination picker
        LinearLayout topRow = new LinearLayout(ctx);
        topRow.setOrientation(LinearLayout.HORIZONTAL);
        topRow.setGravity(Gravity.CENTER_VERTICAL);

        LinearLayout placeBtn = new LinearLayout(ctx);
        placeBtn.setOrientation(LinearLayout.HORIZONTAL);
        placeBtn.setGravity(Gravity.CENTER_VERTICAL);
        placeBtn.setMinimumHeight(UiStyle.dp(ctx, 44));
        NoticasIcons.IconView placeIcon = new NoticasIcons.IconView(
                ctx, categoryIconForList(host.currentBoard(), destList[0].optString("id")), 15f, p.muted);
        LinearLayout.LayoutParams pilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 15), UiStyle.dp(ctx, 15));
        pilp.rightMargin = UiStyle.dp(ctx, 6);
        placeBtn.addView(placeIcon, pilp);
        TextView placeText = new TextView(ctx);
        placeText.setTypeface(fonts.regular);
        placeText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        placeText.setSingleLine(true);
        placeText.setEllipsize(TextUtils.TruncateAt.END);
        placeBtn.addView(placeText, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        NoticasIcons.IconView placeChev = new NoticasIcons.IconView(ctx, "chevron-down", 16f, p.muted);
        LinearLayout.LayoutParams pclp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16));
        pclp.leftMargin = UiStyle.dp(ctx, 8);
        placeBtn.addView(placeChev, pclp);
        topRow.addView(placeBtn, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        topRow.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 18), UiStyle.dp(ctx, 20), 0);
        surface.addView(topRow, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // Title row: decorative checkbox + 17sp borderless title
        LinearLayout titleRow = new LinearLayout(ctx);
        titleRow.setOrientation(LinearLayout.HORIZONTAL);
        titleRow.setGravity(Gravity.TOP);
        LinearLayout.LayoutParams trlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        // Each row is a 44dp band with its text centred, the bands an even 12dp apart so a tap meant for one row
        // doesn't land on the next (styles.css #task-screen).
        trlp.topMargin = UiStyle.dp(ctx, 12);

        View decoCheck = new View(ctx);
        decoCheck.setBackground(UiStyle.surfaceBox(0x00000000, 0, p.foreground, UiStyle.dp(ctx, 1.6f), UiStyle.dp(ctx, p.surfaceStyle.radiusCheckDp)));
        LinearLayout.LayoutParams dclp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 17), UiStyle.dp(ctx, 17));
        dclp.topMargin = UiStyle.dp(ctx, 14);
        dclp.leftMargin = UiStyle.dp(ctx, 2);
        dclp.rightMargin = UiStyle.dp(ctx, 19);
        titleRow.addView(decoCheck, dclp);
        EditText titleInput = borderlessInput(ctx, p, fonts,
                noteDraft[0] ? italicHint(titleHint(true)) : titleHint(false), 17, true);
        // Primary field hints use p.muted; optional field hints (note title, task description) use p.subtle.
        titleInput.setHintTextColor(noteDraft[0] ? p.subtle : p.muted);
        fieldLines(ctx, titleInput, 22.1f, 11, 11, 44);
        titleInput.setImeOptions(EditorInfo.IME_ACTION_DONE);
        titleRow.addView(titleInput, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        panel.addView(titleRow, trlp);

        // Details row: 17sp in note mode (matching title), 15sp in task mode
        LinearLayout detailsRow = new LinearLayout(ctx);
        detailsRow.setOrientation(LinearLayout.HORIZONTAL);
        detailsRow.setGravity(Gravity.TOP);
        LinearLayout.LayoutParams drlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        drlp.topMargin = UiStyle.dp(ctx, 12);

        // The description, its links and images start at the panel's edge, under the checkbox, as on a note's page.

        EditText detailsInput = borderlessInput(ctx, p, fonts,
                noteDraft[0] ? detailsHint(true) : italicHint(detailsHint(false)),
                detailsTextSp(noteDraft[0]), false);
        detailsInput.setHintTextColor(noteDraft[0] ? p.muted : p.subtle);
        int initDetailsPad = detailsPadVerticalDp(noteDraft[0]);
        fieldLines(ctx, detailsInput, detailsLineHeightDp(noteDraft[0]), initDetailsPad, initDetailsPad, 44);
        attachBulletContinuation(detailsInput);
        detailsRow.addView(detailsInput, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        panel.addView(detailsRow, drlp);

        // Staged images strip (wraps cleanly as WrapRow matching saved galleries)
        LinearLayout imgStrip = new WrapRow(ctx, UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 8));
        imgStrip.setVisibility(View.GONE);
        LinearLayout.LayoutParams islp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        islp.topMargin = UiStyle.dp(ctx, 8);
        panel.addView(imgStrip, islp);

        // Footer: tools (checkbox, image, reminder) and right-aligned Save (.fullscreen-primary-action) on the same row.
        LinearLayout footer = new LinearLayout(ctx);
        footer.setOrientation(LinearLayout.HORIZONTAL);
        footer.setGravity(Gravity.CENTER_VERTICAL);
        footer.setClipChildren(false);
        footer.setClipToPadding(false);
        // .task-screen-footer: 6/20/16/20; text-only Save aligns 20dp from the right and ~30dp from the bottom.
        footer.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16));

        LinearLayout toolsRow = toolsRow(ctx);
        LinearLayout.LayoutParams trToolsLp = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        trToolsLp.leftMargin = -UiStyle.dp(ctx, 12);

        NoticasIcons.IconView addImgBtn = new NoticasIcons.IconView(ctx, "image", 22f, p.quietIcon);
        addImgBtn.setContentDescription("Add image");
        addImgBtn.setBackground(UiStyle.pressedToolbarSquare(ctx, p));
        toolsRow.addView(addImgBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));

        NoticasIcons.IconView checkboxBtn = addCheckboxTool(toolsRow, true, p);
        checkboxBtn.setBackground(UiStyle.pressedToolbarSquare(ctx, p));
        LinearLayout remRow = addReminderTool(toolsRow);
        footer.addView(toolsRow, trToolsLp);

        Button saveBtn = UiStyle.addSheetPrimaryButton(footer, "Save", p, fonts);

        View footerDivider = UiStyle.lineView(ctx, p.selection);
        footerDivider.setVisibility(View.INVISIBLE);
        View.OnLayoutChangeListener syncFooterDivider = (v, l, t, r, b, ol, ot, or, ob) ->
                footerDivider.setVisibility(panel.getHeight() > scroll.getHeight() ? View.VISIBLE : View.INVISIBLE);
        scroll.addOnLayoutChangeListener(syncFooterDivider);
        panel.addOnLayoutChangeListener(syncFooterDivider);

        surface.addView(scroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        surface.addView(footerDivider, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 1)));
        surface.addView(footer, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        Runnable syncSaveEnabled = () -> {
            String titleText = titleInput.getText().toString();
            boolean hasTitle = !titleText.trim().isEmpty();
            boolean valid = canSaveNewItem(titleText, detailsInput.getText().toString(), stagedImages.size());
            saveBtn.setEnabled(valid);
            saveBtn.setAlpha(valid ? 1f : 0.4f);
            if (hasTitle) {
                decoCheck.setBackground(UiStyle.surfaceBox(0x00000000, 0, p.foreground, UiStyle.dp(ctx, 1.6f), UiStyle.dp(ctx, p.surfaceStyle.radiusCheckDp)));
                titleInput.setHintTextColor(noteDraft[0] ? p.subtle : p.muted);
            }
        };

        final Runnable[] renderStagedImages = new Runnable[1];
        renderStagedImages[0] = () -> {
            imgStrip.removeAllViews();
            if (stagedImages.isEmpty() && preparing[0] == 0) {
                imgStrip.setVisibility(View.GONE);
                addImgBtn.setVisibility(View.VISIBLE);
                syncSaveEnabled.run();
                return;
            }
            imgStrip.setVisibility(View.VISIBLE);
            imgStrip.setPadding(0, 0, 0, 0);
            addImgBtn.setVisibility(stagedImages.size() + preparing[0] >= 10 ? View.GONE : View.VISIBLE);
            int size = UiStyle.dp(ctx, 88);
            float cardR = UiStyle.dp(ctx, p.surfaceStyle.radiusCardDp);
            for (int i = 0; i < stagedImages.size(); i++) {
                final int idx = i;
                ImageShrinker.Shrunk sh = stagedImages.get(i);
                FrameLayout tile = new FrameLayout(ctx);
                tile.setBackground(UiStyle.surfaceBox(p.card, 0, 0, 0, cardR));
                if (cardR > 0f) tile.setClipToOutline(true);
                tile.setClickable(true);
                tile.setFocusable(true);
                tile.setContentDescription("Open image");
                ImageView iv = new ImageView(ctx);
                iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
                Bitmap bmp = ImageShrinker.decodeSampled(sh.jpeg, size);
                if (bmp != null) iv.setImageBitmap(bmp);
                tile.addView(iv, new FrameLayout.LayoutParams(size, size));
                tile.setOnClickListener(v -> showStagedImageViewer(ctx, stagedImages, idx, host, renderStagedImages[0]));
                View badge = circularRemoveBadge(ctx, () -> {
                    stagedImages.remove(idx);
                    renderStagedImages[0].run();
                });
                tile.addView(badge);
                expandRemoveBadgeHitArea(tile, badge, ctx);
                imgStrip.addView(tile, new LinearLayout.LayoutParams(size, size));
            }
            addPreparingTiles(ctx, imgStrip, preparing[0], size, p);
            syncSaveEnabled.run();
        };

        final Runnable[] renderReminderRow = new Runnable[1];
        renderReminderRow[0] = () -> {
            remRow.removeAllViews();
            boolean isShared = !destList[0].optString("sharedId").isEmpty();
            buildReminderRowContent(ctx, remRow, p, fonts, draftReminder[0], false, host.is24Hour(), true,
                    () -> ReminderPickerDialog.show(ctx, draftReminder[0], isShared,
                            host.weekStartsMonday(), host.is24Hour(), host.hapticsEnabled(), p, fonts,
                            chosen -> {
                                draftReminder[0] = chosen;
                                renderReminderRow[0].run();
                            }),
                    () -> {
                        draftReminder[0] = null;
                        renderReminderRow[0].run();
                    });
        };

        Runnable syncMode = () -> {
            placeIcon.setIcon(categoryIconForList(host.currentBoard(), destList[0].optString("id")));
            placeText.setText(formatPlaceSpan(destCatName[0], destList[0].optString("name", "List"), p, fonts, false));
            boolean isNote = noteDraft[0];
            titleInput.setHint(isNote ? italicHint(titleHint(true)) : titleHint(false));
            titleInput.setHintTextColor(isNote ? p.subtle : p.muted);
            detailsInput.setHint(isNote ? detailsHint(true) : italicHint(detailsHint(false)));
            detailsInput.setHintTextColor(isNote ? p.muted : p.subtle);
            detailsInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, detailsTextSp(isNote));
            int detailsPad = detailsPadVerticalDp(isNote);
            fieldLines(ctx, detailsInput, detailsLineHeightDp(isNote), detailsPad, detailsPad, 44);
            titleInput.setTypeface(isNote ? fonts.bold : fonts.regular);
            int ime = isNote ? EditorInfo.IME_ACTION_NEXT : EditorInfo.IME_ACTION_DONE;
            if (titleInput.getImeOptions() != ime) {
                titleInput.setImeOptions(ime);
                android.view.inputmethod.InputMethodManager imm = (android.view.inputmethod.InputMethodManager)
                        ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm != null && titleInput.hasFocus()) imm.restartInput(titleInput);
            }
            slideDecoCheck(decoCheck, !isNote);
            drlp.leftMargin = isNote ? 0 : UiStyle.dp(ctx, 38);
            detailsRow.setLayoutParams(drlp);
            showCheckboxTool(checkboxBtn, !isNote, p);
            renderStagedImages[0].run();
            renderReminderRow[0].run();
            syncSaveEnabled.run();
        };
        checkboxBtn.setOnClickListener(v -> {
            noteDraft[0] = !noteDraft[0];
            kindPicked[0] = true;
            if (host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            syncMode.run();
            if (titleInput.getText().toString().trim().isEmpty()
                    && detailsInput.getText().toString().trim().isEmpty()) {
                (noteDraft[0] ? detailsInput : titleInput).requestFocus();
            }
        });
        syncMode.run();

        placeBtn.setOnClickListener(v -> PopoverMenus.showListPickerSheet(
                ctx, "Add to", host.currentBoard(), destList[0].optString("id"), p, fonts,
                (catName, pickedList) -> {
                    destCatName[0] = catName;
                    destList[0] = pickedList;
                    if (prefill == null && !kindPicked[0]) {
                        noteDraft[0] = SharedTask.lastKindIsNote(ctx, SharedTask.addedKindKey(pickedList.optString("id")));
                    }
                    syncMode.run();
                }));

        // Pictures still being prepared when the draft is saved join the saved item once addItem succeeds.
        final List<ImageShrinker.Shrunk> lateImages = new ArrayList<>();
        final boolean[] saved = new boolean[1];
        final boolean[] saving = new boolean[1];
        final boolean[] refused = new boolean[1];
        final java.util.function.BiConsumer<List<ImageShrinker.Shrunk>, Runnable> addStaged = (picked, done) -> {
            if (savedId[0] != null) host.attachStagedImages(savedId[0], picked, null);
            else if (saving[0]) lateImages.addAll(picked);
            else stagedImages.addAll(picked);
            done.run();
        };
        addImgBtn.setOnClickListener(v -> PopoverMenus.showImageSourceMenu(v, p, fonts,
                () -> pickImages(host, true, stagedImages.size(), preparing, renderStagedImages[0], addStaged),
                () -> pickImages(host, false, stagedImages.size(), preparing, renderStagedImages[0], addStaged)));

        TextWatcher watcher = new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void onTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void afterTextChanged(Editable s) { syncSaveEnabled.run(); }
        };
        titleInput.addTextChangedListener(watcher);
        detailsInput.addTextChangedListener(watcher);

        Runnable doSave = () -> {
            // The draft is saved once: a hardware Enter, or Save tapped while the page slides away, adds nothing more.
            if (saved[0] || saving[0]) return;
            refused[0] = false;
            String t = titleInput.getText().toString().trim();
            String d = detailsInput.getText().toString();
            // model.js newTaskFields / normalizeNoteFields: an untitled task promotes the first line of details,
            // while a title-only note without images moves its title into details.
            if (noteDraft[0]) {
                String[] normalized = normalizeNoteFields(t, d, stagedImages.size() + preparing[0]);
                t = normalized[0];
                d = normalized[1];
            } else if (t.isEmpty()) {
                if (!d.trim().isEmpty()) {
                    String[] promoted = promoteDetailsToTitle(d);
                    t = promoted[0];
                    d = promoted[1];
                } else if (!stagedImages.isEmpty()) {
                    t = newTaskTitle(t, stagedImages);
                }
            }
            if (!noteDraft[0] && t.isEmpty()) {
                titleInput.animate().translationX(UiStyle.dp(ctx, 5)).setDuration(60)
                        .withEndAction(() -> titleInput.animate().translationX(0).setDuration(60).start()).start();
                decoCheck.setBackground(UiStyle.surfaceBox(0x00000000, 0, p.danger, UiStyle.dp(ctx, 1.6f), UiStyle.dp(ctx, p.surfaceStyle.radiusCheckDp)));
                titleInput.setHintTextColor(p.danger);
                return;
            }
            if (noteDraft[0] && t.isEmpty() && d.trim().isEmpty() && stagedImages.isEmpty()) return;

            saving[0] = true;
            String newId = UUID.randomUUID().toString();
            String listId = destList[0].optString("id");
            try {
                JSONObject addAct = new JSONObject()
                        .put("type", "task.add")
                        .put("id", newId)
                        .put("listId", listId)
                        .put("title", t)
                        .put("details", d);
                if (noteDraft[0]) addAct.put("kind", "note");
                if (draftReminder[0] != null) {
                    addAct.put("reminder", draftReminder[0]);
                }
                host.addItem(addAct, new ArrayList<>(stagedImages), ok -> {
                    saving[0] = false;
                    if (Boolean.TRUE.equals(ok)) {
                        saved[0] = true;
                        savedId[0] = newId;
                        if (!lateImages.isEmpty()) {
                            List<ImageShrinker.Shrunk> toAttach = new ArrayList<>(lateImages);
                            lateImages.clear();
                            host.attachStagedImages(newId, toAttach, null);
                        }
                        if (host.hapticsEnabled()) saveBtn.performHapticFeedback(HapticFeedbackConstants.CONFIRM);
                        kbs.slideAway();
                    } else {
                        if (!lateImages.isEmpty()) {
                            stagedImages.addAll(lateImages);
                            lateImages.clear();
                            if (dialog.isShowing()) renderStagedImages[0].run();
                        }
                        savedId[0] = null;
                        refused[0] = true;
                    }
                });
            } catch (JSONException ignored) {
                saving[0] = false;
                savedId[0] = null;
            }
        };

        saveBtn.setOnClickListener(v -> doSave.run());
        titleInput.setOnEditorActionListener((v, actionId, ev) -> {
            // A hardware Enter comes as a key down and up; only the up acts.
            if (ev != null && ev.getAction() != android.view.KeyEvent.ACTION_UP) return true;
            if (actionId == EditorInfo.IME_ACTION_DONE || actionId == EditorInfo.IME_ACTION_NEXT
                    || (ev != null && ev.getKeyCode() == android.view.KeyEvent.KEYCODE_ENTER)) {
                if (noteDraft[0]) detailsInput.requestFocus();
                else doSave.run();
                return true;
            }
            return false;
        });

        final Dialog[] discardDlg = {null};
        Runnable requestClose = () -> {
            if (saving[0]) return;
            if (discardDlg[0] != null && discardDlg[0].isShowing()) return;
            if (refused[0]) {
                discardDlg[0] = UiStyle.showConfirmDialog(ctx, p, fonts,
                        noteDraft[0] ? "Discard current note?" : "Discard current task?",
                        "It couldn’t be saved, so discarding it loses what you typed.",
                        "Keep editing", "Discard", true, kbs::slideAway);
                return;
            }
            if (canSaveNewItem(titleInput.getText().toString(),
                    detailsInput.getText().toString(), stagedImages.size())) {
                doSave.run();
                return;
            }
            if (draftReminder[0] != null) {
                discardDlg[0] = UiStyle.showConfirmDialog(ctx, p, fonts,
                        noteDraft[0] ? "Discard current note?" : "Discard current task?",
                        "Are you sure that you want to discard the current draft?",
                        "Keep editing", "Discard", true, kbs::slideAway);
                return;
            }
            kbs.slideAway();
        };

        if (prefill != null) {
            titleInput.setText(prefill.title);
            detailsInput.setText(prefill.details);
            titleInput.setSelection(titleInput.length());
        }
        if (prefillImages != null && !prefillImages.isEmpty()) {
            stagedImages.addAll(prefillImages.subList(0, Math.min(10, prefillImages.size())));
            renderStagedImages[0].run();
        }
        syncSaveEnabled.run();
        host.registerOpenDialog(dialog, null);
        EditText initialFocus = (noteDraft[0]
                && titleInput.getText().toString().trim().isEmpty()
                && detailsInput.getText().toString().trim().isEmpty())
                ? detailsInput : titleInput;
        kbs.setOnCloseRequest(requestClose)
                .onKeyboardOverlay(host::setKeyboardOverlay)
                .onDismiss(() -> {
                    if (discardDlg[0] != null && discardDlg[0].isShowing()) {
                        try { discardDlg[0].dismiss(); } catch (Exception ignored) {}
                    }
                    host.unregisterOpenDialog(dialog);
                    if (onClosed != null) onClosed.accept(saved[0] ? destList[0].optString("id") : null, noteDraft[0]);
                })
                .show(initialFocus);
    }

    // =========================================================================
    // 2. FULL-SCREEN TASK EDITOR (`#task-screen.task-sheet-full`, Section 2.2)
    // =========================================================================
    static void showTaskScreen(
            Context ctx, String initialCategoryName, JSONObject initialList, JSONObject taskObj, Host host) {
        if (initialList == null || taskObj == null) return;
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();

        final String taskId = taskObj.optString("id");
        final String parentId = taskObj.optString("parentId", "");
        final boolean isSubtask = !parentId.isEmpty();
        final boolean[] asNote = {TaskOrder.isNote(taskObj)};
        final String[] curCatName = {initialCategoryName != null ? initialCategoryName : "Category"};
        final JSONObject[] curList = {initialList};
        final String[] savedTitle = {taskObj.optString("title", "")};
        final String[] savedDetails = {asNote[0]
                ? normalizeBulletsForDisplay(taskObj.optString("details", ""))
                : taskObj.optString("details", "")};
        final JSONObject[] curReminder = {taskObj.optJSONObject("reminder")};
        final JSONArray[] curImages = {copyJsonArray(taskObj.optJSONArray("images"))};
        final int[] preparing = {0};
        final boolean[] deletedOrClosed = {false};

        Dialog dialog = host.isTabletMode()
                ? new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar)
                : UiStyle.createFullScreenDialog(ctx, p.surface,
                WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
                        | WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN);

        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        if (host.isTabletMode()) {
            UiStyle.stylePanel(ctx, root, p, p.surface, p.surfaceStyle.surfaceGradientEnd, false);
        } else {
            root.setBackground(new ColorDrawable(p.surface));
        }

        // Sticky Header
        ItemHeader itemHeader = buildItemHeader(
                ctx, p, fonts, categoryIconForList(host.currentBoard(), curList[0].optString("id")),
                curCatName[0], curList[0].optString("name", "List"),
                asNote[0] ? "Note options" : "Task options", isSubtask);
        View backBtn = itemHeader.backBtn;
        View placeBtn = itemHeader.placeBtn;
        NoticasIcons.IconView placeIcon = itemHeader.placeIcon;
        TextView placeText = itemHeader.placeText;
        View menuBtn = itemHeader.menuBtn;
        root.addView(itemHeader.bar);

        // Scrollable Body
        ScrollView scroll = UiStyle.bottomFadeScroll(ctx);
        scroll.setFillViewport(true);
        LinearLayout panel = new LinearLayout(ctx);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 32));
        scroll.addView(panel);
        root.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // Subtask parent breadcrumb (if subtask)
        if (isSubtask) {
            String parentTitle = findTaskTitle(curList[0], parentId);
            LinearLayout parentLink = new LinearLayout(ctx);
            parentLink.setOrientation(LinearLayout.HORIZONTAL);
            parentLink.setGravity(Gravity.CENTER_VERTICAL);
            parentLink.setMinimumHeight(UiStyle.dp(ctx, 44));
            parentLink.setBackground(UiStyle.pressedControl(ctx, p));
            NoticasIcons.IconView cl = new NoticasIcons.IconView(ctx, "chevron-left", 16f, p.foreground);
            LinearLayout.LayoutParams cllp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16));
            cllp.rightMargin = UiStyle.dp(ctx, 6);
            parentLink.addView(cl, cllp);
            TextView pt = new TextView(ctx);
            pt.setText("Subtask of " + (parentTitle.isEmpty() ? "task" : parentTitle));
            pt.setTypeface(fonts.semiBold);
            pt.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            pt.setTextColor(p.foreground);
            parentLink.addView(pt);
            parentLink.setOnClickListener(v -> {
                dialog.dismiss();
                host.openTaskById(parentId);
            });
            LinearLayout.LayoutParams pllp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            pllp.topMargin = UiStyle.dp(ctx, 6);
            pllp.bottomMargin = UiStyle.dp(ctx, 12);
            panel.addView(parentLink, pllp);
        }

        // Title row with interactive checkbox
        LinearLayout titleRow = new LinearLayout(ctx);
        titleRow.setOrientation(LinearLayout.HORIZONTAL);
        titleRow.setGravity(Gravity.TOP);
        LinearLayout.LayoutParams trlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        // As on the sheet, the title is a 44dp band with its text centred, one 12dp step under the header's band.
        trlp.topMargin = UiStyle.dp(ctx, 4);

        TaskCheckboxView cb = new TaskCheckboxView(ctx, isSubtask);
        cb.bind(taskObj.optBoolean("done"), p, false, host.hapticsEnabled());
        LinearLayout.LayoutParams cblp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cblp.leftMargin = -UiStyle.dp(ctx, 10);
        cblp.rightMargin = UiStyle.dp(ctx, 8);
        titleRow.addView(cb, cblp);

        EditText titleInput = borderlessInput(ctx, p, fonts,
                asNote[0] ? italicHint(titleHint(true)) : titleHint(false), 17, true);
        // Primary field hints use p.muted; optional field hints (note title, task description) use p.subtle.
        titleInput.setHintTextColor(asNote[0] ? p.subtle : p.muted);
        titleInput.setText(savedTitle[0]);
        // The title: 17px on 22.1px lines, centred in a band at least 44px tall; it wraps with no line cap.
        fieldLines(ctx, titleInput, 22.1f, 11, 11, 44);
        titleRow.addView(titleInput, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        panel.addView(titleRow, trlp);

        // Details row
        LinearLayout detailsRow = new LinearLayout(ctx);
        detailsRow.setOrientation(LinearLayout.HORIZONTAL);
        detailsRow.setGravity(Gravity.TOP);
        LinearLayout.LayoutParams drlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        drlp.topMargin = UiStyle.dp(ctx, 12);

        // The description, its links and images start at the panel's edge, under the checkbox, as on a note's page.

        EditText detailsInput = borderlessInput(ctx, p, fonts,
                asNote[0] ? detailsHint(true) : italicHint(detailsHint(false)),
                detailsTextSp(asNote[0]), false);
        detailsInput.setHintTextColor(asNote[0] ? p.muted : p.subtle);
        detailsInput.setText(savedDetails[0]);
        // One 44px line that grows with the text.
        detailsInput.setMinLines(1);
        int initDetailsPad = detailsPadVerticalDp(asNote[0]);
        fieldLines(ctx, detailsInput, detailsLineHeightDp(asNote[0]), initDetailsPad, initDetailsPad, 44);
        attachBulletContinuation(detailsInput);
        detailsRow.addView(detailsInput, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        panel.addView(detailsRow, drlp);
        panel.setOnClickListener(v -> {
            if (!asNote[0]) return;
            detailsInput.requestFocus();
            detailsInput.setSelection(detailsInput.getText().length());
            android.view.inputmethod.InputMethodManager imm =
                    (android.view.inputmethod.InputMethodManager) ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.showSoftInput(detailsInput, android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT);
        });
        titleInput.setOnEditorActionListener((v, actionId, ev) -> {
            if (!asNote[0]) return false;
            boolean isEnter = ev != null && ev.getKeyCode() == KeyEvent.KEYCODE_ENTER && ev.getAction() == KeyEvent.ACTION_DOWN;
            if (actionId == EditorInfo.IME_ACTION_NEXT || isEnter) {
                detailsInput.requestFocus();
                return true;
            }
            return false;
        });

        // URL links row
        Runnable refreshLinks = addLinksRow(ctx, panel, p, fonts, titleInput, detailsInput);

        NoticasIcons.IconView addImgBtn = new NoticasIcons.IconView(ctx, "image", 22f, p.quietIcon);
        addImgBtn.setContentDescription("Add image");
        addImgBtn.setBackground(UiStyle.pressedToolbarSquare(ctx, p));

        // Image gallery
        // .image-field-images: wraps with an 8px gap.
        LinearLayout imgRow = new WrapRow(ctx, UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 8));
        LinearLayout.LayoutParams irlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        irlp.topMargin = UiStyle.dp(ctx, 8);
        panel.addView(imgRow, irlp);

        final Handler autoSaveHandler = new Handler(Looper.getMainLooper());
        final Runnable[] saveFieldsRef = {null};
        final java.util.Set<String> removedNoteImageIds = new java.util.HashSet<>();
        final Runnable[] refreshImages = new Runnable[1];
        refreshImages[0] = () -> {
            String shId = curList[0].optString("sharedId", "");
            populateImageGallery(ctx, imgRow, shId, curImages[0], preparing[0], 88, p, host, (idx, onRestored) -> {
                JSONObject removeAction = null;
                try {
                    removeAction = buildImageRemoveAction(taskId, curImages[0], idx);
                    if (asNote[0]) {
                        String rid = removeAction.optString("removeId", "");
                        if (!rid.isEmpty()) removedNoteImageIds.add(rid);
                    }
                } catch (JSONException ignored) {}
                curImages[0] = removeAtIndex(curImages[0], idx);
                if (asNote[0]) {
                    int remainingImages = countRemainingNoteImages(
                            findTaskInBoard(host.currentBoard(), taskId),
                            curImages[0],
                            removedNoteImageIds);
                    ImageRemoveAction act = decideNoteAfterImageRemoval(
                            remainingImages + preparing[0],
                            titleInput.getText().toString(),
                            detailsInput.getText().toString(),
                            savedTitle[0],
                            savedDetails[0]);
                    if (act == ImageRemoveAction.DELETE_NOTE) {
                        autoSaveHandler.removeCallbacksAndMessages(null);
                        deletedOrClosed[0] = true;
                        dialog.dismiss();
                        try {
                            host.dispatch(new JSONObject().put("type", "task.delete").put("id", taskId));
                        } catch (JSONException ignored) {}
                        return;
                    }
                    if (act == ImageRemoveAction.FLUSH_TEXT_THEN_UPDATE_IMAGES && saveFieldsRef[0] != null) {
                        autoSaveHandler.removeCallbacks(saveFieldsRef[0]);
                        saveFieldsRef[0].run();
                    }
                }
                if (removeAction != null) {
                    String rid = removeAction.optString("removeId", "");
                    host.removeImage(removeAction, restored -> {
                        removedNoteImageIds.remove(rid);
                        if (!dialog.isShowing()) return;
                        curImages[0] = copyJsonArray(restored);
                        refreshImages[0].run();
                        if (onRestored != null) onRestored.accept(restored);
                    });
                }
                refreshImages[0].run();
            }, (idx, edited) -> {
                if (deletedOrClosed[0]) return;
                curImages[0] = replaceAtIndex(curImages[0], idx, edited);
                try {
                    host.dispatch(new JSONObject()
                            .put("type", "task.images")
                            .put("id", taskId)
                            .put("images", curImages[0]));
                } catch (JSONException ignored) {}
                if (dialog.isShowing()) refreshImages[0].run();
            });
            addImgBtn.setVisibility(curImages[0].length() + preparing[0] >= 10 ? View.GONE : View.VISIBLE);
        };
        refreshImages[0].run();

        // Tools row, as on a new item's sheet: the item's checkbox, Add image, then the
        // reminder, its bell icon-only until one is set.
        LinearLayout toolsRow = toolsRow(ctx);
        LinearLayout.LayoutParams trToolsLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        trToolsLp.topMargin = UiStyle.dp(ctx, 10);
        trToolsLp.leftMargin = -UiStyle.dp(ctx, 12);
        toolsRow.addView(addImgBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));

        NoticasIcons.IconView checkboxBtn = addCheckboxTool(toolsRow, !asNote[0], p);
        checkboxBtn.setBackground(UiStyle.pressedToolbarSquare(ctx, p));
        LinearLayout remRow = addReminderTool(toolsRow);
        panel.addView(toolsRow, trToolsLp);

        // The subtask being typed in Add subtask, saved when the page closes as when the field loses focus.
        final List<Runnable> activeSubtaskFlushes = new ArrayList<>();
        final Runnable[] commitSubDraft = {null};
        final Runnable[] refreshReminder = new Runnable[1];
        refreshReminder[0] = () -> {
            remRow.removeAllViews();
            boolean isShared = !curList[0].optString("sharedId").isEmpty();
            buildReminderRowContent(ctx, remRow, p, fonts, curReminder[0], taskObj.optBoolean("done"), host.is24Hour(), true,
                    () -> ReminderPickerDialog.show(ctx, curReminder[0], isShared,
                            host.weekStartsMonday(), host.is24Hour(), host.hapticsEnabled(), p, fonts,
                            chosen -> {
                                curReminder[0] = chosen;
                                try {
                                    host.dispatch(new JSONObject()
                                            .put("type", "task.reminder")
                                            .put("id", taskId)
                                            .put("reminder", chosen != null ? chosen : JSONObject.NULL));
                                } catch (JSONException ignored) {}
                                refreshReminder[0].run();
                            }),
                    () -> {
                        curReminder[0] = null;
                        try {
                            host.dispatch(new JSONObject()
                                    .put("type", "task.reminder")
                                    .put("id", taskId)
                                    .put("reminder", JSONObject.NULL));
                        } catch (JSONException ignored) {}
                        refreshReminder[0].run();
                    });
        };
        refreshReminder[0].run();

        // Inline Subtasks section (for top-level tasks; hidden when shown as a note)
        final Runnable[] renderSubtasks = new Runnable[1];
        final LinearLayout[] subtasksColRef = {null};
        if (!isSubtask) {
            LinearLayout subtasksCol = new LinearLayout(ctx);
            subtasksColRef[0] = subtasksCol;
            subtasksCol.setOrientation(LinearLayout.VERTICAL);
            LinearLayout.LayoutParams sclp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            sclp.leftMargin = UiStyle.dp(ctx, 36);
            sclp.topMargin = UiStyle.dp(ctx, 8);
            // The handles reach to 8dp from the page's edge, and a lifted row may spill past the column.
            sclp.rightMargin = -UiStyle.dp(ctx, 12);
            subtasksCol.setClipChildren(false);
            panel.setClipChildren(false);
            panel.setClipToPadding(false);
            subtasksCol.setVisibility(asNote[0] ? View.GONE : View.VISIBLE);
            panel.addView(subtasksCol, sclp);

            final boolean[] refocusAddSubtask = {false};
            final Runnable scheduleSubtasksRender = () -> {
                if (!deletedOrClosed[0] && dialog.isShowing()) renderSubtasks[0].run();
            };
            renderSubtasks[0] = () -> {
                if (deletedOrClosed[0]) return;
                for (Runnable flushSub : new ArrayList<>(activeSubtaskFlushes)) {
                    flushSub.run();
                }
                activeSubtaskFlushes.clear();
                subtasksCol.removeAllViews();
                JSONObject freshList = findListInBoard(host.currentBoard(), curList[0].optString("id"));
                if (freshList != null) curList[0] = freshList;
                JSONArray tasks = curList[0].optJSONArray("tasks");
                // Subtasks of a list in manual order carry a handle to drag them into a new order (task-screen.js).
                // Order: active subtasks → Add subtask (+ nextRow) → completed subtasks.
                final boolean reorderable = "manual".equals(curList[0].optString("sortOrder", "manual"))
                        || curList[0].optString("sortOrder", "").isEmpty();
                final SubtaskPartition partition = partitionSubtasks(tasks, taskId);
                final List<JSONObject> activeSubs = partition.active;
                final List<JSONObject> completedSubs = partition.completed;
                final boolean showGrip = reorderable && activeSubs.size() >= 2;
                final List<View> subRows = new ArrayList<>();
                final List<String> subIds = new ArrayList<>();
                final java.util.function.BiConsumer<JSONObject, Boolean> addSubtaskRowView = (sub, rowHasGrip) -> {
                    final String subId = sub.optString("id");
                    final SubtaskEditTracker subTracker = new SubtaskEditTracker(sub.optString("title", ""));
                    LinearLayout sRow = new LinearLayout(ctx);
                    sRow.setOrientation(LinearLayout.HORIZONTAL);
                    // The box stays on the title's first line however many lines it wraps to, as the task's own
                    // box does (task-screen.js: the box centred in the first 48px, the title a 24px line in 12px).
                    sRow.setGravity(Gravity.TOP);
                    sRow.setMinimumHeight(UiStyle.dp(ctx, 48));
                    // The row reaches 12px left of the column, past the box, so the outline a lifted subtask
                    // draws stands clear of its box (.subtask-drag-ghost); the padding keeps the content in place.
                    sRow.setPadding(UiStyle.dp(ctx, 12), 0, rowHasGrip ? 0 : UiStyle.dp(ctx, 12), 0);

                    TaskCheckboxView scb = new TaskCheckboxView(ctx, true);
                    scb.bind(sub.optBoolean("done"), p, false, host.hapticsEnabled());
                    scb.setOnClickListener(v -> {
                        if (!scb.isChecked() && host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CONFIRM);
                        scb.animateToggleFeedback();
                        try {
                            host.dispatch(new JSONObject().put("type", "task.toggle").put("id", subId));
                        } catch (JSONException ignored) {}
                        autoSaveHandler.postDelayed(scheduleSubtasksRender, 180L);
                    });
                    LinearLayout.LayoutParams scblp = new LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    // The box 12.5px in from the column (its centre at 66.5px), the title at 88px.
                    scblp.leftMargin = -UiStyle.dp(ctx, 7.5f);
                    scblp.rightMargin = UiStyle.dp(ctx, 1.5f);
                    // The 44px box view centred on the first line, 24px down the row.
                    scblp.topMargin = UiStyle.dp(ctx, 2);
                    sRow.addView(scb, scblp);

                    EditText sEdit = borderlessInput(ctx, p, fonts, "Subtask", 15, true);
                    sEdit.setText(subTracker.savedTitle());
                    // 24px lines in 12px of padding, so the first line's middle is 24px down, level with the box.
                    sEdit.setPadding(0, UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 12));
                    sEdit.setMinHeight(UiStyle.dp(ctx, 48));
                    if (android.os.Build.VERSION.SDK_INT >= 28) sEdit.setLineHeight(UiStyle.sp(ctx, 24));
                    final NoticasIcons.IconView[] gripHolder = {null};
                    Runnable flushSubtask = () -> {
                        if (deletedOrClosed[0]) return;
                        String nt = subTracker.tryCommitNonEmpty(sEdit.getText().toString());
                        if (nt != null) {
                            if (gripHolder[0] != null) gripHolder[0].setContentDescription("Drag " + nt + " to reorder");
                            try {
                                host.dispatch(new JSONObject()
                                        .put("type", "task.edit").put("id", subId).put("title", nt));
                            } catch (JSONException ignored) {}
                        }
                    };
                    Runnable flushSubtaskOrRevert = () -> {
                        autoSaveHandler.removeCallbacks(flushSubtask);
                        if (deletedOrClosed[0]) return;
                        String raw = sEdit.getText().toString();
                        if (raw.trim().isEmpty()) {
                            sEdit.setText(subTracker.savedTitle());
                        } else {
                            flushSubtask.run();
                        }
                    };
                    activeSubtaskFlushes.add(flushSubtaskOrRevert);
                    sEdit.addTextChangedListener(new TextWatcher() {
                        @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
                        @Override public void onTextChanged(CharSequence s, int a, int b, int c) {}
                        @Override public void afterTextChanged(Editable s) {
                            if (deletedOrClosed[0]) return;
                            autoSaveHandler.removeCallbacks(flushSubtask);
                            autoSaveHandler.postDelayed(flushSubtask, EDIT_AUTOSAVE_DEBOUNCE_MS);
                        }
                    });
                    sEdit.setOnFocusChangeListener((v, hasFocus) -> {
                        if (!hasFocus) flushSubtaskOrRevert.run();
                    });
                    LinearLayout.LayoutParams selp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                    if (rowHasGrip) selp.rightMargin = UiStyle.dp(ctx, 10);
                    sRow.addView(sEdit, selp);
                    // Measured, not assumed: the box and handle are moved onto the middle of the title's first line
                    // as the font draws it. On the row, which lays out after all three are placed.
                    sRow.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
                        android.text.Layout tl = sEdit.getLayout();
                        if (tl == null) return;
                        android.graphics.Paint.FontMetrics fm = sEdit.getPaint().getFontMetrics();
                        float mid = sEdit.getTop() + sEdit.getTotalPaddingTop() + tl.getLineBaseline(0)
                                + (fm.ascent + fm.descent) / 2f;
                        for (int c = 0; c < sRow.getChildCount(); c++) {
                            View child = sRow.getChildAt(c);
                            if (child == sEdit) continue;
                            child.setTranslationY(mid - (child.getTop() + child.getHeight() / 2f));
                        }
                    });
                    if (rowHasGrip) {
                        final int subIdx = subIds.size();
                        final java.util.function.BiConsumer<Integer, Integer> moveSubtask = (from, to) -> {
                            if (from.equals(to) || from < 0 || to < 0 || from >= subIds.size() || to >= subIds.size()) return;
                            List<String> order = new ArrayList<>(subIds);
                            String moved = order.remove((int) from);
                            order.add((int) to, moved);
                            try {
                                JSONObject act = new JSONObject().put("type", "task.move").put("id", moved)
                                        .put("listId", curList[0].optString("id")).put("parentId", taskId);
                                if (to + 1 < order.size()) act.put("before", order.get(to + 1));
                                else act.put("after", order.get(to - 1));
                                host.dispatch(act);
                            } catch (JSONException ignored) {}
                            autoSaveHandler.postDelayed(scheduleSubtasksRender, 60L);
                        };
                        NoticasIcons.IconView grip = new NoticasIcons.IconView(ctx, "grip", 20f, p.fieldLine);
                        gripHolder[0] = grip;
                        grip.setContentDescription("Drag " + subTracker.savedTitle() + " to reorder");
                        UiStyle.setReorderAccessibilityActions(
                                grip,
                                subTracker.savedTitle(),
                                subIdx > 0 ? () -> moveSubtask.accept(subIdx, subIdx - 1) : null,
                                subIdx + 1 < activeSubs.size() ? () -> moveSubtask.accept(subIdx, subIdx + 1) : null);
                        LinearLayout.LayoutParams glp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48));
                        glp.gravity = Gravity.TOP;
                        sRow.addView(grip, glp);
                        attachSubtaskDrag(grip, sRow, subRows, p, host.hapticsEnabled(), moveSubtask);
                        subRows.add(sRow);
                        subIds.add(subId);
                    }
                    LinearLayout.LayoutParams srlp = new LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    srlp.leftMargin = -UiStyle.dp(ctx, 12);
                    subtasksCol.addView(sRow, srlp);
                };
                for (JSONObject sub : activeSubs) {
                    addSubtaskRowView.accept(sub, showGrip);
                }

                // Inline '+ Add subtask' row
                LinearLayout addSubRow = new LinearLayout(ctx);
                addSubRow.setOrientation(LinearLayout.HORIZONTAL);
                addSubRow.setGravity(Gravity.CENTER_VERTICAL);
                addSubRow.setMinimumHeight(UiStyle.dp(ctx, 48));
                addSubRow.setPadding(0, 0, UiStyle.dp(ctx, 12), 0);

                View qSq = new View(ctx);
                qSq.setBackground(UiStyle.surfaceBox(0x00000000, 0, p.quietIcon, UiStyle.dp(ctx, 1.6f), UiStyle.dp(ctx, p.surfaceStyle.radiusCheckDp)));
                // A 17px box in line with the subtasks' boxes, the words at 88px.
                LinearLayout.LayoutParams qslp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 17), UiStyle.dp(ctx, 17));
                qslp.leftMargin = UiStyle.dp(ctx, 4);
                qslp.rightMargin = UiStyle.dp(ctx, 13);
                addSubRow.addView(qSq, qslp);

                EditText newSub = borderlessInput(ctx, p, fonts, italicHint("Add subtask"), 15, true);
                fieldLines(ctx, newSub, 24f, 12, 12, 48);
                newSub.setImeOptions(EditorInfo.IME_ACTION_DONE);
                // Saves what's typed; `keepOpen` leaves the line focused and empty for the next, as Enter does.
                java.util.function.Consumer<Boolean> commit = keepOpen -> {
                    String st = newSub.getText().toString().trim();
                    if (st.isEmpty()) return;
                    try {
                        host.dispatch(new JSONObject()
                                .put("type", "task.subtask.add")
                                .put("listId", curList[0].optString("id"))
                                .put("parentId", taskId)
                                .put("title", st));
                    } catch (JSONException ignored) {}
                    newSub.setText("");
                    refocusAddSubtask[0] = keepOpen;
                    autoSaveHandler.postDelayed(scheduleSubtasksRender, 120L);
                };
                commitSubDraft[0] = () -> commit.accept(false);
                newSub.setOnEditorActionListener((v, actionId, ev) -> {
                    if (actionId == EditorInfo.IME_ACTION_DONE) {
                        if (newSub.getText().toString().trim().isEmpty()) newSub.clearFocus();
                        else commit.accept(true);
                        return true;
                    }
                    return false;
                });
                newSub.setOnFocusChangeListener((v, has) -> { if (!has) commit.accept(false); });
                addSubRow.addView(newSub, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                subtasksCol.addView(addSubRow);

                // Once the subtask being typed has a title, Add subtask grows in under it for the next, and hides
                // again if the title is erased so two empty "Add subtask" rows never stack. Pressing it saves this
                // one and opens the next.
                LinearLayout nextRow = new LinearLayout(ctx);
                nextRow.setOrientation(LinearLayout.HORIZONTAL);
                nextRow.setGravity(Gravity.CENTER_VERTICAL);
                nextRow.setMinimumHeight(UiStyle.dp(ctx, 48));
                View nSq = new View(ctx);
                nSq.setBackground(UiStyle.surfaceBox(0x00000000, 0, p.quietIcon, UiStyle.dp(ctx, 1.6f), UiStyle.dp(ctx, p.surfaceStyle.radiusCheckDp)));
                // A 17px box in line with the subtasks' boxes, the words at 88px.
                LinearLayout.LayoutParams nslp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 17), UiStyle.dp(ctx, 17));
                nslp.leftMargin = UiStyle.dp(ctx, 4);
                nslp.rightMargin = UiStyle.dp(ctx, 13);
                nextRow.addView(nSq, nslp);
                TextView nText = new TextView(ctx);
                nText.setText("Add subtask");
                nText.setTypeface(fonts.regular, Typeface.ITALIC);
                nText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                nText.setTextColor(p.subtle);
                nextRow.addView(nText, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                nextRow.setVisibility(View.GONE);
                nextRow.setOnClickListener(v -> {
                    commit.accept(true);
                    newSub.requestFocus();
                });
                subtasksCol.addView(nextRow);
                for (JSONObject sub : completedSubs) {
                    addSubtaskRowView.accept(sub, false);
                }
                newSub.addTextChangedListener(new TextWatcher() {
                    @Override public void beforeTextChanged(CharSequence c, int a, int b, int d) {}
                    @Override public void onTextChanged(CharSequence c, int a, int b, int d) {}
                    @Override public void afterTextChanged(Editable e) {
                        boolean hasText = !e.toString().trim().isEmpty();
                        if (!hasText) {
                            if (nextRow.getVisibility() == View.VISIBLE) {
                                nextRow.animate().cancel();
                                nextRow.setVisibility(View.GONE);
                            }
                            return;
                        }
                        if (nextRow.getVisibility() == View.VISIBLE) return;
                        nextRow.setVisibility(View.VISIBLE);
                        nextRow.setAlpha(0f);
                        nextRow.setTranslationY(-UiStyle.dp(ctx, 8));
                        nextRow.animate().alpha(1f).translationY(0).setDuration(150)
                                .setInterpolator(new android.view.animation.PathInterpolator(.2f, .8f, .2f, 1f)).start();
                    }
                });
                if (refocusAddSubtask[0]) {
                    refocusAddSubtask[0] = false;
                    newSub.requestFocus();
                }
            };
            renderSubtasks[0].run();
        }

        // Auto-save helper (flushes active subtasks, draft subtask, title, and details)
        Runnable saveFields = () -> {
            if (deletedOrClosed[0]) return;
            String nt;
            String nd;
            if (asNote[0]) {
                String rawTitle = titleInput.getText().toString().trim();
                String rawDetails = detailsInput.getText().toString();
                String[] normalized = normalizeNoteFields(
                        rawTitle, rawDetails, curImages[0].length() + preparing[0]);
                nt = normalized[0];
                nd = normalized[1];
            } else {
                nt = flushTaskEditTitle(titleInput.getText().toString(), savedTitle[0]);
                nd = detailsInput.getText().toString();
            }
            boolean titleChanged = !nt.equals(savedTitle[0]);
            boolean detailsChanged = !nd.equals(savedDetails[0]);
            if (titleChanged || detailsChanged) {
                savedTitle[0] = nt;
                savedDetails[0] = nd;
                try {
                    JSONObject edit = new JSONObject()
                            .put("type", "task.edit")
                            .put("id", taskId);
                    if (titleChanged) edit.put("title", nt);
                    if (detailsChanged) edit.put("details", nd);
                    host.dispatch(edit);
                } catch (JSONException ignored) {}
            }
        };
        saveFieldsRef[0] = saveFields;
        Runnable debouncedSave = () -> {
            if (deletedOrClosed[0]) return;
            if (asNote[0] && !shouldAutoSaveNote(titleInput.getText().toString(), detailsInput.getText().toString())) return;
            saveFields.run();
        };
        Runnable flushEdits = () -> {
            autoSaveHandler.removeCallbacksAndMessages(null);
            if (deletedOrClosed[0]) return;
            if (asNote[0]) {
                String nt = titleInput.getText().toString().trim();
                String nd = detailsInput.getText().toString();
                if (nt.isEmpty() && nd.trim().isEmpty() && curImages[0].length() == 0 && preparing[0] == 0) {
                    deletedOrClosed[0] = true;
                    try {
                        host.dispatch(new JSONObject().put("type", "task.delete").put("id", taskId));
                    } catch (JSONException ignored) {}
                    return;
                }
                saveFields.run();
                return;
            }
            for (Runnable flushSub : new ArrayList<>(activeSubtaskFlushes)) {
                flushSub.run();
            }
            if (commitSubDraft[0] != null) commitSubDraft[0].run();
            if (titleInput.getText().toString().trim().isEmpty()) {
                titleInput.setText(savedTitle[0]);
            }
            saveFields.run();
        };

        TextWatcher linkWatcher = new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void onTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void afterTextChanged(Editable s) {
                refreshLinks.run();
                if (!deletedOrClosed[0]) {
                    autoSaveHandler.removeCallbacks(debouncedSave);
                    autoSaveHandler.postDelayed(debouncedSave, EDIT_AUTOSAVE_DEBOUNCE_MS);
                }
            }
        };
        titleInput.addTextChangedListener(linkWatcher);
        detailsInput.addTextChangedListener(linkWatcher);

        Runnable syncKind = () -> {
            boolean isNote = asNote[0];
            titleInput.setHint(isNote ? italicHint(titleHint(true)) : titleHint(false));
            titleInput.setHintTextColor(isNote ? p.subtle : p.muted);
            detailsInput.setHint(isNote ? detailsHint(true) : italicHint(detailsHint(false)));
            detailsInput.setHintTextColor(isNote ? p.muted : p.subtle);
            detailsInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, detailsTextSp(isNote));
            int detailsPad = detailsPadVerticalDp(isNote);
            fieldLines(ctx, detailsInput, detailsLineHeightDp(isNote), detailsPad, detailsPad, 44);
            titleInput.setTypeface(isNote ? fonts.bold : fonts.regular);
            int ime = isNote ? EditorInfo.IME_ACTION_NEXT : EditorInfo.IME_ACTION_DONE;
            if (titleInput.getImeOptions() != ime) {
                titleInput.setImeOptions(ime);
                android.view.inputmethod.InputMethodManager imm = (android.view.inputmethod.InputMethodManager)
                        ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm != null && titleInput.hasFocus()) imm.restartInput(titleInput);
            }
            menuBtn.setContentDescription(isNote ? "Note options" : "Task options");
            slideTitleCheck(cb, !isNote);
            drlp.leftMargin = isNote ? 0 : UiStyle.dp(ctx, 38);
            detailsRow.setLayoutParams(drlp);
            showCheckboxTool(checkboxBtn, !isNote, p);
            if (!host.isTabletMode()) {
                UiStyle.cardPageParts(dialog, isNote ? null : cb, titleInput, detailsInput);
            }
            if (subtasksColRef[0] != null) {
                subtasksColRef[0].setVisibility(isNote ? View.GONE : View.VISIBLE);
                if (!isNote && renderSubtasks[0] != null) renderSubtasks[0].run();
            }
        };
        syncKind.run();

        Runnable syncFromBoard = () -> {
            if (deletedOrClosed[0]) return;
            JSONObject fresh = findTaskInBoard(host.currentBoard(), taskId);
            if (fresh == null) return;
            asNote[0] = TaskOrder.isNote(fresh);
            String nextTitle = fresh.optString("title", "");
            String nextDetails = asNote[0]
                    ? normalizeBulletsForDisplay(fresh.optString("details", ""))
                    : fresh.optString("details", "");
            if (!titleInput.getText().toString().equals(nextTitle)) titleInput.setText(nextTitle);
            if (!detailsInput.getText().toString().equals(nextDetails)) detailsInput.setText(nextDetails);
            savedTitle[0] = nextTitle;
            savedDetails[0] = nextDetails;
            cb.bind(fresh.optBoolean("done"), p, false, host.hapticsEnabled());
            syncKind.run();
        };

        cb.setOnClickListener(v -> {
            if (deletedOrClosed[0]) return;
            flushEdits.run();
            deletedOrClosed[0] = true;
            if (!cb.isChecked() && host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CONFIRM);
            cb.animateToggleFeedback();
            dialog.dismiss();
            try {
                host.dispatch(new JSONObject().put("type", "task.toggle").put("id", taskId));
            } catch (JSONException ignored) {}
        });

        bindMoveToList(ctx, host, placeBtn, placeIcon, placeText, p, fonts, taskId, curCatName, curList, curReminder,
                flushEdits, () -> {
                    refreshReminder[0].run();
                    if (!asNote[0] && renderSubtasks[0] != null) renderSubtasks[0].run();
                });

        final java.util.function.BiConsumer<List<ImageShrinker.Shrunk>, Runnable> attachPicked = (picked, done) -> {
            if (deletedOrClosed[0]) {
                done.run();
                return;
            }
            host.attachStagedImages(taskId, picked, () -> {
                if (!deletedOrClosed[0]) {
                    JSONObject fresh = findTaskInBoard(host.currentBoard(), taskId);
                    if (fresh != null) curImages[0] = copyJsonArray(fresh.optJSONArray("images"));
                }
                if (dialog.isShowing()) done.run();
            });
        };
        addImgBtn.setOnClickListener(v -> PopoverMenus.showImageSourceMenu(v, p, fonts,
                () -> pickImages(host, true, curImages[0].length(), preparing, refreshImages[0], attachPicked),
                () -> pickImages(host, false, curImages[0].length(), preparing, refreshImages[0], attachPicked)));

        // A due reminder on a note is marked done here, or from its notification. The page closes into its card,
        // where the change shows.
        Runnable reminderDone = () -> {
            if (deletedOrClosed[0]) return;
            flushEdits.run();
            boolean deleted = deletedOrClosed[0];
            deletedOrClosed[0] = true;
            Runnable finish = () -> {
                dialog.dismiss();
                JSONObject live = findTaskInBoard(host.currentBoard(), taskId);
                JSONObject now = live != null ? live.optJSONObject("reminder") : null;
                if (deleted || now == null || curReminder[0] == null
                        || !now.optString("date").equals(curReminder[0].optString("date"))
                        || !now.optString("time").equals(curReminder[0].optString("time"))) return;
                try {
                    host.dispatch(new JSONObject().put("type", "task.reminder-done").put("id", taskId));
                } catch (JSONException ignored) {}
            };
            if (deleted) finish.run();
            else UiStyle.shrinkIntoCard(dialog, finish);
        };

        Runnable turnItem = () -> {
            // Toggles the checkbox in place without closing or swapping dialogs.
            if (deletedOrClosed[0]) return;
            flushEdits.run();
            if (deletedOrClosed[0]) {
                dialog.dismiss();
                return;
            }
            host.turnItemInto(taskId, asNote[0] ? "task" : "note", dialog, syncFromBoard);
        };
        checkboxBtn.setOnClickListener(v -> turnItem.run());
        menuBtn.setOnClickListener(v -> PopoverMenus.showItemMenu(v, asNote[0],
                asNote[0] && ReminderFormatter.isOverdue(curReminder[0], false, System.currentTimeMillis()) ? reminderDone : null,
                p, fonts, () -> deleteAndSinkAway(host, dialog, autoSaveHandler, deletedOrClosed, taskId)));

        backBtn.setOnClickListener(v -> {
            flushEdits.run();
            boolean deleted = deletedOrClosed[0];
            deletedOrClosed[0] = true;
            if (deleted) UiStyle.sinkAway(dialog, dialog::dismiss);
            else UiStyle.shrinkIntoCard(dialog, dialog::dismiss);
        });
        host.registerOpenDialog(dialog, flushEdits);
        host.registerPageKindSync(dialog, syncFromBoard);
        dialog.setOnDismissListener(d -> {
            autoSaveHandler.removeCallbacksAndMessages(null);
            host.unregisterOpenDialog(dialog);
            UiStyle.revealHiddenCard();
            flushEdits.run();
        });
        if (dialog instanceof UiStyle.PageDialog) ((UiStyle.PageDialog) dialog).onBack = backBtn::performClick;

        dialog.setContentView(root);
        if (host.isTabletMode() && dialog.getWindow() != null) {
            Window w = dialog.getWindow();
            int maxW = Math.min(ctx.getResources().getDisplayMetrics().widthPixels - UiStyle.dp(ctx, 32), UiStyle.dp(ctx, 600));
            int maxH = ctx.getResources().getDisplayMetrics().heightPixels - UiStyle.dp(ctx, 64);
            w.setLayout(maxW, maxH);
            w.setBackgroundDrawable(new ColorDrawable(0x00000000));
            w.setDimAmount(0.44f);
            UiStyle.applyWindowBlur(w, ctx, p);
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN);
        }
        if (!host.isTabletMode()) {
            UiStyle.growFromCard(dialog);
        } else {
            UiStyle.forgetPendingCard();
            UiStyle.dialogIn(dialog, root);
        }
        UiStyle.show(dialog);
    }

    // =========================================================================
    // 4. FULL-SCREEN IMAGE VIEWER (`dialog.image-viewer`, Section 2.3)
    // =========================================================================
    private interface ImageViewerSource {
        int count();
        Object tokenAt(int index);
        void loadBytes(int index, Consumer<byte[]> onBytes);
        String downloadName(int index);
        boolean canEdit();
        boolean canRemove();
        void editAt(int index, Bitmap edited, java.util.function.IntConsumer onUpdated);
        void removeAt(int index, java.util.function.IntConsumer onUpdated);
    }

    static void showImageViewer(
            Context ctx, String listSharedId, JSONArray images, int startIndex,
            Host host, ImageRemover onRemoveAt, java.util.function.BiConsumer<Integer, JSONObject> onReplaceAt) {
        if (images == null || images.length() == 0) return;
        final JSONArray[] curArr = {copyJsonArray(images)};
        showImageViewerWithSource(ctx, startIndex, host, new ImageViewerSource() {
            @Override public int count() { return curArr[0].length(); }
            @Override public Object tokenAt(int i) { return curArr[0].optJSONObject(i); }
            @Override public void loadBytes(int i, Consumer<byte[]> onBytes) {
                JSONObject ref = curArr[0].optJSONObject(i);
                if (ref == null) onBytes.accept(null);
                else host.loadImageAsync(listSharedId, ref, onBytes);
            }
            @Override public String downloadName(int i) {
                JSONObject ref = curArr[0].optJSONObject(i);
                String id = ref != null ? ref.optString("id", "image") : "image";
                return "noticas-" + id.substring(0, Math.min(8, id.length())) + ".jpg";
            }
            @Override public boolean canEdit() { return onReplaceAt != null; }
            @Override public boolean canRemove() { return onRemoveAt != null; }
            @Override public void editAt(int i, Bitmap edited, java.util.function.IntConsumer onUpdated) {
                JSONObject ref = curArr[0].optJSONObject(i);
                if (ref == null || onReplaceAt == null) { edited.recycle(); return; }
                host.storeEditedImage(edited, stored -> {
                    if (stored == null) return;
                    int at = -1;
                    for (int k = 0; k < curArr[0].length(); k++) if (curArr[0].opt(k) == ref) at = k;
                    if (at < 0) return;
                    try { curArr[0].put(at, stored); } catch (JSONException ignored) { return; }
                    onReplaceAt.accept(at, stored);
                    onUpdated.accept(at);
                });
            }
            @Override public void removeAt(int i, java.util.function.IntConsumer onUpdated) {
                if (i < 0 || i >= curArr[0].length()) return;
                JSONObject ref = curArr[0].optJSONObject(i);
                String removedId = ref != null ? ref.optString("id", "") : "";
                curArr[0] = removeAtIndex(curArr[0], i);
                if (onRemoveAt != null) onRemoveAt.removeAt(i, restored -> {
                    // Undo brings the picture back on screen.
                    if (restored == null) return;
                    curArr[0] = copyJsonArray(restored);
                    int next = i;
                    for (int k = 0; k < curArr[0].length(); k++) {
                        JSONObject image = curArr[0].optJSONObject(k);
                        if (image != null && removedId.equals(image.optString("id", ""))) next = k;
                    }
                    onUpdated.accept(next);
                });
                onUpdated.accept(i);
            }
        });
    }

    /** Full-screen viewer and editor for staged (unsaved or shared) images on the new-item sheet. */
    private static void showStagedImageViewer(
            Context ctx, List<ImageShrinker.Shrunk> stagedImages, int startIndex, Host host, Runnable onChanged) {
        if (stagedImages == null || stagedImages.isEmpty()) return;
        showImageViewerWithSource(ctx, startIndex, host, new ImageViewerSource() {
            @Override public int count() { return stagedImages.size(); }
            @Override public Object tokenAt(int i) { return i >= 0 && i < stagedImages.size() ? stagedImages.get(i) : null; }
            @Override public void loadBytes(int i, Consumer<byte[]> onBytes) {
                ImageShrinker.Shrunk sh = i >= 0 && i < stagedImages.size() ? stagedImages.get(i) : null;
                onBytes.accept(sh != null ? sh.jpeg : null);
            }
            @Override public String downloadName(int i) { return "noticas-image-" + (i + 1) + ".jpg"; }
            @Override public boolean canEdit() { return true; }
            @Override public boolean canRemove() { return true; }
            @Override public void editAt(int i, Bitmap edited, java.util.function.IntConsumer onUpdated) {
                ImageShrinker.Shrunk target = i >= 0 && i < stagedImages.size() ? stagedImages.get(i) : null;
                if (target == null) { edited.recycle(); return; }
                ImageRepository.runDecode(() -> {
                    ImageShrinker.Shrunk next = null;
                    try {
                        ImageShrinker.Shrunk shrunk = ImageShrinker.shrinkBitmap(edited);
                        next = target.displayName != null
                                ? new ImageShrinker.Shrunk(shrunk.jpeg, shrunk.width, shrunk.height, target.displayName)
                                : shrunk;
                    } catch (java.io.IOException | RuntimeException ignored) {}
                    edited.recycle();
                    final ImageShrinker.Shrunk replacement = next;
                    imgMainHandler.post(() -> {
                        if (replacement == null) {
                            android.widget.Toast.makeText(ctx, "The image couldn’t be saved. Try again.",
                                    android.widget.Toast.LENGTH_SHORT).show();
                            return;
                        }
                        int at = stagedImages.indexOf(target);
                        if (at < 0) return;
                        stagedImages.set(at, replacement);
                        if (onChanged != null) onChanged.run();
                        onUpdated.accept(at);
                    });
                });
            }
            @Override public void removeAt(int i, java.util.function.IntConsumer onUpdated) {
                if (i < 0 || i >= stagedImages.size()) return;
                stagedImages.remove(i);
                if (onChanged != null) onChanged.run();
                onUpdated.accept(i);
            }
        });
    }

    private static void showImageViewerWithSource(Context ctx, int startIndex, Host host, ImageViewerSource source) {
        if (source.count() == 0) return;
        final Bitmap[] shownBitmap = {null};
        final byte[][] shownBytes = {null};
        final int[] curIdx = {Math.max(0, Math.min(startIndex, source.count() - 1))};

        Dialog d = UiStyle.createFullScreenDialog(ctx, 0xF7000000, WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN);
        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xF7000000);

        LinearLayout hdr = new LinearLayout(ctx);
        hdr.setOrientation(LinearLayout.HORIZONTAL);
        hdr.setGravity(Gravity.CENTER_VERTICAL);
        hdr.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 8));

        NoticasIcons.IconView closeBtn = new NoticasIcons.IconView(ctx, "close", 22f, 0xFFFFFFFF);
        closeBtn.setContentDescription("Close");
        closeBtn.setOnClickListener(v -> d.dismiss());
        hdr.addView(closeBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));

        TextView counter = new TextView(ctx);
        counter.setTypeface(host.fonts().regular);
        counter.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        counter.setTextColor(0xFFFFFFFF);
        counter.setGravity(Gravity.CENTER);
        hdr.addView(counter, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        float controlR = host.palette().surfaceStyle.radiusControlDp;
        NoticasIcons.IconView downloadBtn = new NoticasIcons.IconView(ctx, "download", 20f, 0xFFFFFFFF);
        downloadBtn.setContentDescription("Download image");
        downloadBtn.setBackground(UiStyle.pressedFillBox(ctx, 0x29FFFFFF, 0xFFFFFFFF, controlR));
        downloadBtn.setClickable(true);
        downloadBtn.setFocusable(true);
        hdr.addView(downloadBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));

        // Edit opens the picture editor; saved, the edited copy takes the picture's place (image-views.js edit).
        // Edit and Remove are named as well as drawn, on a light fill, so they stand out against the dark
        // (.image-viewer-action).
        View editBtn = viewerAction(ctx, host.fonts(), controlR, "edit", "Edit", "Edit image");
        editBtn.setVisibility(source.canEdit() ? View.VISIBLE : View.GONE);
        LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 44));
        elp.leftMargin = UiStyle.dp(ctx, 8);
        hdr.addView(editBtn, elp);

        View trashBtn = viewerAction(ctx, host.fonts(), controlR, "trash", "Remove", "Remove image");
        trashBtn.setVisibility(source.canRemove() ? View.VISIBLE : View.GONE);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 44));
        tlp.leftMargin = UiStyle.dp(ctx, 12);
        hdr.addView(trashBtn, tlp);
        root.addView(hdr);

        FrameLayout stage = new FrameLayout(ctx);
        stage.setClipChildren(true);
        // Pinch or double tap to zoom; a zoomed picture is dragged around.
        ZoomImageView photo = new ZoomImageView(ctx);
        stage.addView(photo, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        TextView statusTv = new TextView(ctx);
        statusTv.setTypeface(host.fonts().regular);
        statusTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        statusTv.setTextColor(0xFFFFFFFF);
        statusTv.setGravity(Gravity.CENTER);
        statusTv.setPadding(UiStyle.dp(ctx, 24), 0, UiStyle.dp(ctx, 24), 0);
        statusTv.setVisibility(View.GONE);
        FrameLayout.LayoutParams stlp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        stlp.gravity = Gravity.CENTER;
        stage.addView(statusTv, stlp);

        NoticasIcons.IconView prevBtn = new NoticasIcons.IconView(ctx, "chevron-left", 20f, 0xFFFFFFFF);
        prevBtn.setContentDescription("Previous image");
        FrameLayout.LayoutParams plp = new FrameLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44));
        plp.gravity = Gravity.START | Gravity.CENTER_VERTICAL;
        stage.addView(prevBtn, plp);

        NoticasIcons.IconView nextBtn = new NoticasIcons.IconView(ctx, "chevron-right", 20f, 0xFFFFFFFF);
        nextBtn.setContentDescription("Next image");
        FrameLayout.LayoutParams nlp = new FrameLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44));
        nlp.gravity = Gravity.END | Gravity.CENTER_VERTICAL;
        stage.addView(nextBtn, nlp);
        root.addView(stage, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        Runnable render = () -> {
            int total = source.count();
            if (total == 0) {
                d.dismiss();
                return;
            }
            curIdx[0] = Math.max(0, Math.min(curIdx[0], total - 1));
            counter.setText(total > 1 ? ((curIdx[0] + 1) + " / " + total) : "");
            prevBtn.setVisibility(total > 1 ? View.VISIBLE : View.GONE);
            nextBtn.setVisibility(total > 1 ? View.VISIBLE : View.GONE);
            prevBtn.setAlpha(curIdx[0] > 0 ? 1f : 0.35f);
            nextBtn.setAlpha(curIdx[0] < total - 1 ? 1f : 0.35f);
            photo.setImageDrawable(null);
            shownBitmap[0] = null;
            shownBytes[0] = null;
            downloadBtn.setAlpha(0.35f);
            downloadBtn.setEnabled(false);
            editBtn.setAlpha(0.35f);
            statusTv.setText("Loading the image…");
            statusTv.setVisibility(View.VISIBLE);
            Object token = source.tokenAt(curIdx[0]);
            if (token != null) {
                source.loadBytes(curIdx[0], bytes -> {
                    if (token != source.tokenAt(curIdx[0])) return;
                    if (bytes == null || bytes.length == 0) {
                        imgMainHandler.post(() -> {
                            if (d.isShowing() && token == source.tokenAt(curIdx[0])) {
                                statusTv.setText("This image isn’t on this device yet.");
                                statusTv.setVisibility(View.VISIBLE);
                            }
                        });
                        return;
                    }
                    ImageRepository.runDecode(() -> {
                        Bitmap bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                        imgMainHandler.post(() -> {
                            if (d.isShowing() && token == source.tokenAt(curIdx[0])) {
                                if (bmp == null) {
                                    statusTv.setText("This image couldn’t be opened.");
                                    statusTv.setVisibility(View.VISIBLE);
                                    return;
                                }
                                statusTv.setVisibility(View.GONE);
                                photo.setImageBitmap(bmp);
                                shownBitmap[0] = bmp;
                                shownBytes[0] = bytes;
                                downloadBtn.setAlpha(1f);
                                downloadBtn.setEnabled(true);
                                editBtn.setAlpha(1f);
                            }
                        });
                    });
                });
            }
        };

        Runnable goPrev = () -> { if (curIdx[0] > 0) { curIdx[0]--; render.run(); } };
        Runnable goNext = () -> { if (curIdx[0] < source.count() - 1) { curIdx[0]++; render.run(); } };
        prevBtn.setOnClickListener(v -> goPrev.run());
        nextBtn.setOnClickListener(v -> goNext.run());
        photo.setOnSwipe(goPrev, goNext);
        downloadBtn.setOnClickListener(v -> {
            byte[] bytes = shownBytes[0];
            if (bytes == null || bytes.length == 0) return;
            String name = source.downloadName(curIdx[0]);
            ImageRepository.runDecode(() -> {
                boolean saved = saveImageToPictures(ctx, name, bytes);
                imgMainHandler.post(() -> android.widget.Toast.makeText(
                        ctx, saved ? "Image saved." : "Couldn’t save image.", android.widget.Toast.LENGTH_SHORT).show());
            });
        });
        editBtn.setOnClickListener(v -> {
            Bitmap bmp = shownBitmap[0];
            if (bmp == null || !source.canEdit()) return;
            int idx = curIdx[0];
            ImageEditor.show(ctx, bmp, host.fonts(), edited -> source.editAt(idx, edited, nextIdx -> {
                if (!d.isShowing()) return;
                curIdx[0] = nextIdx;
                render.run();
            }));
        });
        trashBtn.setOnClickListener(v -> {
            if (!source.canRemove() || !d.isShowing()) return;
            source.removeAt(curIdx[0], nextIdx -> {
                if (!d.isShowing()) return;
                curIdx[0] = nextIdx;
                render.run();
            });
        });

        render.run();
        d.setContentView(root);
        host.registerOpenDialog(d, null);
        d.setOnDismissListener(dlg -> host.unregisterOpenDialog(d));
        UiStyle.show(d);
    }

    private static boolean saveImageToPictures(Context ctx, String filename, byte[] bytes) {
        android.content.ContentResolver resolver = ctx.getContentResolver();
        android.content.ContentValues values = new android.content.ContentValues();
        values.put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, filename);
        values.put(android.provider.MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
        values.put(android.provider.MediaStore.Images.Media.RELATIVE_PATH,
                android.os.Environment.DIRECTORY_PICTURES + "/Noticas");
        values.put(android.provider.MediaStore.Images.Media.IS_PENDING, 1);
        android.net.Uri uri = resolver.insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
        if (uri == null) return false;
        try (java.io.OutputStream out = resolver.openOutputStream(uri)) {
            if (out == null) {
                resolver.delete(uri, null, null);
                return false;
            }
            out.write(bytes);
            out.flush();
        } catch (java.io.IOException e) {
            resolver.delete(uri, null, null);
            return false;
        }
        android.content.ContentValues ready = new android.content.ContentValues();
        ready.put(android.provider.MediaStore.Images.Media.IS_PENDING, 0);
        resolver.update(uri, ready, null, null);
        return true;
    }

    // A header button of the image viewer with its icon and name, white on a 16% white fill (26% while pressed).
    private static View viewerAction(Context ctx, UiStyle.Fonts fonts, float radiusDp, String iconName, String label, String description) {
        LinearLayout b = new LinearLayout(ctx);
        b.setOrientation(LinearLayout.HORIZONTAL);
        b.setGravity(Gravity.CENTER_VERTICAL);
        b.setPadding(UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 16), 0);
        b.setBackground(UiStyle.pressedFillBox(ctx, 0x29FFFFFF, 0xFFFFFFFF, radiusDp));
        b.setClickable(true);
        b.setFocusable(true);
        b.setContentDescription(description);
        NoticasIcons.IconView icon = new NoticasIcons.IconView(ctx, iconName, 18f, 0xFFFFFFFF);
        icon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 18), UiStyle.dp(ctx, 18));
        ilp.rightMargin = UiStyle.dp(ctx, 8);
        b.addView(icon, ilp);
        TextView text = new TextView(ctx);
        text.setText(label);
        text.setTypeface(fonts.regular);
        text.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        text.setTextColor(0xFFFFFFFF);
        text.setSingleLine(true);
        text.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        b.addView(text);
        return b;
    }

    // ---- Shared helpers ----

    private static final class ItemHeader {
        final LinearLayout bar;
        final View backBtn, placeBtn, menuBtn;
        final NoticasIcons.IconView placeIcon;
        final TextView placeText;

        ItemHeader(LinearLayout bar, View backBtn, View placeBtn, NoticasIcons.IconView placeIcon, TextView placeText, View menuBtn) {
            this.bar = bar;
            this.backBtn = backBtn;
            this.placeBtn = placeBtn;
            this.placeIcon = placeIcon;
            this.placeText = placeText;
            this.menuBtn = menuBtn;
        }
    }

    private static String categoryIconForList(JSONObject board, String listId) {
        if (board == null || listId == null || listId.isEmpty()) return "tick";
        JSONArray cats = board.optJSONArray("categories");
        if (cats == null) return "tick";
        for (int i = 0; i < cats.length(); i++) {
            JSONObject cat = cats.optJSONObject(i);
            if (cat == null) continue;
            JSONArray lists = cat.optJSONArray("lists");
            if (lists == null) continue;
            for (int j = 0; j < lists.length(); j++) {
                JSONObject l = lists.optJSONObject(j);
                if (l != null && listId.equals(l.optString("id"))) {
                    return NoticasIcons.resolveCategoryIcon(cat);
                }
            }
        }
        return "tick";
    }

    private static ItemHeader buildItemHeader(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts,
            String catIconName, String catName, String listName, String menuDesc, boolean hidePlace) {
        LinearLayout header = new LinearLayout(ctx);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 4), 0);

        NoticasIcons.IconView backBtn = new NoticasIcons.IconView(ctx, "back", 22f, p.muted);
        backBtn.setContentDescription("Back");
        backBtn.setBackground(UiStyle.pressedToolbarSquare(ctx, p));
        header.addView(backBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));

        LinearLayout placeBtn = new LinearLayout(ctx);
        placeBtn.setOrientation(LinearLayout.HORIZONTAL);
        placeBtn.setGravity(Gravity.CENTER_VERTICAL);
        placeBtn.setMinimumHeight(UiStyle.dp(ctx, 44));
        placeBtn.setBackground(UiStyle.pressedControl(ctx, p));
        // main's header: the list button 4px after Back, its words 8px into it (at 64px), the chevron 8px after them.
        placeBtn.setPadding(UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 8), 0);
        NoticasIcons.IconView placeIcon = new NoticasIcons.IconView(ctx, catIconName, 15f, p.muted);
        LinearLayout.LayoutParams pilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 15), UiStyle.dp(ctx, 15));
        pilp.rightMargin = UiStyle.dp(ctx, 6);
        placeBtn.addView(placeIcon, pilp);
        TextView placeText = new TextView(ctx);
        placeText.setTypeface(fonts.regular);
        placeText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        placeText.setSingleLine(true);
        placeText.setEllipsize(TextUtils.TruncateAt.END);
        placeText.setText(formatPlaceSpan(catName, listName, p, fonts, false));
        placeBtn.addView(placeText);
        NoticasIcons.IconView placeChev = new NoticasIcons.IconView(ctx, "chevron-down", 16f, p.muted);
        LinearLayout.LayoutParams pclp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16));
        pclp.leftMargin = UiStyle.dp(ctx, 8);
        placeBtn.addView(placeChev, pclp);
        if (hidePlace) placeBtn.setVisibility(View.INVISIBLE);
        header.addView(placeBtn, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        NoticasIcons.IconView menuBtn = new NoticasIcons.IconView(ctx, "dots-vertical", 22f, p.muted);
        menuBtn.setContentDescription(menuDesc);
        menuBtn.setBackground(UiStyle.pressedToolbarSquare(ctx, p));
        header.addView(menuBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));
        return new ItemHeader(header, backBtn, placeBtn, placeIcon, placeText, menuBtn);
    }

    private static Runnable addLinksRow(
            Context ctx, LinearLayout parent, ThemePalette p, UiStyle.Fonts fonts,
            EditText titleInput, EditText detailsInput) {
        // .item-links: wraps compact domain-only pills with a 6px gap.
        LinearLayout linksRow = new WrapRow(ctx, UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 6));
        LinearLayout.LayoutParams lrlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lrlp.topMargin = UiStyle.dp(ctx, 8);
        parent.addView(linksRow, lrlp);
        Runnable refreshLinks = () -> populateLinkPills(ctx, linksRow, p, fonts,
                titleInput.getText().toString() + "\n" + detailsInput.getText().toString());
        refreshLinks.run();
        return refreshLinks;
    }

    private static void bindMoveToList(
            Context ctx, Host host, View placeBtn, NoticasIcons.IconView placeIcon, TextView placeText,
            ThemePalette p, UiStyle.Fonts fonts, String itemId,
            String[] curCatName, JSONObject[] curList, JSONObject[] curReminder,
            Runnable beforeMove, Runnable afterMove) {
        placeBtn.setOnClickListener(v -> PopoverMenus.showListPickerSheet(
                ctx, "Move to", host.currentBoard(), curList[0].optString("id"), p, fonts,
                (catName, pickedList) -> {
                    beforeMove.run();
                    String targetId = pickedList.optString("id");
                    if (!targetId.equals(curList[0].optString("id"))) {
                        try {
                            host.dispatch(new JSONObject()
                                    .put("type", "task.move")
                                    .put("id", itemId)
                                    .put("listId", targetId)
                                    .put("first", true));
                        } catch (JSONException ignored) {}
                        curCatName[0] = catName;
                        curList[0] = pickedList;
                        placeIcon.setIcon(categoryIconForList(host.currentBoard(), targetId));
                        placeText.setText(formatPlaceSpan(catName, pickedList.optString("name", "List"), p, fonts, false));
                        // A reminder on a shared list's item can't repeat.
                        if (!pickedList.optString("sharedId").isEmpty() && curReminder[0] != null) {
                            curReminder[0].remove("repeat");
                        }
                        afterMove.run();
                    }
                }));
    }

    private static void deleteAndSinkAway(
            Host host, Dialog dialog, Handler autoSaveHandler, boolean[] deletedOrClosed, String itemId) {
        if (deletedOrClosed[0]) return;
        autoSaveHandler.removeCallbacksAndMessages(null);
        deletedOrClosed[0] = true;
        UiStyle.sinkAway(dialog, dialog::dismiss);
        try {
            host.dispatch(new JSONObject().put("type", "task.delete").put("id", itemId));
        } catch (JSONException ignored) {}
    }

    /**
     * Dragging a subtask by its handle: the row lifts (2px accent outline, keeping its size) and follows the finger,
     * the others make room in 160ms, and on release it settles into its slot before onDrop(from, to) saves the order.
     */
    private static void attachSubtaskDrag(View handle, View row, List<View> rows, ThemePalette p, boolean haptics,
                                          java.util.function.BiConsumer<Integer, Integer> onDrop) {
        final android.view.animation.Interpolator move = new android.view.animation.PathInterpolator(.4f, 0f, .2f, 1f);
        handle.setOnTouchListener(new View.OnTouchListener() {
            float startY;
            int from = -1, target = -1;
            android.graphics.drawable.Drawable oldBg;
            android.view.ViewOutlineProvider oldOutlineProvider;

            @Override
            public boolean onTouch(View v, android.view.MotionEvent ev) {
                switch (ev.getActionMasked()) {
                    case android.view.MotionEvent.ACTION_DOWN: {
                        from = rows.indexOf(row);
                        if (from < 0) return false;
                        target = from;
                        startY = ev.getRawY();
                        v.getParent().requestDisallowInterceptTouchEvent(true);
                        if (haptics) v.performHapticFeedback(UiStyle.haptic("pickup"));
                        oldBg = row.getBackground();
                        oldOutlineProvider = row.getOutlineProvider();
                        row.setBackground(UiStyle.surfaceBox(
                                p.background, 0, p.accent, UiStyle.dp(v.getContext(), 2),
                                UiStyle.dp(v.getContext(), p.surfaceStyle.radiusCardDp)));
                        row.setElevation(0f);
                        // Lift above later siblings in draw order without casting a drop shadow.
                        row.setOutlineProvider(null);
                        row.setTranslationZ(1f);
                        return true;
                    }
                    case android.view.MotionEvent.ACTION_MOVE: {
                        if (from < 0) return false;
                        float dy = ev.getRawY() - startY;
                        row.setTranslationY(dy);
                        float center = row.getTop() + dy + row.getHeight() / 2f;
                        int t = 0;
                        for (int i = 0; i < rows.size(); i++) {
                            if (i == from) continue;
                            View o = rows.get(i);
                            if (o.getTop() + o.getHeight() / 2f < center) t++;
                        }
                        if (t != target) {
                            target = t;
                            if (haptics) v.performHapticFeedback(UiStyle.haptic("slot"));
                            int h = row.getHeight();
                            for (int i = 0; i < rows.size(); i++) {
                                if (i == from) continue;
                                float shift = 0;
                                if (from < target && i > from && i <= target) shift = -h;
                                else if (target < from && i >= target && i < from) shift = h;
                                View o = rows.get(i);
                                if (o.getTranslationY() != shift) {
                                    o.animate().translationY(shift).setDuration(160).setInterpolator(move).start();
                                }
                            }
                        }
                        return true;
                    }
                    case android.view.MotionEvent.ACTION_UP:
                    case android.view.MotionEvent.ACTION_CANCEL: {
                        if (from < 0) return false;
                        int f = from, to = target;
                        from = -1;
                        float slot = 0;
                        if (to > f) for (int i = f + 1; i <= to; i++) slot += rows.get(i).getHeight();
                        else for (int i = to; i < f; i++) slot -= rows.get(i).getHeight();
                        row.animate().translationY(slot).scaleX(1f).scaleY(1f).setDuration(160).setInterpolator(move)
                                .withEndAction(() -> {
                                    row.setTranslationZ(0f);
                                    row.setOutlineProvider(oldOutlineProvider);
                                    row.setElevation(0f);
                                    row.setBackground(oldBg);
                                    if (to == f) {
                                        for (View o : rows) o.setTranslationY(0);
                                    }
                                    onDrop.accept(f, to);
                                }).start();
                        return true;
                    }
                }
                return false;
            }
        });
    }

    /**
     * A field's lines as main's sheet sets them: `lineHeightPx` CSS lines with the text centred in each, `padTop` and
     * `padBottom` px around them, and at least `minHeightPx` tall.
     */
    private static void fieldLines(Context ctx, EditText et, float lineHeightPx, int padTop, int padBottom, int minHeightPx) {
        et.setIncludeFontPadding(false);
        android.graphics.Paint.FontMetrics fm = et.getPaint().getFontMetrics();
        float content = fm.descent - fm.ascent;
        float line = Math.max(UiStyle.dp(ctx, lineHeightPx), content);
        float capShift = UiStyle.capCenterFromTop(et.getPaint()) - content / 2f;
        float half = (line - content) / 2f - capShift;
        // The extra spacing goes under each line, the last one too, so the half that belongs above the first line
        // moves into the top padding and comes off the bottom.
        et.setLineSpacing(line - content, 1f);
        et.setPadding(0, Math.max(0, Math.round(UiStyle.dp(ctx, padTop) + half)), 0,
                Math.max(0, Math.round(UiStyle.dp(ctx, padBottom) - half)));
        et.setMinHeight(UiStyle.dp(ctx, minHeightPx));
    }

    private static SpannableString italicHint(String text) {
        SpannableString span = new SpannableString(text);
        span.setSpan(new StyleSpan(Typeface.ITALIC), 0, span.length(), Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
        return span;
    }

    private static EditText borderlessInput(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, CharSequence hint, int textSp, boolean singleLineTitle) {
        EditText et = new EditText(ctx);
        et.setHint(hint);
        et.setHintTextColor(p.subtle);
        et.setTextColor(p.foreground);
        et.setTypeface(fonts.regular);
        et.setTextSize(TypedValue.COMPLEX_UNIT_SP, textSp);
        et.setBackground(null);
        et.setPadding(0, UiStyle.dp(ctx, 6), 0, UiStyle.dp(ctx, 6));
        et.setGravity(Gravity.TOP | Gravity.START);
        if (singleLineTitle) {
            // One line of text that wraps: no newline key, so the keyboard shows Done or Next as the web input does.
            et.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
            et.setHorizontallyScrolling(false);
            et.setMaxLines(Integer.MAX_VALUE);
            et.setFilters(new android.text.InputFilter[]{
                    new android.text.InputFilter.LengthFilter(TITLE_LIMIT),
                    (source, start, end, dest, dstart, dend) -> {
                        for (int i = start; i < end; i++) {
                            char c = source.charAt(i);
                            if (c == '\n' || c == '\r') {
                                return source.subSequence(start, end).toString().replaceAll("[\\r\\n]+", " ");
                            }
                        }
                        return null;
                    }});
        } else {
            et.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
            et.setMinLines(2);
            et.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(DETAILS_LIMIT)});
        }
        return et;
    }

    /**
     * bullets.js on a soft keyboard: "- " or "* " at the start of a line becomes "• ", a new line after a bulleted one
     * starts the next bullet, a new line on an empty bullet ends the list, and deleting the space of a bullet takes the
     * bullet away. Keyboards send text rather than Enter keys, so this watches the text.
     */
    private static void attachBulletContinuation(EditText et) {
        et.addTextChangedListener(new TextWatcher() {
            private boolean busy;
            private int start, before, count;

            @Override public void beforeTextChanged(CharSequence s, int st, int c, int a) {}

            @Override
            public void onTextChanged(CharSequence s, int st, int b, int c) {
                start = st;
                before = b;
                count = c;
            }

            @Override
            public void afterTextChanged(Editable text) {
                if (busy) return;
                busy = true;
                try {
                    String v = text.toString();
                    if (count == 1 && before == 0 && start < v.length()) {
                        char ch = v.charAt(start);
                        int lineStart = v.lastIndexOf('\n', start - 1) + 1;
                        if (ch == '\n') {
                            String prev = v.substring(lineStart, start);
                            String indent = prev.substring(0, prev.length() - prev.replaceAll("^\\s+", "").length());
                            String body = prev.substring(indent.length());
                            if (body.startsWith("• ") && body.substring(2).trim().isEmpty()) {
                                // Enter on an empty bullet ends the list.
                                text.delete(lineStart + indent.length(), start + 1);
                            } else if (body.startsWith("• ")) {
                                text.insert(start + 1, indent + "• ");
                            }
                        } else if (ch == ' ' && start > lineStart) {
                            String head = v.substring(lineStart, start);
                            String trimmed = head.trim();
                            if ((trimmed.equals("-") || trimmed.equals("*")) && head.endsWith(trimmed)) {
                                text.replace(start - 1, start + 1, "• ");
                            }
                        }
                    } else if (count == 0 && before == 1 && start > 0 && start <= v.length()) {
                        // The space of "• " deleted: the bullet goes too.
                        int lineStart = v.lastIndexOf('\n', start - 1) + 1;
                        if (v.substring(lineStart, start).trim().equals("•") && v.charAt(start - 1) == '•') {
                            text.delete(start - 1, start);
                        }
                    }
                } finally {
                    busy = false;
                }
            }
        });
    }

    /** Replaces leading Markdown `- ` / `* ` bullets with `• ` on load (matching web bullets.js showBullets). */
    static String normalizeBulletsForDisplay(String text) {
        if (text == null || text.isEmpty()) return "";
        return text.replaceAll("(?m)^([ \\t]*)[-*] ", "$1• ");
    }

    /** "Category / List": the category muted and regular; the list at 600 (ink on a task's page, muted on a note's). */
    private static SpannableString formatPlaceSpan(String catName, String listName, ThemePalette p, UiStyle.Fonts fonts, boolean note) {
        String s = catName + " / " + listName;
        SpannableString span = new SpannableString(s);
        int sepEnd = Math.min(catName.length() + 3, s.length());
        span.setSpan(new ForegroundColorSpan(p.muted), 0, sepEnd, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
        span.setSpan(new ForegroundColorSpan(note ? p.muted : p.foreground), sepEnd, s.length(), Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
        if (android.os.Build.VERSION.SDK_INT >= 28) {
            span.setSpan(new android.text.style.TypefaceSpan(fonts.regular), 0, sepEnd, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
            span.setSpan(new android.text.style.TypefaceSpan(fonts.semiBold), sepEnd, s.length(),
                    Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        return span;
    }

    /** The row of an item's tools under its text: its checkbox, Add image and its reminder. */
    /** Shows or hides a new item's box, the title sliding over to make room for it (styles.css .task-sheet-note). */
    private static void slideDecoCheck(View box, boolean show) {
        Context ctx = box.getContext();
        LinearLayout.LayoutParams lp = (LinearLayout.LayoutParams) box.getLayoutParams();
        float from = lp.width / (float) UiStyle.dp(ctx, 17);
        float to = show ? 1f : 0f;
        if (box.getTag() instanceof android.animation.ValueAnimator running) running.cancel();
        java.util.function.Consumer<Float> set = f -> {
            lp.width = Math.round(UiStyle.dp(ctx, 17) * f);
            lp.leftMargin = Math.round(UiStyle.dp(ctx, 2) * f);
            lp.rightMargin = Math.round(UiStyle.dp(ctx, 19) * f);
            box.setAlpha(f);
            box.setLayoutParams(lp);
        };
        if (from == to || !box.isLaidOut() || !android.animation.ValueAnimator.areAnimatorsEnabled()) {
            set.accept(to);
            return;
        }
        android.animation.ValueAnimator anim = android.animation.ValueAnimator.ofFloat(from, to);
        anim.setDuration(200);
        anim.setInterpolator(new android.view.animation.PathInterpolator(.2f, .8f, .2f, 1f));
        anim.addUpdateListener(a -> set.accept((float) a.getAnimatedValue()));
        box.setTag(anim);
        anim.start();
    }

    /** Slides a saved item's interactive checkbox in or out beside the title without changing the row's 44dp height. */
    private static void slideTitleCheck(TaskCheckboxView cb, boolean show) {
        Context ctx = cb.getContext();
        int fullW = UiStyle.dp(ctx, 40);
        int fullLeft = -UiStyle.dp(ctx, 10);
        int fullRight = UiStyle.dp(ctx, 8);
        LinearLayout.LayoutParams lp = (LinearLayout.LayoutParams) cb.getLayoutParams();
        float from = cb.getVisibility() == View.GONE ? 0f : (lp.width > 0 ? lp.width / (float) fullW : 1f);
        float to = show ? 1f : 0f;
        if (cb.getTag() instanceof android.animation.ValueAnimator running) running.cancel();
        java.util.function.Consumer<Float> set = f -> {
            lp.width = f <= 0f ? 0 : Math.round(fullW * f);
            lp.leftMargin = Math.round(fullLeft * f);
            lp.rightMargin = Math.round(fullRight * f);
            cb.setAlpha(f);
            float s = 0.6f + 0.4f * f;
            cb.setScaleX(s);
            cb.setScaleY(s);
            cb.setLayoutParams(lp);
        };
        cb.setClickable(show);
        cb.setFocusable(show);
        if (from == to || !cb.isLaidOut() || !android.animation.ValueAnimator.areAnimatorsEnabled()) {
            cb.setVisibility(show ? View.VISIBLE : View.GONE);
            set.accept(to);
            return;
        }
        cb.setVisibility(View.VISIBLE);
        android.animation.ValueAnimator anim = android.animation.ValueAnimator.ofFloat(from, to);
        anim.setDuration(200);
        anim.setInterpolator(new android.view.animation.PathInterpolator(.2f, .8f, .2f, 1f));
        anim.addUpdateListener(a -> set.accept((float) a.getAnimatedValue()));
        final boolean[] cancelled = {false};
        anim.addListener(new android.animation.AnimatorListenerAdapter() {
            @Override public void onAnimationCancel(android.animation.Animator animation) {
                cancelled[0] = true;
            }
            @Override public void onAnimationEnd(android.animation.Animator animation) {
                if (!cancelled[0] && !show) cb.setVisibility(View.GONE);
            }
        });
        cb.setTag(anim);
        anim.start();
    }

    private static LinearLayout toolsRow(Context ctx) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        return row;
    }

    /** The button that shows or hides an item's checkbox (view.js checkboxToolHTML). */
    private static NoticasIcons.IconView addCheckboxTool(LinearLayout row, boolean on, ThemePalette p) {
        Context ctx = row.getContext();
        NoticasIcons.IconView tool = new NoticasIcons.IconView(ctx, "checkbox", 22f, p.quietIcon);
        showCheckboxTool(tool, on, p);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44));
        lp.rightMargin = UiStyle.dp(ctx, 4);
        // First in the row, where it never moves: Add image can go and the reminder grows.
        row.addView(tool, 0, lp);
        return tool;
    }

    private static void showCheckboxTool(NoticasIcons.IconView tool, boolean on, ThemePalette p) {
        tool.setTint(on ? p.accentText : p.quietIcon);
        tool.setContentDescription(on ? "Remove checkbox" : "Add checkbox");
    }

    private static LinearLayout addReminderTool(LinearLayout row) {
        Context ctx = row.getContext();
        // FrameLayout takes the exact remaining width so the WRAP_CONTENT reminder row shrinks and ellipsizes
        // when long, while keeping the clear button snug beside the pill when short.
        FrameLayout slot = new FrameLayout(ctx);
        LinearLayout reminder = new LinearLayout(ctx);
        reminder.setOrientation(LinearLayout.HORIZONTAL);
        reminder.setGravity(Gravity.CENTER_VERTICAL);
        reminder.setMinimumHeight(UiStyle.dp(ctx, 44));
        slot.addView(reminder, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.START | Gravity.CENTER_VERTICAL));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        lp.leftMargin = UiStyle.dp(ctx, 4);
        row.addView(slot, lp);
        return reminder;
    }

    private static void buildReminderRowContent(
            Context ctx, LinearLayout row, ThemePalette p, UiStyle.Fonts fonts,
            JSONObject reminder, boolean done, boolean is24h, boolean compactIconOnly,
            Runnable onPick, Runnable onClear) {
        boolean hasRem = reminder != null && !reminder.optString("date").isEmpty();
        long nowMs = System.currentTimeMillis();
        boolean overdue = hasRem && ReminderFormatter.isOverdue(reminder, done, nowMs);
        int tint = !hasRem ? p.quietIcon : (overdue ? p.danger : p.foreground);

        if (compactIconOnly && !hasRem) {
            NoticasIcons.IconView bell = new NoticasIcons.IconView(ctx, "bell", 22f, tint);
            bell.setContentDescription("Add reminder");
            bell.setBackground(UiStyle.pressedToolbarSquare(ctx, p));
            bell.setOnClickListener(v -> onPick.run());
            row.addView(bell, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));
            return;
        }

        LinearLayout pickGroup = new LinearLayout(ctx);
        pickGroup.setOrientation(LinearLayout.HORIZONTAL);
        pickGroup.setGravity(Gravity.CENTER_VERTICAL);
        pickGroup.setMinimumHeight(UiStyle.dp(ctx, 44));
        pickGroup.setBackground(UiStyle.pressedControl(ctx, p));
        pickGroup.setClickable(true);
        pickGroup.setFocusable(true);
        pickGroup.setOnClickListener(v -> onPick.run());

        // When a reminder is set, group the bell, date, and repeat icon inside one chip while keeping a 44dp tap target.
        LinearLayout content = pickGroup;
        if (hasRem) {
            LinearLayout pill = new LinearLayout(ctx);
            pill.setOrientation(LinearLayout.HORIZONTAL);
            pill.setGravity(Gravity.CENTER_VERTICAL);
            pill.setMinimumHeight(UiStyle.dp(ctx, 30));
            pill.setPadding(UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 4));
            pill.setBackground(UiStyle.surfaceBox(0x00000000, 0, overdue ? p.dangerBorderSoft : p.line,
                    UiStyle.dp(ctx, 1), UiStyle.dp(ctx, p.surfaceStyle.radiusChipDp)));
            LinearLayout.LayoutParams pillLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            pickGroup.addView(pill, pillLp);
            content = pill;
        }

        float bellDp = hasRem ? 15f : 20f;
        NoticasIcons.IconView bell = new NoticasIcons.IconView(ctx, "bell", bellDp, tint);
        if (hasRem) bell.setTranslationY(UiStyle.dp(ctx, 0.5f));
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, bellDp), UiStyle.dp(ctx, bellDp));
        blp.rightMargin = UiStyle.dp(ctx, hasRem ? 6 : 18);
        content.addView(bell, blp);

        TextView label = new TextView(ctx);
        label.setTypeface(fonts.regular);
        label.setSingleLine(true);
        label.setEllipsize(TextUtils.TruncateAt.END);
        String formatted = hasRem ? ReminderFormatter.format(reminder, nowMs, is24h) : "";
        if (hasRem) {
            label.setText(formatted);
            label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            label.setTextColor(tint);
        } else {
            label.setText("Add reminder");
            label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            label.setTextColor(p.subtle);
        }
        content.addView(label, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        JSONObject repObj = hasRem ? reminder.optJSONObject("repeat") : null;
        if (repObj != null) {
            NoticasIcons.IconView rep = new NoticasIcons.IconView(ctx, "repeat", 15f, tint);
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 15), UiStyle.dp(ctx, 15));
            rlp.leftMargin = UiStyle.dp(ctx, 6);
            content.addView(rep, rlp);
        }

        if (hasRem) {
            String desc = "Reminder " + formatted;
            if (repObj != null) desc += ", " + ReminderFormatter.describeRepeat(repObj);
            pickGroup.setContentDescription(desc + ". Change reminder");
        } else {
            pickGroup.setContentDescription("Add reminder");
        }
        row.addView(pickGroup, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        if (hasRem) {
            NoticasIcons.IconView clr = new NoticasIcons.IconView(ctx, "close", 20f, overdue ? p.danger : p.quietIcon);
            clr.setContentDescription("Remove reminder");
            clr.setBackground(UiStyle.pressedToolbarSquare(ctx, p));
            clr.setOnClickListener(v -> onClear.run());
            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44));
            row.addView(clr, clp);
        }
    }

    private static void populateLinkPills(
            Context ctx, LinearLayout container, ThemePalette p, UiStyle.Fonts fonts, String text) {
        // linkButtonsHTML: each website address in the texts once, as a compact domain-only pill.
        List<Links.Found> found = Links.distinct(text != null ? text : "");
        StringBuilder sig = new StringBuilder();
        sig.append(p.selection).append('|').append(p.hoverHighlight).append('|').append(p.detailInk);
        for (Links.Found link : found) sig.append('\n').append(link.href);
        String key = sig.toString();
        if (key.equals(container.getTag())) return;
        container.setTag(key);
        container.removeAllViews();
        if (found.isEmpty()) {
            container.setVisibility(View.GONE);
            return;
        }
        container.setVisibility(View.VISIBLE);
        for (Links.Found link : found) {
            View pill = Links.createPill(ctx, link.href, p, fonts, p.foreground, 30);
            container.addView(pill, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        }
    }

    private static void populateImageGallery(
            Context ctx, LinearLayout strip, String listSharedId, JSONArray images, int preparing, int sizeDp,
            ThemePalette p, Host host, ImageRemover onRemoveAt,
            java.util.function.BiConsumer<Integer, JSONObject> onReplaceAt) {
        strip.removeAllViews();
        if ((images == null || images.length() == 0) && preparing == 0) {
            strip.setVisibility(View.GONE);
            return;
        }
        strip.setVisibility(View.VISIBLE);
        int size = UiStyle.dp(ctx, sizeDp);
        float cardR = UiStyle.dp(ctx, p.surfaceStyle.radiusCardDp);
        for (int i = 0; images != null && i < images.length(); i++) {
            final int idx = i;
            JSONObject ref = images.optJSONObject(i);
            if (ref == null) continue;
            FrameLayout tile = new FrameLayout(ctx);
            tile.setBackground(UiStyle.surfaceBox(p.card, 0, 0, 0, cardR));
            if (cardR > 0f) tile.setClipToOutline(true);
            ImageView iv = new ImageView(ctx);
            iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
            tile.addView(iv, new FrameLayout.LayoutParams(size, size));
            host.loadImageAsync(listSharedId, ref, bytes -> {
                if (bytes != null && bytes.length > 0) {
                    ImageRepository.runDecode(() -> {
                        Bitmap bmp = ImageShrinker.decodeSampled(bytes, size);
                        if (bmp == null) return;
                        imgMainHandler.post(() -> {
                            if (iv.isAttachedToWindow()) iv.setImageBitmap(bmp);
                        });
                    });
                }
            });
            tile.setOnClickListener(v -> showImageViewer(ctx, listSharedId, images, idx, host, onRemoveAt, onReplaceAt));
            View badge = circularRemoveBadge(ctx, () -> onRemoveAt.removeAt(idx, null));
            tile.addView(badge);
            expandRemoveBadgeHitArea(tile, badge, ctx);
            LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(size, size);
            if (!(strip instanceof WrapRow)) tlp.rightMargin = UiStyle.dp(ctx, 8);
            strip.addView(tile, tlp);
        }
        addPreparingTiles(ctx, strip, preparing, size, p);
    }

    /** Pictures still being prepared show as placeholders after the others. */
    private static void addPreparingTiles(Context ctx, LinearLayout strip, int count, int size, ThemePalette p) {
        for (int i = 0; i < count; i++) {
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(size, size);
            if (!(strip instanceof WrapRow)) lp.rightMargin = UiStyle.dp(ctx, 8);
            strip.addView(new PreparingImageView(ctx, p), lp);
        }
    }

    /**
     * Lets the person choose pictures for an item that has `have`. `preparing` counts the ones not there yet, from
     * when they are chosen until `add` has put them on the item and run what it was given.
     */
    private static void pickImages(Host host, boolean takePhoto, int have, int[] preparing, Runnable render,
            java.util.function.BiConsumer<List<ImageShrinker.Shrunk>, Runnable> add) {
        int[] chosen = {0};
        host.pickImagesForEditor(takePhoto, 10 - have - preparing[0], count -> {
            chosen[0] = count;
            preparing[0] += count;
            render.run();
        }, picked -> add.accept(picked, () -> {
            preparing[0] -= chosen[0];
            render.run();
        }));
    }

    private static View circularRemoveBadge(Context ctx, Runnable onRemove) {
        FrameLayout badge = new FrameLayout(ctx);
        int s = UiStyle.dp(ctx, 24);
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(0x9E000000);
        badge.setBackground(bg);
        NoticasIcons.IconView x = new NoticasIcons.IconView(ctx, "close", 14f, 0xFFFFFFFF);
        badge.addView(x, new FrameLayout.LayoutParams(s, s, Gravity.CENTER));
        badge.setOnClickListener(v -> onRemove.run());
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(s, s, Gravity.TOP | Gravity.END);
        lp.topMargin = UiStyle.dp(ctx, 4);
        lp.rightMargin = UiStyle.dp(ctx, 4);
        badge.setLayoutParams(lp);
        return badge;
    }

    /** Matches web `.image-remove::after { inset: -8px }` (40x40dp tap target around 24x24dp visual badge). */
    private static void expandRemoveBadgeHitArea(FrameLayout tile, View badge, Context ctx) {
        int extra = UiStyle.dp(ctx, 8);
        tile.post(() -> {
            android.graphics.Rect hit = new android.graphics.Rect();
            badge.getHitRect(hit);
            hit.inset(-extra, -extra);
            tile.setTouchDelegate(new android.view.TouchDelegate(hit, badge));
        });
    }

    private static JSONArray copyJsonArray(JSONArray src) {
        JSONArray out = new JSONArray();
        if (src != null) {
            for (int i = 0; i < src.length(); i++) out.put(src.opt(i));
        }
        return out;
    }

    private static JSONArray replaceAtIndex(JSONArray src, int at, JSONObject with) {
        JSONArray out = new JSONArray();
        if (src != null) {
            for (int i = 0; i < src.length(); i++) out.put(i == at ? with : src.opt(i));
        }
        return out;
    }

    static JSONArray removeAtIndex(JSONArray src, int removeIdx) {
        JSONArray out = new JSONArray();
        if (src != null) {
            for (int i = 0; i < src.length(); i++) {
                if (i != removeIdx) out.put(src.opt(i));
            }
        }
        return out;
    }

    static JSONObject buildImageRemoveAction(String taskId, JSONArray before, int removeIdx) throws JSONException {
        JSONObject ref = before != null ? before.optJSONObject(removeIdx) : null;
        String removedId = ref != null ? ref.optString("id", "") : "";
        JSONObject action = new JSONObject().put("type", "task.images").put("id", taskId);
        if (!removedId.isEmpty()) {
            return action.put("removeId", removedId);
        }
        return action.put("images", removeAtIndex(before, removeIdx));
    }

    static int countRemainingNoteImages(JSONObject liveTask, JSONArray localAfterRemove, java.util.Set<String> removedIds) {
        if (liveTask != null) {
            JSONArray liveImages = liveTask.optJSONArray("images");
            if (liveImages != null) {
                int count = 0;
                for (int i = 0; i < liveImages.length(); i++) {
                    JSONObject img = liveImages.optJSONObject(i);
                    String id = img != null ? img.optString("id", "") : "";
                    if (removedIds == null || !removedIds.contains(id)) count++;
                }
                return count;
            }
        }
        return localAfterRemove != null ? localAfterRemove.length() : 0;
    }

    private static String findTaskTitle(JSONObject list, String taskId) {
        JSONArray tasks = list != null ? list.optJSONArray("tasks") : null;
        if (tasks == null) return "";
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            if (t != null && taskId.equals(t.optString("id"))) return t.optString("title", "");
        }
        return "";
    }

    private static JSONObject findListInBoard(JSONObject board, String listId) {
        if (board == null) return null;
        JSONArray cats = board.optJSONArray("categories");
        if (cats == null) return null;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            JSONArray ls = c != null ? c.optJSONArray("lists") : null;
            if (ls == null) continue;
            for (int j = 0; j < ls.length(); j++) {
                JSONObject l = ls.optJSONObject(j);
                if (l != null && listId.equals(l.optString("id"))) return l;
            }
        }
        return null;
    }

    enum ImageRemoveAction {
        DELETE_NOTE,
        FLUSH_TEXT_THEN_UPDATE_IMAGES,
        UPDATE_IMAGES_ONLY
    }

    static ImageRemoveAction decideNoteAfterImageRemoval(
            int remainingImages,
            String liveTitle,
            String liveDetails,
            String savedTitle,
            String savedDetails) {
        String nt = liveTitle != null ? liveTitle.trim() : "";
        String nd = liveDetails != null ? liveDetails : "";
        if (remainingImages == 0 && nt.isEmpty() && nd.trim().isEmpty()) {
            return ImageRemoveAction.DELETE_NOTE;
        }
        if (remainingImages == 0 && !nt.isEmpty() && nd.trim().isEmpty()) {
            return ImageRemoveAction.FLUSH_TEXT_THEN_UPDATE_IMAGES;
        }
        String st = savedTitle != null ? savedTitle : "";
        String sd = savedDetails != null ? savedDetails : "";
        if (!nt.equals(st) || !nd.equals(sd)) {
            return ImageRemoveAction.FLUSH_TEXT_THEN_UPDATE_IMAGES;
        }
        return ImageRemoveAction.UPDATE_IMAGES_ONLY;
    }

    private static final Pattern NON_MEANINGFUL_IMAGE_NAME = Pattern.compile(
            "^(?:image|blob|\\d+|[\\da-f]{8}-[\\da-f]{4}-[\\da-f]{4}-[\\da-f]{4}-[\\da-f]{12}|[\\da-f]{16,}|(?:img|pxl|dsc|dcim|mvimg|vid)[_-]?\\d[\\d_-]*(?:[_-]?wa\\d+)?)$",
            Pattern.CASE_INSENSITIVE);

    /** Matches model.js imageTitleFromFile: strips path and final extension, drops auto-generated names. */
    static String imageTitleFromFile(String fileName) {
        if (fileName == null || fileName.isEmpty()) return "";
        int slash = Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\'));
        String leaf = slash >= 0 ? fileName.substring(slash + 1) : fileName;
        int dot = leaf.lastIndexOf('.');
        String stem = dot >= 0 ? leaf.substring(0, dot) : leaf;
        String base = stem.replaceAll("[\\r\\n]+", " ").trim();
        if (base.isEmpty() || NON_MEANINGFUL_IMAGE_NAME.matcher(base).matches()) return "";
        if (base.length() > TITLE_LIMIT) {
            int cut = Character.isHighSurrogate(base.charAt(TITLE_LIMIT - 1))
                    ? TITLE_LIMIT - 1 : TITLE_LIMIT;
            base = base.substring(0, cut).trim();
        }
        return base;
    }

    /** Matches model.js newTaskTitle: typed title, single image's filename or "Image", or "<n> images". */
    static String newTaskTitle(String rawTitle, List<ImageShrinker.Shrunk> images) {
        String typed = rawTitle != null ? rawTitle.trim() : "";
        if (!typed.isEmpty()) return typed;
        int count = images != null ? images.size() : 0;
        if (count <= 0) return "";
        if (count > 1) return count + " images";
        ImageShrinker.Shrunk only = images.get(0);
        String fromFile = imageTitleFromFile(only != null ? only.displayName : null);
        return fromFile.isEmpty() ? "Image" : fromFile;
    }

    static String flushTaskEditTitle(String rawTitle, String savedTitle) {
        String nt = rawTitle != null ? rawTitle.trim() : "";
        return nt.isEmpty() ? (savedTitle != null ? savedTitle : "") : nt;
    }

    static boolean shouldAutoSaveNote(String rawTitle, String rawDetails) {
        String nt = rawTitle != null ? rawTitle.trim() : "";
        String nd = rawDetails != null ? rawDetails.trim() : "";
        return !nt.isEmpty() || !nd.isEmpty();
    }

    static final class SubtaskEditTracker {
        private String savedTitle;

        SubtaskEditTracker(String initialTitle) {
            this.savedTitle = initialTitle != null ? initialTitle : "";
        }

        String savedTitle() {
            return savedTitle;
        }

        /**
         * Returns the trimmed new title and updates `savedTitle` when non-empty and changed;
         * returns null when unchanged or empty (so callers leave focus intact while typing or restore on blur).
         */
        String tryCommitNonEmpty(String rawTitle) {
            String nt = rawTitle != null ? rawTitle.trim() : "";
            if (nt.isEmpty() || nt.equals(savedTitle)) {
                return null;
            }
            savedTitle = nt;
            return nt;
        }
    }

    private static JSONObject findTaskInBoard(JSONObject board, String taskId) {
        if (board == null) return null;
        JSONArray cats = board.optJSONArray("categories");
        if (cats == null) return null;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            JSONArray ls = c != null ? c.optJSONArray("lists") : null;
            if (ls == null) continue;
            for (int j = 0; j < ls.length(); j++) {
                JSONObject l = ls.optJSONObject(j);
                JSONArray ts = l != null ? l.optJSONArray("tasks") : null;
                if (ts == null) continue;
                for (int k = 0; k < ts.length(); k++) {
                    JSONObject t = ts.optJSONObject(k);
                    if (t != null && taskId.equals(t.optString("id"))) return t;
                }
            }
        }
        return null;
    }
}
