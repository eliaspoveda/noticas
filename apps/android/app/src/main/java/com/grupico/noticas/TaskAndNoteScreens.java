package com.grupico.noticas;

import android.app.Dialog;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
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
    private static final java.util.concurrent.ExecutorService imgDecodePool =
            java.util.concurrent.Executors.newFixedThreadPool(2, r -> {
                Thread t = new Thread(r, "noticas-screen-img");
                t.setDaemon(true);
                return t;
            });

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
        void addItem(JSONObject add, List<ImageShrinker.Shrunk> images);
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
         * subtasks (app.js turnItemKind). Once confirmed, {@code close} closes the item's page and runs
         * the runnable it is given when the page is gone; the card then changes form on the board, with Undo.
         */
        default void turnItemInto(String taskId, String kind, Consumer<Runnable> close) {}
        /** Keeps an edited picture on this device as a new image and hands back its reference, or null if it couldn't. */
        void storeEditedImage(Bitmap edited, Consumer<JSONObject> onStored);
        default void registerOpenDialog(Dialog dialog, Runnable flushBeforeClose) {}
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
    static final long EDIT_AUTOSAVE_DEBOUNCE_MS = 500L;

    // =========================================================================
    // 1. NEW TASK / NEW NOTE BOTTOM SHEET (`.task-sheet`, Section 2.1)
    // =========================================================================
    /**
     * The sheet for a new item, which starts as a note or a task and can be switched to the other until it is saved.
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
        // A list holds tasks and notes alike: the draft stays the kind picked, whichever list it goes to.
        final boolean[] noteDraft = {note};
        final JSONObject[] draftReminder = {null};
        final List<ImageShrinker.Shrunk> stagedImages = new ArrayList<>();
        final int[] preparing = {0};
        final String[] savedId = {null};
        final List<EditText> subtaskInputs = new ArrayList<>();

        // A tap above the sheet or Back asks before a draft with anything in it goes, as the web sheet does.
        final Runnable[] closeRequest = {null};
        Dialog dialog = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar) {
            @Override
            public boolean onTouchEvent(android.view.MotionEvent ev) {
                if (ev.getAction() == android.view.MotionEvent.ACTION_OUTSIDE
                        || (ev.getAction() == android.view.MotionEvent.ACTION_UP && isOutside(ev))) {
                    if (closeRequest[0] != null) closeRequest[0].run();
                    return true;
                }
                return super.onTouchEvent(ev);
            }

            private boolean isOutside(android.view.MotionEvent ev) {
                View decor = getWindow() != null ? getWindow().getDecorView() : null;
                if (decor == null) return false;
                int slop = android.view.ViewConfiguration.get(ctx).getScaledWindowTouchSlop();
                float x = ev.getX(), y = ev.getY();
                return x < -slop || y < -slop || x > decor.getWidth() + slop || y > decor.getHeight() + slop;
            }

            @Override
            public void onBackPressed() {
                if (closeRequest[0] != null) closeRequest[0].run();
                else super.onBackPressed();
            }
        };
        dialog.setCanceledOnTouchOutside(false);
        // The sheet slides away 200ms cubic(.3,0,1,1) as the web's does, and can be swiped down to close it
        // (sheet-swipe.js: starts past 10px downward, closes past 30% of its height or a 0.4px/ms flick).
        final boolean[] leaving = {false};
        final View[] mover = new View[1];
        final Runnable slideAway = () -> {
            if (leaving[0]) return;
            leaving[0] = true;
            View focused = dialog.getCurrentFocus();
            if (focused != null) {
                android.view.inputmethod.InputMethodManager imm =
                        (android.view.inputmethod.InputMethodManager) ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm != null) imm.hideSoftInputFromWindow(focused.getWindowToken(), 0);
            }
            View root = mover[0];
            if (root == null || root.getHeight() == 0 || dialog.getWindow() == null) { dialog.dismiss(); return; }
            Window win = dialog.getWindow();
            float startDim = win.getAttributes().dimAmount;
            android.animation.ValueAnimator out = android.animation.ValueAnimator.ofFloat(0f, 1f);
            out.setDuration(200);
            out.setInterpolator(new android.view.animation.PathInterpolator(.3f, 0f, 1f, 1f));
            float from = root.getTranslationY();
            out.addUpdateListener(a -> {
                float f = (float) a.getAnimatedValue();
                root.setTranslationY(from + (root.getHeight() - from) * f);
                WindowManager.LayoutParams lp = win.getAttributes();
                lp.dimAmount = startDim * (1f - f);
                win.setAttributes(lp);
            });
            out.addListener(new android.animation.AnimatorListenerAdapter() {
                @Override public void onAnimationEnd(android.animation.Animator a) { dialog.dismiss(); }
            });
            out.start();
        };
        LinearLayout surface = new LinearLayout(ctx) {
            private float downX, downY, lastY;
            private long lastT;
            private float velocity;
            private boolean dragging;

            private boolean scrolledDown(View v, float x, float y) {
                if (v instanceof ScrollView) {
                    ScrollView sv = (ScrollView) v;
                    if (sv.getScrollY() > 0) return true;
                    if (sv.getChildCount() > 0 && sv.getChildAt(0).getHeight() > sv.getHeight()) return true;
                }
                if (v.canScrollVertically(-1) || v.canScrollVertically(1)) return true;
                if (v instanceof ViewGroup) {
                    ViewGroup g = (ViewGroup) v;
                    for (int i = 0; i < g.getChildCount(); i++) {
                        View c = g.getChildAt(i);
                        if (x >= c.getLeft() && x < c.getRight() && y >= c.getTop() && y < c.getBottom()
                                && scrolledDown(c, x - c.getLeft() + c.getScrollX(), y - c.getTop() + c.getScrollY())) return true;
                    }
                }
                return false;
            }

            @Override
            public boolean onInterceptTouchEvent(android.view.MotionEvent ev) {
                switch (ev.getActionMasked()) {
                    case android.view.MotionEvent.ACTION_DOWN:
                        downX = ev.getRawX(); downY = ev.getRawY(); lastY = downY; lastT = ev.getEventTime();
                        velocity = 0; dragging = false;
                        if (scrolledDown(this, ev.getX(), ev.getY())) downY = Float.NaN;
                        break;
                    case android.view.MotionEvent.ACTION_MOVE:
                        if (Float.isNaN(downY) || leaving[0]) break;
                        float dy = ev.getRawY() - downY, dx = ev.getRawX() - downX;
                        float start = UiStyle.dp(ctx, 10);
                        if (Math.abs(dx) < start && Math.abs(dy) < start) break;
                        if (dy <= Math.abs(dx)) { downY = Float.NaN; break; }
                        dragging = true;
                        downY = ev.getRawY();
                        return true;
                }
                return false;
            }

            @Override
            public boolean onTouchEvent(android.view.MotionEvent ev) {
                if (!dragging) return super.onTouchEvent(ev);
                View root = this;
                switch (ev.getActionMasked()) {
                    case android.view.MotionEvent.ACTION_MOVE: {
                        long dt = ev.getEventTime() - lastT;
                        if (dt > 0) velocity = (ev.getRawY() - lastY) / dt / getResources().getDisplayMetrics().density;
                        lastY = ev.getRawY(); lastT = ev.getEventTime();
                        float d = Math.max(0, ev.getRawY() - downY);
                        root.setTranslationY(d);
                        WindowManager.LayoutParams lp = dialog.getWindow().getAttributes();
                        lp.dimAmount = .44f * (1f - Math.min(1f, d / Math.max(1, root.getHeight())));
                        dialog.getWindow().setAttributes(lp);
                        return true;
                    }
                    case android.view.MotionEvent.ACTION_UP:
                    case android.view.MotionEvent.ACTION_CANCEL: {
                        dragging = false;
                        float d = root.getTranslationY();
                        boolean far = d > root.getHeight() * .3f;
                        boolean flicked = velocity > .4f;
                        boolean closing = ev.getActionMasked() == android.view.MotionEvent.ACTION_UP
                                && velocity >= -.2f && (far || flicked);
                        if (closing && closeRequest[0] != null) closeRequest[0].run();
                        if (!leaving[0]) {
                            // A sheet that stays, as when a draft asks first, springs back.
                            root.animate().translationY(0).setDuration(200)
                                    .setInterpolator(new android.view.animation.PathInterpolator(.2f, .8f, .2f, 1f))
                                    .setUpdateListener(a -> {
                                        WindowManager.LayoutParams lp = dialog.getWindow().getAttributes();
                                        lp.dimAmount = .44f * (1f - Math.min(1f, root.getTranslationY() / Math.max(1, root.getHeight())));
                                        dialog.getWindow().setAttributes(lp);
                                    }).start();
                        }
                        return true;
                    }
                }
                return true;
            }
        };
        surface.setOrientation(LinearLayout.VERTICAL);
        surface.setBackgroundColor(p.background);
        mover[0] = surface;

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

        final TextView[] kindBtns = new TextView[2];
        Runnable syncKindButtons = () -> {
            for (int i = 0; i < 2; i++) {
                boolean active = (i == 1) == noteDraft[0];
                kindBtns[i].setBackgroundColor(active ? p.primaryFill : 0x00000000);
                kindBtns[i].setTextColor(active ? p.primaryInk : p.muted);
                kindBtns[i].setSelected(active);
            }
        };
        LinearLayout kindGroup = new LinearLayout(ctx);
        kindGroup.setOrientation(LinearLayout.HORIZONTAL);
        kindGroup.setBackground(UiStyle.sharpBox(0x00000000, p.line, UiStyle.dp(ctx, 1)));
        int pad1 = UiStyle.dp(ctx, 1);
        kindGroup.setPadding(pad1, pad1, pad1, pad1);
        String[] labels = {"Task", "Note"};
        for (int i = 0; i < 2; i++) {
            TextView btn = new TextView(ctx);
            btn.setText(labels[i]);
            btn.setTypeface(fonts.medium);
            btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            btn.setGravity(Gravity.CENTER);
            btn.setMinHeight(UiStyle.dp(ctx, 32));
            btn.setPadding(UiStyle.dp(ctx, 10), 0, UiStyle.dp(ctx, 10), 0);
            btn.setClickable(true);
            btn.setFocusable(true);
            kindBtns[i] = btn;
            kindGroup.addView(btn, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 32)));
        }
        LinearLayout.LayoutParams klp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        klp.leftMargin = UiStyle.dp(ctx, 8);
        topRow.addView(kindGroup, klp);

        topRow.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 4));
        surface.addView(topRow, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // Title row: decorative checkbox + 17sp borderless title
        LinearLayout titleRow = new LinearLayout(ctx);
        titleRow.setOrientation(LinearLayout.HORIZONTAL);
        titleRow.setGravity(Gravity.TOP);
        LinearLayout.LayoutParams trlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        trlp.topMargin = UiStyle.dp(ctx, 10);

        View decoCheck = new View(ctx);
        decoCheck.setBackground(UiStyle.sharpBox(0x00000000, p.foreground, UiStyle.dp(ctx, 1.6f)));
        LinearLayout.LayoutParams dclp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 17), UiStyle.dp(ctx, 17));
        dclp.topMargin = UiStyle.dp(ctx, 3);
        dclp.leftMargin = UiStyle.dp(ctx, 2);
        dclp.rightMargin = UiStyle.dp(ctx, 19);
        titleRow.addView(decoCheck, dclp);
        // A note's page mark in the same place, so picking the other kind moves nothing (view.js draftMarkHTML).
        NoticasIcons.IconView noteMark = new NoticasIcons.IconView(ctx, "file", 20f, p.quietIcon);
        LinearLayout.LayoutParams nmlp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
        nmlp.topMargin = UiStyle.dp(ctx, 2);
        nmlp.rightMargin = UiStyle.dp(ctx, 18);
        titleRow.addView(noteMark, nmlp);

        EditText titleInput = borderlessInput(ctx, p, fonts, "Title", 17, true);
        // #task-screen textarea[name="title"]::placeholder: --muted, darker than the prompts below it.
        titleInput.setHintTextColor(p.muted);
        fieldLines(ctx, titleInput, 22.1f, 0, 0, 44);
        titleInput.setImeOptions(EditorInfo.IME_ACTION_DONE);
        titleRow.addView(titleInput, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        panel.addView(titleRow, trlp);

        // Details row: notes icon + 15sp borderless details
        LinearLayout detailsRow = new LinearLayout(ctx);
        detailsRow.setOrientation(LinearLayout.HORIZONTAL);
        detailsRow.setGravity(Gravity.TOP);
        LinearLayout.LayoutParams drlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        drlp.topMargin = UiStyle.dp(ctx, 8);

        NoticasIcons.IconView notesIcon = new NoticasIcons.IconView(ctx, "notes", 20f, p.quietIcon);
        LinearLayout.LayoutParams nilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
        nilp.topMargin = UiStyle.dp(ctx, 10);
        nilp.rightMargin = UiStyle.dp(ctx, 18);
        detailsRow.addView(notesIcon, nilp);

        EditText detailsInput = borderlessInput(ctx, p, fonts, "Add description", 15, false);
        fieldLines(ctx, detailsInput, 24f, 8, 12, 44);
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

        // Tools row: Add image aligned with Add subtask's checkbox, followed by the reminder icon
        LinearLayout toolsRow = new LinearLayout(ctx);
        toolsRow.setOrientation(LinearLayout.HORIZONTAL);
        toolsRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams trToolsLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        trToolsLp.topMargin = UiStyle.dp(ctx, 10);
        trToolsLp.leftMargin = UiStyle.dp(ctx, 26);

        NoticasIcons.IconView addImgBtn = new NoticasIcons.IconView(ctx, "image", 20f, p.quietIcon);
        addImgBtn.setContentDescription("Add image");
        toolsRow.addView(addImgBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));

        LinearLayout remRow = new LinearLayout(ctx);
        remRow.setOrientation(LinearLayout.HORIZONTAL);
        remRow.setGravity(Gravity.CENTER_VERTICAL);
        remRow.setMinimumHeight(UiStyle.dp(ctx, 44));
        LinearLayout.LayoutParams rrlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rrlp.leftMargin = UiStyle.dp(ctx, 4);
        toolsRow.addView(remRow, rrlp);
        panel.addView(toolsRow, trToolsLp);

        // Subtasks draft container (its room stays empty in noteDraft)
        LinearLayout subtasksCol = new LinearLayout(ctx);
        subtasksCol.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams sclp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        sclp.leftMargin = UiStyle.dp(ctx, 38);
        sclp.topMargin = UiStyle.dp(ctx, 8);
        panel.addView(subtasksCol, sclp);

        // Footer with right-aligned Save (.primary-button)
        LinearLayout footer = new LinearLayout(ctx);
        footer.setOrientation(LinearLayout.HORIZONTAL);
        footer.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        // .task-screen-footer: 4/12/16/20; a compact 36px Save with 20px sides, its tap area 6px taller each way.
        footer.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 16));

        Button saveBtn = new Button(ctx);
        saveBtn.setText("Save");
        UiStyle.stylePrimaryButton(saveBtn, ctx, p, fonts);
        saveBtn.setMinHeight(0);
        saveBtn.setMinimumHeight(0);
        saveBtn.setMinWidth(0);
        saveBtn.setMinimumWidth(0);
        saveBtn.setPadding(UiStyle.dp(ctx, 20), 0, UiStyle.dp(ctx, 20), 0);
        footer.addView(saveBtn, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 36)));
        footer.setTouchDelegate(null);
        footer.post(() -> {
            android.graphics.Rect hit = new android.graphics.Rect();
            saveBtn.getHitRect(hit);
            hit.inset(-UiStyle.dp(ctx, 4), -UiStyle.dp(ctx, 6));
            footer.setTouchDelegate(new android.view.TouchDelegate(hit, saveBtn));
        });

        surface.addView(scroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        surface.addView(footer, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        Runnable syncSaveEnabled = () -> {
            boolean hasTitle = !titleInput.getText().toString().trim().isEmpty();
            boolean hasDetails = !detailsInput.getText().toString().trim().isEmpty();
            // Either can be only an image; a task then goes by the name such a note does.
            boolean valid = hasTitle || !stagedImages.isEmpty() || (noteDraft[0] && hasDetails);
            saveBtn.setEnabled(valid);
            saveBtn.setAlpha(valid ? 1f : 0.4f);
            notesIcon.setTint(hasDetails ? p.foreground : p.quietIcon);
            if (hasTitle) {
                decoCheck.setBackground(UiStyle.sharpBox(0x00000000, p.foreground, UiStyle.dp(ctx, 1.8f)));
                titleInput.setHintTextColor(p.muted);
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
            imgStrip.setPadding(UiStyle.dp(ctx, 34), 0, 0, 0);
            addImgBtn.setVisibility(stagedImages.size() + preparing[0] >= 10 ? View.GONE : View.VISIBLE);
            int size = UiStyle.dp(ctx, 84);
            for (int i = 0; i < stagedImages.size(); i++) {
                final int idx = i;
                ImageShrinker.Shrunk sh = stagedImages.get(i);
                FrameLayout tile = new FrameLayout(ctx);
                tile.setBackgroundColor(p.card);
                ImageView iv = new ImageView(ctx);
                iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
                Bitmap bmp = ImageShrinker.decodeSampled(sh.jpeg, size);
                if (bmp != null) iv.setImageBitmap(bmp);
                tile.addView(iv, new FrameLayout.LayoutParams(size, size));
                tile.addView(circularRemoveBadge(ctx, () -> {
                    stagedImages.remove(idx);
                    renderStagedImages[0].run();
                }));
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

        final Runnable[] addSubtaskDraftRow = new Runnable[1];
        addSubtaskDraftRow[0] = () -> {
            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setMinimumHeight(UiStyle.dp(ctx, 48));

            View sq = new View(ctx);
            sq.setBackground(UiStyle.sharpBox(0x00000000, p.quietIcon, UiStyle.dp(ctx, 1.6f)));
            LinearLayout.LayoutParams sqlp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 17), UiStyle.dp(ctx, 17));
            sqlp.rightMargin = UiStyle.dp(ctx, 13);
            row.addView(sq, sqlp);

            EditText st = borderlessInput(ctx, p, fonts, "Add subtask", 15, true);
            st.setImeOptions(EditorInfo.IME_ACTION_NEXT);
            fieldLines(ctx, st, 24f, 12, 12, 48);
            st.setOnEditorActionListener((v, actionId, ev) -> {
                boolean isEnter = ev != null && ev.getKeyCode() == KeyEvent.KEYCODE_ENTER && ev.getAction() == KeyEvent.ACTION_DOWN;
                if (actionId == EditorInfo.IME_ACTION_NEXT || actionId == EditorInfo.IME_ACTION_DONE || isEnter) {
                    int pos = subtaskInputs.indexOf(st);
                    if (pos >= 0 && pos + 1 < subtaskInputs.size()) {
                        subtaskInputs.get(pos + 1).requestFocus();
                    } else if (!st.getText().toString().trim().isEmpty()) {
                        addSubtaskDraftRow[0].run();
                        subtaskInputs.get(subtaskInputs.size() - 1).requestFocus();
                    }
                    return true;
                }
                return false;
            });
            st.addTextChangedListener(new TextWatcher() {
                @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
                @Override public void onTextChanged(CharSequence s, int a, int b, int c) {}
                @Override
                public void afterTextChanged(Editable s) {
                    if (!s.toString().trim().isEmpty()
                            && subtaskInputs.get(subtaskInputs.size() - 1) == st) {
                        addSubtaskDraftRow[0].run();
                    }
                }
            });
            row.addView(st, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            subtaskInputs.add(st);
            subtasksCol.addView(row);
        };
        addSubtaskDraftRow[0].run();

        Runnable syncMode = () -> {
            placeText.setText(formatPlaceSpan(destCatName[0], destList[0].optString("name", "List"), p, fonts, false));
            boolean isNote = noteDraft[0];
            int ime = isNote ? EditorInfo.IME_ACTION_NEXT : EditorInfo.IME_ACTION_DONE;
            if (titleInput.getImeOptions() != ime) {
                titleInput.setImeOptions(ime);
                android.view.inputmethod.InputMethodManager imm = (android.view.inputmethod.InputMethodManager)
                        ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm != null && titleInput.hasFocus()) imm.restartInput(titleInput);
            }
            decoCheck.setVisibility(isNote ? View.GONE : View.VISIBLE);
            noteMark.setVisibility(isNote ? View.VISIBLE : View.GONE);
            // What a note doesn't have keeps its room, so the sheet holds still.
            subtasksCol.setVisibility(isNote ? View.INVISIBLE : View.VISIBLE);
            renderStagedImages[0].run();
            renderReminderRow[0].run();
            syncKindButtons.run();
            syncSaveEnabled.run();
        };
        for (int i = 0; i < 2; i++) {
            final boolean toNote = i == 1;
            kindBtns[i].setOnClickListener(v -> {
                if (noteDraft[0] == toNote) return;
                noteDraft[0] = toNote;
                if (host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                // A subtask's field goes with the task, so its focus, and the keyboard, pass to the description.
                if (toNote && subtasksCol.hasFocus()) detailsInput.requestFocus();
                syncMode.run();
            });
        }
        syncMode.run();

        placeBtn.setOnClickListener(v -> PopoverMenus.showListPickerSheet(
                ctx, "Add to", host.currentBoard(), destList[0].optString("id"), p, fonts,
                (catName, pickedList) -> {
                    destCatName[0] = catName;
                    destList[0] = pickedList;
                    syncMode.run();
                }));

        // Pictures still being prepared when the draft is saved join the saved item once they are ready.
        final java.util.function.BiConsumer<List<ImageShrinker.Shrunk>, Runnable> addStaged = (picked, done) -> {
            if (savedId[0] != null) host.attachStagedImages(savedId[0], picked, null);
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

        final boolean[] saved = new boolean[1];
        Runnable doSave = () -> {
            // The draft is saved once: a hardware Enter, or Save tapped while the page slides away, adds nothing more.
            if (saved[0]) return;
            String t = titleInput.getText().toString().trim();
            String d = detailsInput.getText().toString();
            // model.js newTaskTitle: a task with an image needs no title.
            if (!noteDraft[0] && t.isEmpty() && !stagedImages.isEmpty()) t = "Image";
            if (!noteDraft[0] && t.isEmpty()) {
                titleInput.animate().translationX(UiStyle.dp(ctx, 5)).setDuration(60)
                        .withEndAction(() -> titleInput.animate().translationX(0).setDuration(60).start()).start();
                decoCheck.setBackground(UiStyle.sharpBox(0x00000000, p.danger, UiStyle.dp(ctx, 1.6f)));
                titleInput.setHintTextColor(p.danger);
                return;
            }
            if (noteDraft[0] && t.isEmpty() && d.trim().isEmpty() && stagedImages.isEmpty()) return;

            saved[0] = true;
            String newId = UUID.randomUUID().toString();
            savedId[0] = newId;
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
                host.addItem(addAct, new ArrayList<>(stagedImages));
                if (!noteDraft[0]) {
                    for (EditText st : subtaskInputs) {
                        String subTitle = st.getText().toString().trim();
                        if (!subTitle.isEmpty()) {
                            host.dispatch(new JSONObject()
                                    .put("type", "task.subtask.add")
                                    .put("listId", listId)
                                    .put("parentId", newId)
                                    .put("title", subTitle));
                        }
                    }
                }
            } catch (JSONException ignored) {}
            if (host.hapticsEnabled()) saveBtn.performHapticFeedback(HapticFeedbackConstants.CONFIRM);
            slideAway.run();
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

        final Dialog[] discardPrompt = {null};
        Runnable requestClose = () -> {
            if (discardPrompt[0] != null && discardPrompt[0].isShowing()) return;
            boolean dirty = !titleInput.getText().toString().trim().isEmpty()
                    || !detailsInput.getText().toString().trim().isEmpty()
                    || !stagedImages.isEmpty() || preparing[0] > 0
                    || draftReminder[0] != null;
            if (!dirty) {
                for (EditText st : subtaskInputs) {
                    if (!st.getText().toString().trim().isEmpty()) { dirty = true; break; }
                }
            }
            if (!dirty) {
                slideAway.run();
                return;
            }
            discardPrompt[0] = UiStyle.showDiscardDialog(ctx, p, fonts,
                    noteDraft[0] ? "Discard current note?" : "Discard current task?",
                    "Are you sure that you want to discard the current draft?",
                    "Cancel", "Discard", slideAway);
        };

        closeRequest[0] = requestClose;

        // keyboard-sheet.js: the sheet rides on top of the keyboard. The window fills the screen and lays the keyboard
        // over it; the sheet waits below the screen, slides in with the keyboard's own timing, and follows it frame by
        // frame. A keyboard that never opens still shows the sheet after 400ms. Back hiding the keyboard while a field
        // has the focus closes the sheet too, as there.
        FrameLayout container = new FrameLayout(ctx);
        FrameLayout lift = new FrameLayout(ctx);
        int maxW = Math.min(ctx.getResources().getDisplayMetrics().widthPixels, UiStyle.dp(ctx, 640));
        lift.addView(surface, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        container.addView(lift, new FrameLayout.LayoutParams(maxW, ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL));
        container.setOnTouchListener((v, ev) -> {
            if (ev.getActionMasked() == android.view.MotionEvent.ACTION_UP && ev.getY() < lift.getY()
                    && closeRequest[0] != null) closeRequest[0].run();
            return true;
        });
        final int[] imeShown = {0};
        final boolean[] imeVisible = {false};
        final int[] navBottom = {0};
        final boolean[] imeAnimating = {false};
        // The sheet has started coming in. A keyboard slide that was prepared but never ran doesn't count.
        final boolean[] entered = {false};
        java.util.function.IntConsumer place = ime -> lift.setTranslationY(-Math.max(0, ime - navBottom[0]));
        container.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets bars = insets.getInsets(android.view.WindowInsets.Type.systemBars());
            navBottom[0] = bars.bottom;
            v.setPadding(0, bars.top, 0, bars.bottom);
            int ime = insets.getInsets(android.view.WindowInsets.Type.ime()).bottom;
            imeShown[0] = ime;
            // Visibility, not height: a keyboard still open can report no height, as a floating or resizing one may.
            boolean visible = insets.isVisible(android.view.WindowInsets.Type.ime());
            boolean hidden = imeVisible[0] && !visible;
            imeVisible[0] = visible;
            if (!imeAnimating[0] && entered[0]) place.accept(ime);
            if (hidden && !leaving[0] && dialog.getWindow() != null && dialog.getWindow().getDecorView().hasWindowFocus()
                    && dialog.getCurrentFocus() instanceof EditText && closeRequest[0] != null) {
                closeRequest[0].run();
            }
            return insets;
        });
        container.setWindowInsetsAnimationCallback(new android.view.WindowInsetsAnimation.Callback(
                android.view.WindowInsetsAnimation.Callback.DISPATCH_MODE_STOP) {
            private boolean entering;
            private boolean started;
            private int prepareSeq;

            @Override
            public void onPrepare(android.view.WindowInsetsAnimation a) {
                if ((a.getTypeMask() & android.view.WindowInsets.Type.ime()) == 0) return;
                imeAnimating[0] = true;
                started = false;
                entering = !entered[0];
                int seq = ++prepareSeq;
                // onPrepare is not guaranteed to be followed by onStart/onEnd if the inset bounds don't change.
                container.postDelayed(() -> {
                    if (prepareSeq == seq && !started && imeAnimating[0]) {
                        imeAnimating[0] = false;
                        entering = false;
                        if (entered[0]) place.accept(imeShown[0]);
                    }
                }, 50);
            }

            @Override
            public android.view.WindowInsetsAnimation.Bounds onStart(
                    android.view.WindowInsetsAnimation a,
                    android.view.WindowInsetsAnimation.Bounds bounds) {
                if ((a.getTypeMask() & android.view.WindowInsets.Type.ime()) != 0) {
                    started = true;
                    imeAnimating[0] = true;
                    if (!entered[0]) entering = true;
                }
                return bounds;
            }

            @Override
            public android.view.WindowInsets onProgress(android.view.WindowInsets insets,
                                                        java.util.List<android.view.WindowInsetsAnimation> running) {
                android.view.WindowInsetsAnimation slide = null;
                for (android.view.WindowInsetsAnimation a : running) {
                    if ((a.getTypeMask() & android.view.WindowInsets.Type.ime()) != 0) slide = a;
                }
                if (slide == null) return insets;
                // A slide that runs after the sheet came in without it only moves the sheet with the keyboard.
                if (entered[0] && !imeAnimating[0]) entering = false;
                lift.animate().cancel();
                imeAnimating[0] = true;
                entered[0] = true;
                int ime = insets.getInsets(android.view.WindowInsets.Type.ime()).bottom;
                float f = slide.getInterpolatedFraction();
                float lifted = -Math.max(0, ime - navBottom[0]);
                // Coming in, the sheet travels up from below the screen over the keyboard's slide.
                if (entering) lifted += (1f - f) * (lift.getHeight() + navBottom[0]);
                lift.setTranslationY(lifted);
                return insets;
            }

            @Override
            public void onEnd(android.view.WindowInsetsAnimation a) {
                if ((a.getTypeMask() & android.view.WindowInsets.Type.ime()) == 0) return;
                started = false;
                imeAnimating[0] = false;
                entering = false;
                entered[0] = true;
                place.accept(imeShown[0]);
            }
        });
        dialog.setContentView(container);
        Window w = dialog.getWindow();
        if (w != null) {
            w.setGravity(Gravity.BOTTOM);
            w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            w.setBackgroundDrawable(new ColorDrawable(0x00000000));
            w.setDimAmount(0.44f);
            w.setDecorFitsSystemWindows(false);
            w.setWindowAnimations(0);
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING
                    | WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE);
        }
        lift.setTranslationY(ctx.getResources().getDisplayMetrics().heightPixels);
        lift.postDelayed(() -> {
            if (entered[0] || leaving[0]) return;
            entered[0] = true;
            imeAnimating[0] = false;
            lift.setTranslationY(lift.getHeight() + navBottom[0]);
            lift.animate().translationY(-Math.max(0, imeShown[0] - navBottom[0])).setDuration(200)
                    .setInterpolator(new android.view.animation.PathInterpolator(.2f, .8f, .2f, 1f)).start();
        }, 400);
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
        host.setKeyboardOverlay(true);
        host.registerOpenDialog(dialog, null);
        dialog.setOnDismissListener(d -> {
            host.unregisterOpenDialog(dialog);
            host.setKeyboardOverlay(false);
            if (onClosed != null) onClosed.accept(saved[0] ? destList[0].optString("id") : null, noteDraft[0]);
        });
        UiStyle.show(dialog);
        if (noteDraft[0]) detailsInput.requestFocus();
        else titleInput.requestFocus();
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
        final String[] curCatName = {initialCategoryName != null ? initialCategoryName : "Category"};
        final JSONObject[] curList = {initialList};
        final String[] savedTitle = {taskObj.optString("title", "")};
        final String[] savedDetails = {taskObj.optString("details", "")};
        final JSONObject[] curReminder = {taskObj.optJSONObject("reminder")};
        final JSONArray[] curImages = {copyJsonArray(taskObj.optJSONArray("images"))};
        final int[] preparing = {0};
        final boolean[] deletedOrClosed = {false};

        Dialog dialog = UiStyle.createFullScreenDialog(ctx, p.surface,
                WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
                        | WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN);

        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(p.surface);

        // Sticky Header
        LinearLayout header = new LinearLayout(ctx);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 3), 0);

        NoticasIcons.IconView backBtn = new NoticasIcons.IconView(ctx, "back", 22f, p.muted);
        backBtn.setContentDescription("Back");
        header.addView(backBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));

        LinearLayout placeBtn = new LinearLayout(ctx);
        placeBtn.setOrientation(LinearLayout.HORIZONTAL);
        placeBtn.setGravity(Gravity.CENTER_VERTICAL);
        placeBtn.setMinimumHeight(UiStyle.dp(ctx, 44));
        // main's header: the list button 4px after Back, its words 8px into it (at 64px), the chevron 8px after them.
        placeBtn.setPadding(UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 6), 0);
        TextView placeText = new TextView(ctx);
        placeText.setTypeface(fonts.regular);
        placeText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        placeText.setSingleLine(true);
        placeText.setEllipsize(TextUtils.TruncateAt.END);
        placeText.setText(formatPlaceSpan(curCatName[0], curList[0].optString("name", "List"), p, fonts, false));
        placeBtn.addView(placeText);
        NoticasIcons.IconView placeChev = new NoticasIcons.IconView(ctx, "chevron-down", 16f, p.muted);
        LinearLayout.LayoutParams pclp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16));
        pclp.leftMargin = UiStyle.dp(ctx, 8);
        placeBtn.addView(placeChev, pclp);
        if (isSubtask) placeBtn.setVisibility(View.INVISIBLE);
        header.addView(placeBtn, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        NoticasIcons.IconView menuBtn = new NoticasIcons.IconView(ctx, "dots-vertical", 22f, p.muted);
        menuBtn.setContentDescription("Task options");
        header.addView(menuBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));
        root.addView(header);

        // Scrollable Body
        ScrollView scroll = UiStyle.bottomFadeScroll(ctx);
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
            NoticasIcons.IconView cl = new NoticasIcons.IconView(ctx, "chevron-left", 16f, p.muted);
            LinearLayout.LayoutParams cllp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16));
            cllp.rightMargin = UiStyle.dp(ctx, 6);
            parentLink.addView(cl, cllp);
            TextView pt = new TextView(ctx);
            pt.setText("Subtask of " + (parentTitle.isEmpty() ? "task" : parentTitle));
            pt.setTypeface(fonts.semiBold);
            pt.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            pt.setTextColor(p.muted);
            parentLink.addView(pt);
            parentLink.setOnClickListener(v -> {
                dialog.dismiss();
                host.openTaskById(parentId);
            });
            panel.addView(parentLink);
        }

        // Title row with interactive checkbox
        LinearLayout titleRow = new LinearLayout(ctx);
        titleRow.setOrientation(LinearLayout.HORIZONTAL);
        titleRow.setGravity(Gravity.TOP);
        LinearLayout.LayoutParams trlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        // main's task page: the title row 12px under the header, its box centred 16.5px down the row, the title at 58px.
        trlp.topMargin = UiStyle.dp(ctx, 4);

        TaskCheckboxView cb = new TaskCheckboxView(ctx, isSubtask);
        cb.bind(taskObj.optBoolean("done"), p, false, host.hapticsEnabled());
        LinearLayout.LayoutParams cblp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cblp.leftMargin = -UiStyle.dp(ctx, 10);
        cblp.topMargin = -UiStyle.dp(ctx, 9f);
        cblp.rightMargin = UiStyle.dp(ctx, 8);
        titleRow.addView(cb, cblp);

        EditText titleInput = borderlessInput(ctx, p, fonts, "Title", 17, true);
        // #task-screen textarea[name="title"]::placeholder: --muted, darker than the prompts below it.
        titleInput.setHintTextColor(p.muted);
        titleInput.setText(savedTitle[0]);
        // The title: 17px on 22.1px lines, no padding, at least 44px tall; it wraps with no line cap.
        titleInput.setPadding(0, 0, 0, 0);
        titleInput.setMinHeight(UiStyle.dp(ctx, 44));
        if (android.os.Build.VERSION.SDK_INT >= 28) titleInput.setLineHeight(Math.round(UiStyle.dp(ctx, 1) * 22.1f));
        titleRow.addView(titleInput, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        panel.addView(titleRow, trlp);

        // Details row
        LinearLayout detailsRow = new LinearLayout(ctx);
        detailsRow.setOrientation(LinearLayout.HORIZONTAL);
        detailsRow.setGravity(Gravity.TOP);
        LinearLayout.LayoutParams drlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        drlp.topMargin = UiStyle.dp(ctx, 8);

        NoticasIcons.IconView notesIcon = new NoticasIcons.IconView(ctx, "notes", 20f,
                savedDetails[0].trim().isEmpty() ? p.quietIcon : p.foreground);
        LinearLayout.LayoutParams nilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
        nilp.topMargin = UiStyle.dp(ctx, 10);
        nilp.rightMargin = UiStyle.dp(ctx, 18);
        detailsRow.addView(notesIcon, nilp);

        EditText detailsInput = borderlessInput(ctx, p, fonts, "Add description", 15, false);
        detailsInput.setText(savedDetails[0]);
        // One 44px line (24px lines, 8/12 padding) that grows with the text.
        detailsInput.setMinLines(1);
        detailsInput.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 12));
        detailsInput.setMinHeight(UiStyle.dp(ctx, 44));
        if (android.os.Build.VERSION.SDK_INT >= 28) detailsInput.setLineHeight(UiStyle.dp(ctx, 24));
        attachBulletContinuation(detailsInput);
        detailsRow.addView(detailsInput, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        panel.addView(detailsRow, drlp);

        // URL links row
        // .item-links: wraps, 16px between links, no gap between lines.
        LinearLayout linksRow = new WrapRow(ctx, UiStyle.dp(ctx, 16), 0);
        LinearLayout.LayoutParams lrlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lrlp.leftMargin = UiStyle.dp(ctx, 34);
        lrlp.topMargin = UiStyle.dp(ctx, 4);
        panel.addView(linksRow, lrlp);

        Runnable refreshLinks = () -> populateLinkPills(ctx, linksRow, p, fonts,
                titleInput.getText().toString() + "\n" + detailsInput.getText().toString());
        refreshLinks.run();

        NoticasIcons.IconView addImgBtn = new NoticasIcons.IconView(ctx, "image", 20f, p.quietIcon);
        addImgBtn.setContentDescription("Add image");

        // Image gallery
        // .image-field-images: wraps with an 8px gap.
        LinearLayout imgRow = new WrapRow(ctx, UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 8));
        LinearLayout.LayoutParams irlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        irlp.leftMargin = UiStyle.dp(ctx, 34);
        irlp.topMargin = UiStyle.dp(ctx, 8);
        panel.addView(imgRow, irlp);

        final Runnable[] refreshImages = new Runnable[1];
        refreshImages[0] = () -> {
            String shId = curList[0].optString("sharedId", "");
            populateImageGallery(ctx, imgRow, shId, curImages[0], preparing[0], 88, p, host, (idx, onRestored) -> {
                try {
                    host.removeImage(buildImageRemoveAction(taskId, curImages[0], idx), restored -> {
                        if (!dialog.isShowing()) return;
                        curImages[0] = copyJsonArray(restored);
                        refreshImages[0].run();
                        if (onRestored != null) onRestored.accept(restored);
                    });
                } catch (JSONException ignored) {}
                curImages[0] = removeAtIndex(curImages[0], idx);
                refreshImages[0].run();
            }, (idx, edited) -> {
                curImages[0] = replaceAtIndex(curImages[0], idx, edited);
                try {
                    host.dispatch(new JSONObject()
                            .put("type", "task.images")
                            .put("id", taskId)
                            .put("images", curImages[0]));
                } catch (JSONException ignored) {}
                refreshImages[0].run();
            });
            addImgBtn.setVisibility(curImages[0].length() + preparing[0] >= 10 ? View.GONE : View.VISIBLE);
        };
        refreshImages[0].run();

        // Tools row, as on a new task's sheet: Add image aligned with Add subtask's box, then the reminder, its bell
        // icon-only until one is set.
        LinearLayout toolsRow = new LinearLayout(ctx);
        toolsRow.setOrientation(LinearLayout.HORIZONTAL);
        toolsRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams trToolsLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        trToolsLp.topMargin = UiStyle.dp(ctx, 10);
        trToolsLp.leftMargin = UiStyle.dp(ctx, 22);
        toolsRow.addView(addImgBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));

        LinearLayout remRow = new LinearLayout(ctx);
        remRow.setOrientation(LinearLayout.HORIZONTAL);
        remRow.setGravity(Gravity.CENTER_VERTICAL);
        remRow.setMinimumHeight(UiStyle.dp(ctx, 44));
        LinearLayout.LayoutParams rrlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rrlp.leftMargin = UiStyle.dp(ctx, 4);
        toolsRow.addView(remRow, rrlp);
        panel.addView(toolsRow, trToolsLp);

        // The subtask being typed in Add subtask, saved when the page closes as when the field loses focus.
        final Handler autoSaveHandler = new Handler(Looper.getMainLooper());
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

        // Inline Subtasks section (for top-level tasks)
        final Runnable[] renderSubtasks = new Runnable[1];
        if (!isSubtask) {
            LinearLayout subtasksCol = new LinearLayout(ctx);
            subtasksCol.setOrientation(LinearLayout.VERTICAL);
            LinearLayout.LayoutParams sclp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            sclp.leftMargin = UiStyle.dp(ctx, 34);
            sclp.topMargin = UiStyle.dp(ctx, 8);
            // The handles reach to 8dp from the page's edge, and a lifted row may spill past the column.
            sclp.rightMargin = -UiStyle.dp(ctx, 12);
            subtasksCol.setClipChildren(false);
            panel.setClipChildren(false);
            panel.setClipToPadding(false);
            panel.addView(subtasksCol, sclp);

            final boolean[] refocusAddSubtask = {false};
            renderSubtasks[0] = () -> {
                if (!deletedOrClosed[0]) {
                    for (Runnable flushSub : new ArrayList<>(activeSubtaskFlushes)) {
                        flushSub.run();
                    }
                }
                activeSubtaskFlushes.clear();
                subtasksCol.removeAllViews();
                JSONObject freshList = findListInBoard(host.currentBoard(), curList[0].optString("id"));
                if (freshList != null) curList[0] = freshList;
                JSONArray tasks = curList[0].optJSONArray("tasks");
                // Subtasks of a list in manual order carry a handle to drag them into a new order (task-screen.js).
                final boolean reorderable = "manual".equals(curList[0].optString("sortOrder", "manual"))
                        || curList[0].optString("sortOrder", "").isEmpty();
                final List<View> subRows = new ArrayList<>();
                final List<String> subIds = new ArrayList<>();
                if (tasks != null) {
                    int subCount = 0;
                    for (int i = 0; i < tasks.length(); i++) {
                        JSONObject sub = tasks.optJSONObject(i);
                        if (sub != null && taskId.equals(sub.optString("parentId"))) subCount++;
                    }
                    boolean showGrip = reorderable && subCount >= 2;
                    for (int i = 0; i < tasks.length(); i++) {
                        JSONObject sub = tasks.optJSONObject(i);
                        if (sub == null || !taskId.equals(sub.optString("parentId"))) continue;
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
                        sRow.setPadding(UiStyle.dp(ctx, 12), 0, showGrip ? 0 : UiStyle.dp(ctx, 12), 0);

                        TaskCheckboxView scb = new TaskCheckboxView(ctx, true);
                        scb.bind(sub.optBoolean("done"), p, false, host.hapticsEnabled());
                        scb.setOnClickListener(v -> {
                            if (!scb.isChecked() && host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CONFIRM);
                            scb.animateToggleFeedback();
                            try {
                                host.dispatch(new JSONObject().put("type", "task.toggle").put("id", subId));
                            } catch (JSONException ignored) {}
                            sRow.postDelayed(renderSubtasks[0], 180L);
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
                        if (android.os.Build.VERSION.SDK_INT >= 28) sEdit.setLineHeight(UiStyle.dp(ctx, 24));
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
                        if (showGrip) selp.rightMargin = UiStyle.dp(ctx, 10);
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
                        if (showGrip) {
                            NoticasIcons.IconView grip = new NoticasIcons.IconView(ctx, "grip", 20f, p.fieldLine);
                            gripHolder[0] = grip;
                            grip.setContentDescription("Drag " + subTracker.savedTitle() + " to reorder");
                            LinearLayout.LayoutParams glp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48));
                            glp.gravity = Gravity.TOP;
                            sRow.addView(grip, glp);
                            attachSubtaskDrag(grip, sRow, subRows, p, host.hapticsEnabled(), (from, to) -> {
                                if (from == to) return;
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
                                subtasksCol.postDelayed(renderSubtasks[0], 60);
                            });
                        }
                        subRows.add(sRow);
                        subIds.add(subId);
                        LinearLayout.LayoutParams srlp = new LinearLayout.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                        srlp.leftMargin = -UiStyle.dp(ctx, 12);
                        subtasksCol.addView(sRow, srlp);
                    }
                }

                // Inline '+ Add subtask' row
                LinearLayout addSubRow = new LinearLayout(ctx);
                addSubRow.setOrientation(LinearLayout.HORIZONTAL);
                addSubRow.setGravity(Gravity.CENTER_VERTICAL);
                addSubRow.setMinimumHeight(UiStyle.dp(ctx, 48));
                addSubRow.setPadding(0, 0, UiStyle.dp(ctx, 12), 0);

                View qSq = new View(ctx);
                qSq.setBackground(UiStyle.sharpBox(0x00000000, p.quietIcon, UiStyle.dp(ctx, 1.6f)));
                // A 17px box in line with the subtasks' boxes, the words at 88px.
                LinearLayout.LayoutParams qslp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 17), UiStyle.dp(ctx, 17));
                qslp.leftMargin = UiStyle.dp(ctx, 4);
                qslp.rightMargin = UiStyle.dp(ctx, 13);
                addSubRow.addView(qSq, qslp);

                EditText newSub = borderlessInput(ctx, p, fonts, "Add subtask", 15, true);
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
                    subtasksCol.postDelayed(renderSubtasks[0], 120L);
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

                // Once the subtask being typed has a title, Add subtask grows in under it for the next (task-screen.js
                // showDraftAdd), and stays if the title is erased again. Pressing it saves this one and opens the next.
                LinearLayout nextRow = new LinearLayout(ctx);
                nextRow.setOrientation(LinearLayout.HORIZONTAL);
                nextRow.setGravity(Gravity.CENTER_VERTICAL);
                nextRow.setMinimumHeight(UiStyle.dp(ctx, 48));
                View nSq = new View(ctx);
                nSq.setBackground(UiStyle.sharpBox(0x00000000, p.quietIcon, UiStyle.dp(ctx, 1.6f)));
                // A 17px box in line with the subtasks' boxes, the words at 88px.
                LinearLayout.LayoutParams nslp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 17), UiStyle.dp(ctx, 17));
                nslp.leftMargin = UiStyle.dp(ctx, 4);
                nslp.rightMargin = UiStyle.dp(ctx, 13);
                nextRow.addView(nSq, nslp);
                TextView nText = new TextView(ctx);
                nText.setText("Add subtask");
                nText.setTypeface(fonts.regular);
                nText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                nText.setTextColor(p.quietIcon);
                nextRow.addView(nText);
                nextRow.setVisibility(View.GONE);
                nextRow.setOnClickListener(v -> {
                    commit.accept(true);
                    newSub.requestFocus();
                });
                subtasksCol.addView(nextRow);
                newSub.addTextChangedListener(new TextWatcher() {
                    @Override public void beforeTextChanged(CharSequence c, int a, int b, int d) {}
                    @Override public void onTextChanged(CharSequence c, int a, int b, int d) {}
                    @Override public void afterTextChanged(Editable e) {
                        if (nextRow.getVisibility() == View.VISIBLE || e.toString().trim().isEmpty()) return;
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
        Runnable saveTaskFields = () -> {
            if (deletedOrClosed[0]) return;
            String nt = flushTaskEditTitle(titleInput.getText().toString(), savedTitle[0]);
            String nd = detailsInput.getText().toString();
            if (!nt.equals(savedTitle[0]) || !nd.equals(savedDetails[0])) {
                savedTitle[0] = nt;
                savedDetails[0] = nd;
                try {
                    host.dispatch(new JSONObject()
                            .put("type", "task.edit")
                            .put("id", taskId)
                            .put("title", nt)
                            .put("details", nd));
                } catch (JSONException ignored) {}
            }
        };
        Runnable flushEdits = () -> {
            autoSaveHandler.removeCallbacksAndMessages(null);
            if (deletedOrClosed[0]) return;
            for (Runnable flushSub : new ArrayList<>(activeSubtaskFlushes)) {
                flushSub.run();
            }
            if (commitSubDraft[0] != null) commitSubDraft[0].run();
            if (titleInput.getText().toString().trim().isEmpty()) {
                titleInput.setText(savedTitle[0]);
            }
            saveTaskFields.run();
        };

        TextWatcher linkWatcher = new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void onTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void afterTextChanged(Editable s) {
                notesIcon.setTint(detailsInput.getText().toString().trim().isEmpty() ? p.quietIcon : p.foreground);
                refreshLinks.run();
                if (!deletedOrClosed[0]) {
                    autoSaveHandler.removeCallbacks(saveTaskFields);
                    autoSaveHandler.postDelayed(saveTaskFields, EDIT_AUTOSAVE_DEBOUNCE_MS);
                }
            }
        };
        titleInput.addTextChangedListener(linkWatcher);
        detailsInput.addTextChangedListener(linkWatcher);

        cb.setOnClickListener(v -> {
            flushEdits.run();
            deletedOrClosed[0] = true;
            if (!cb.isChecked() && host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CONFIRM);
            cb.animateToggleFeedback();
            dialog.dismiss();
            try {
                host.dispatch(new JSONObject().put("type", "task.toggle").put("id", taskId));
            } catch (JSONException ignored) {}
        });

        placeBtn.setOnClickListener(v -> PopoverMenus.showListPickerSheet(
                ctx, "Move to", host.currentBoard(), curList[0].optString("id"), p, fonts,
                (catName, pickedList) -> {
                    flushEdits.run();
                    String targetId = pickedList.optString("id");
                    if (!targetId.equals(curList[0].optString("id"))) {
                        try {
                            host.dispatch(new JSONObject()
                                    .put("type", "task.move")
                                    .put("id", taskId)
                                    .put("listId", targetId)
                                    .put("first", true));
                        } catch (JSONException ignored) {}
                        curCatName[0] = catName;
                        curList[0] = pickedList;
                        placeText.setText(formatPlaceSpan(catName, pickedList.optString("name", "List"), p, fonts, false));
                        if (!pickedList.optString("sharedId").isEmpty() && curReminder[0] != null) {
                            curReminder[0].remove("repeat");
                        }
                        refreshReminder[0].run();
                        if (renderSubtasks[0] != null) renderSubtasks[0].run();
                    }
                }));

        final java.util.function.BiConsumer<List<ImageShrinker.Shrunk>, Runnable> attachPicked = (picked, done) ->
                host.attachStagedImages(taskId, picked, () -> {
                    JSONObject fresh = findTaskInBoard(host.currentBoard(), taskId);
                    if (fresh != null) curImages[0] = copyJsonArray(fresh.optJSONArray("images"));
                    done.run();
                });
        addImgBtn.setOnClickListener(v -> PopoverMenus.showImageSourceMenu(v, p, fonts,
                () -> pickImages(host, true, curImages[0].length(), preparing, refreshImages[0], attachPicked),
                () -> pickImages(host, false, curImages[0].length(), preparing, refreshImages[0], attachPicked)));

        menuBtn.setOnClickListener(v -> PopoverMenus.showItemMenu(v, false, null, p, fonts, () -> {
            // The page closes into its card, which then turns into a note on the board (app.js turnCardWhenShown).
            flushEdits.run();
            host.turnItemInto(taskId, "note", turn -> {
                autoSaveHandler.removeCallbacksAndMessages(null);
                deletedOrClosed[0] = true;
                UiStyle.shrinkIntoCard(dialog, () -> {
                    dialog.dismiss();
                    turn.run();
                });
            });
        }, () -> {
            autoSaveHandler.removeCallbacksAndMessages(null);
            deletedOrClosed[0] = true;
            UiStyle.sinkAway(dialog, dialog::dismiss);
            try {
                host.dispatch(new JSONObject().put("type", "task.delete").put("id", taskId));
            } catch (JSONException ignored) {}
        }));

        backBtn.setOnClickListener(v -> {
            flushEdits.run();
            deletedOrClosed[0] = true;
            UiStyle.shrinkIntoCard(dialog, dialog::dismiss);
        });
        host.registerOpenDialog(dialog, flushEdits);
        dialog.setOnDismissListener(d -> {
            autoSaveHandler.removeCallbacksAndMessages(null);
            host.unregisterOpenDialog(dialog);
            UiStyle.revealHiddenCard();
            flushEdits.run();
        });
        if (dialog instanceof UiStyle.PageDialog) ((UiStyle.PageDialog) dialog).onBack = backBtn::performClick;

        dialog.setContentView(root);
        UiStyle.cardPageParts(dialog, cb, titleInput, detailsInput);
        UiStyle.growFromCard(dialog);
        UiStyle.show(dialog);
    }

    // =========================================================================
    // 3. FULL-SCREEN NOTE EDITOR (`#note-screen`, Section 3)
    // =========================================================================
    static void showNoteScreen(
            Context ctx, String initialCategoryName, JSONObject initialList, JSONObject noteObj, Host host) {
        if (initialList == null || noteObj == null) return;
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();

        final String noteId = noteObj.optString("id");
        final String[] curCatName = {initialCategoryName != null ? initialCategoryName : "Category"};
        final JSONObject[] curList = {initialList};
        final String[] savedTitle = {noteObj.optString("title", "")};
        final String[] savedDetails = {noteObj.optString("details", "")};
        final JSONArray[] curImages = {copyJsonArray(noteObj.optJSONArray("images"))};
        final int[] preparing = {0};
        final boolean[] deletedOrClosed = {false};

        Dialog dialog = host.isTabletMode()
                ? new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar)
                : UiStyle.createFullScreenDialog(ctx, p.surface,
                WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
                        | WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN);

        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackground(host.isTabletMode()
                ? UiStyle.sharpBox(p.surface, p.accent, UiStyle.dp(ctx, 2))
                : new ColorDrawable(p.surface));

        // Sticky Header
        LinearLayout header = new LinearLayout(ctx);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 4));

        NoticasIcons.IconView backBtn = new NoticasIcons.IconView(ctx, "back", 20f, p.muted);
        backBtn.setContentDescription("Back");
        header.addView(backBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));

        LinearLayout placeBtn = new LinearLayout(ctx);
        placeBtn.setOrientation(LinearLayout.HORIZONTAL);
        placeBtn.setGravity(Gravity.CENTER_VERTICAL);
        placeBtn.setMinimumHeight(UiStyle.dp(ctx, 44));
        placeBtn.setPadding(UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8), 0);
        TextView placeText = new TextView(ctx);
        placeText.setTypeface(fonts.regular);
        placeText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        placeText.setSingleLine(true);
        placeText.setEllipsize(TextUtils.TruncateAt.END);
        placeText.setText(formatPlaceSpan(curCatName[0], curList[0].optString("name", "List"), p, fonts, true));
        placeBtn.addView(placeText);
        NoticasIcons.IconView placeChev = new NoticasIcons.IconView(ctx, "chevron-down", 16f, p.muted);
        LinearLayout.LayoutParams pclp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16));
        pclp.leftMargin = UiStyle.dp(ctx, 4);
        placeBtn.addView(placeChev, pclp);
        header.addView(placeBtn, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        NoticasIcons.IconView addImgBtn = new NoticasIcons.IconView(ctx, "image", 20f, p.muted);
        addImgBtn.setContentDescription("Add image");
        header.addView(addImgBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));

        NoticasIcons.IconView menuBtn = new NoticasIcons.IconView(ctx, "dots-vertical", 20f, p.muted);
        menuBtn.setContentDescription("Note options");
        // A bell beside Add image until a reminder is set; then the reminder shows under the text.
        NoticasIcons.IconView addReminderBtn = new NoticasIcons.IconView(ctx, "bell", 20f, p.muted);
        addReminderBtn.setContentDescription("Add reminder");
        header.addView(addReminderBtn, header.indexOfChild(addImgBtn),
                new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));
        header.addView(menuBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));
        root.addView(header);

        // Scrollable Body: 1) 120dp Image Gallery ABOVE Title, 2) 17sp semibold Title, 3) 15sp Body, 4) URL links
        ScrollView scroll = new ScrollView(ctx);
        scroll.setFillViewport(true);
        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 28));
        scroll.addView(body);
        root.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // .image-field-images: wraps with an 8px gap.
        LinearLayout imgRow = new WrapRow(ctx, UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 8));
        LinearLayout.LayoutParams irlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        irlp.bottomMargin = UiStyle.dp(ctx, 16);
        body.addView(imgRow, irlp);

        EditText titleInput = borderlessInput(ctx, p, fonts, "Title", 17, true);
        // A note's page keeps the plain placeholder colour (input::placeholder, --subtle) for both its fields.
        titleInput.setHintTextColor(p.subtle);
        titleInput.setTypeface(fonts.semiBold);
        titleInput.setText(savedTitle[0]);
        titleInput.setImeOptions(EditorInfo.IME_ACTION_NEXT);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tlp.bottomMargin = UiStyle.dp(ctx, 10);
        body.addView(titleInput, tlp);

        EditText detailsInput = borderlessInput(ctx, p, fonts, "Add description", 15, false);
        detailsInput.setHintTextColor(p.subtle);
        detailsInput.setLineSpacing(UiStyle.dp(ctx, 6), 1f);
        savedDetails[0] = normalizeBulletsForDisplay(savedDetails[0]);
        detailsInput.setText(savedDetails[0]);
        attachBulletContinuation(detailsInput);
        body.addView(detailsInput, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        body.setOnClickListener(v -> {
            detailsInput.requestFocus();
            detailsInput.setSelection(detailsInput.getText().length());
            android.view.inputmethod.InputMethodManager imm =
                    (android.view.inputmethod.InputMethodManager) ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.showSoftInput(detailsInput, android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT);
        });

        // .item-links: wraps, 16px between links, no gap between lines.
        LinearLayout linksRow = new WrapRow(ctx, UiStyle.dp(ctx, 16), 0);
        LinearLayout.LayoutParams lrlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lrlp.topMargin = UiStyle.dp(ctx, 8);
        body.addView(linksRow, lrlp);

        final JSONObject[] curReminder = {noteObj.optJSONObject("reminder")};
        LinearLayout remRow = new LinearLayout(ctx);
        remRow.setOrientation(LinearLayout.HORIZONTAL);
        remRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams rrlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rrlp.topMargin = UiStyle.dp(ctx, 16);
        // The bell's own room starts 12px in, so its icon lines up with the text.
        rrlp.leftMargin = -UiStyle.dp(ctx, 12);
        body.addView(remRow, rrlp);
        final Runnable[] refreshReminder = new Runnable[1];
        Consumer<JSONObject> setReminder = chosen -> {
            curReminder[0] = chosen;
            try {
                host.dispatch(new JSONObject()
                        .put("type", "task.reminder")
                        .put("id", noteId)
                        .put("reminder", chosen != null ? chosen : JSONObject.NULL));
            } catch (JSONException ignored) {}
            refreshReminder[0].run();
        };
        Runnable pickReminder = () -> ReminderPickerDialog.show(ctx, curReminder[0],
                !curList[0].optString("sharedId").isEmpty(), host.weekStartsMonday(), host.is24Hour(),
                host.hapticsEnabled(), p, fonts, setReminder::accept);
        refreshReminder[0] = () -> {
            boolean has = curReminder[0] != null;
            addReminderBtn.setVisibility(has ? View.GONE : View.VISIBLE);
            remRow.setVisibility(has ? View.VISIBLE : View.GONE);
            remRow.removeAllViews();
            if (has) {
                buildReminderRowContent(ctx, remRow, p, fonts, curReminder[0], false, host.is24Hour(), true,
                        pickReminder, () -> setReminder.accept(null));
            }
        };
        refreshReminder[0].run();
        addReminderBtn.setOnClickListener(v -> pickReminder.run());

        Runnable refreshLinks = () -> populateLinkPills(ctx, linksRow, p, fonts,
                titleInput.getText().toString() + "\n" + detailsInput.getText().toString());
        refreshLinks.run();

        final Handler autoSaveHandler = new Handler(Looper.getMainLooper());
        Runnable dispatchNoteTextEdit = () -> {
            String nt = titleInput.getText().toString().trim();
            String nd = detailsInput.getText().toString();
            if (!nt.equals(savedTitle[0]) || !nd.equals(savedDetails[0])) {
                savedTitle[0] = nt;
                savedDetails[0] = nd;
                try {
                    host.dispatch(new JSONObject()
                            .put("type", "task.edit")
                            .put("id", noteId)
                            .put("title", nt)
                            .put("details", nd));
                } catch (JSONException ignored) {}
            }
        };
        Runnable debouncedNoteSave = () -> {
            if (deletedOrClosed[0]) return;
            if (!shouldAutoSaveNote(titleInput.getText().toString(), detailsInput.getText().toString())) return;
            dispatchNoteTextEdit.run();
        };

        TextWatcher watcher = new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void onTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void afterTextChanged(Editable s) {
                refreshLinks.run();
                if (!deletedOrClosed[0]) {
                    autoSaveHandler.removeCallbacks(debouncedNoteSave);
                    autoSaveHandler.postDelayed(debouncedNoteSave, EDIT_AUTOSAVE_DEBOUNCE_MS);
                }
            }
        };
        titleInput.addTextChangedListener(watcher);
        detailsInput.addTextChangedListener(watcher);

        titleInput.setOnEditorActionListener((v, actionId, ev) -> {
            boolean isEnter = ev != null && ev.getKeyCode() == KeyEvent.KEYCODE_ENTER && ev.getAction() == KeyEvent.ACTION_DOWN;
            if (actionId == EditorInfo.IME_ACTION_NEXT || isEnter) {
                detailsInput.requestFocus();
                return true;
            }
            return false;
        });

        final java.util.Set<String> removedNoteImageIds = new java.util.HashSet<>();
        final Runnable[] refreshImages = new Runnable[1];
        refreshImages[0] = () -> {
            String shId = curList[0].optString("sharedId", "");
            populateImageGallery(ctx, imgRow, shId, curImages[0], preparing[0], 120, p, host, (idx, onRestored) -> {
                JSONObject removeAction = null;
                try {
                    removeAction = buildImageRemoveAction(noteId, curImages[0], idx);
                    String rid = removeAction.optString("removeId", "");
                    if (!rid.isEmpty()) removedNoteImageIds.add(rid);
                } catch (JSONException ignored) {}
                curImages[0] = removeAtIndex(curImages[0], idx);
                int remainingImages = countRemainingNoteImages(
                        findTaskInBoard(host.currentBoard(), noteId),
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
                        host.dispatch(new JSONObject().put("type", "task.delete").put("id", noteId));
                    } catch (JSONException ignored) {}
                    return;
                }
                if (act == ImageRemoveAction.FLUSH_TEXT_THEN_UPDATE_IMAGES) {
                    autoSaveHandler.removeCallbacks(debouncedNoteSave);
                    dispatchNoteTextEdit.run();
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
                curImages[0] = replaceAtIndex(curImages[0], idx, edited);
                try {
                    host.dispatch(new JSONObject()
                            .put("type", "task.images")
                            .put("id", noteId)
                            .put("images", curImages[0]));
                } catch (JSONException ignored) {}
                refreshImages[0].run();
            });
            addImgBtn.setVisibility(curImages[0].length() + preparing[0] >= 10 ? View.GONE : View.VISIBLE);
        };
        refreshImages[0].run();

        Runnable flushOrDelete = () -> {
            autoSaveHandler.removeCallbacksAndMessages(null);
            if (deletedOrClosed[0]) return;
            String nt = titleInput.getText().toString().trim();
            String nd = detailsInput.getText().toString();
            if (nt.isEmpty() && nd.trim().isEmpty() && curImages[0].length() == 0 && preparing[0] == 0) {
                deletedOrClosed[0] = true;
                try {
                    host.dispatch(new JSONObject().put("type", "task.delete").put("id", noteId));
                } catch (JSONException ignored) {}
                return;
            }
            dispatchNoteTextEdit.run();
        };

        placeBtn.setOnClickListener(v -> PopoverMenus.showListPickerSheet(
                ctx, "Move to", host.currentBoard(), curList[0].optString("id"), p, fonts,
                (catName, pickedList) -> {
                    flushOrDelete.run();
                    String targetId = pickedList.optString("id");
                    if (!targetId.equals(curList[0].optString("id"))) {
                        try {
                            host.dispatch(new JSONObject()
                                    .put("type", "task.move")
                                    .put("id", noteId)
                                    .put("listId", targetId)
                                    .put("first", true));
                        } catch (JSONException ignored) {}
                        curCatName[0] = catName;
                        curList[0] = pickedList;
                        placeText.setText(formatPlaceSpan(catName, pickedList.optString("name", "List"), p, fonts, true));
                        // A reminder on a shared list's item can't repeat.
                        if (!pickedList.optString("sharedId").isEmpty() && curReminder[0] != null) {
                            curReminder[0].remove("repeat");
                        }
                        refreshReminder[0].run();
                    }
                }));

        final java.util.function.BiConsumer<List<ImageShrinker.Shrunk>, Runnable> attachPicked = (picked, done) ->
                host.attachStagedImages(noteId, picked, () -> {
                    JSONObject fresh = findTaskInBoard(host.currentBoard(), noteId);
                    if (fresh != null) curImages[0] = copyJsonArray(fresh.optJSONArray("images"));
                    done.run();
                });
        addImgBtn.setOnClickListener(v -> PopoverMenus.showImageSourceMenu(v, p, fonts,
                () -> pickImages(host, true, curImages[0].length(), preparing, refreshImages[0], attachPicked),
                () -> pickImages(host, false, curImages[0].length(), preparing, refreshImages[0], attachPicked)));

        // A due reminder on a note is marked done here, or from its notification. The page closes into its card,
        // where the change shows.
        Runnable reminderDone = () -> {
            flushOrDelete.run();
            boolean deleted = deletedOrClosed[0];
            deletedOrClosed[0] = true;
            Runnable finish = () -> {
                dialog.dismiss();
                // Done on its notification may have moved it on already.
                JSONObject live = findTaskInBoard(host.currentBoard(), noteId);
                JSONObject now = live != null ? live.optJSONObject("reminder") : null;
                if (deleted || now == null || !now.optString("date").equals(curReminder[0].optString("date"))
                        || !now.optString("time").equals(curReminder[0].optString("time"))) return;
                try {
                    host.dispatch(new JSONObject().put("type", "task.reminder-done").put("id", noteId));
                } catch (JSONException ignored) {}
            };
            if (deleted) finish.run();
            else UiStyle.shrinkIntoCard(dialog, finish);
        };
        menuBtn.setOnClickListener(v -> PopoverMenus.showItemMenu(v, true,
                ReminderFormatter.isOverdue(curReminder[0], false, System.currentTimeMillis()) ? reminderDone : null, p, fonts, () -> {
            // The page closes into its card, which then turns into a task on the board. One left empty is simply
            // deleted.
            flushOrDelete.run();
            if (deletedOrClosed[0]) {
                dialog.dismiss();
                return;
            }
            host.turnItemInto(noteId, "task", turn -> {
                autoSaveHandler.removeCallbacksAndMessages(null);
                deletedOrClosed[0] = true;
                UiStyle.shrinkIntoCard(dialog, () -> {
                    dialog.dismiss();
                    turn.run();
                });
            });
        }, () -> {
            autoSaveHandler.removeCallbacksAndMessages(null);
            deletedOrClosed[0] = true;
            UiStyle.sinkAway(dialog, dialog::dismiss);
            try {
                host.dispatch(new JSONObject().put("type", "task.delete").put("id", noteId));
            } catch (JSONException ignored) {}
        }));

        backBtn.setOnClickListener(v -> {
            flushOrDelete.run();
            boolean deleted = deletedOrClosed[0];
            deletedOrClosed[0] = true;
            if (deleted) UiStyle.sinkAway(dialog, dialog::dismiss);
            else UiStyle.shrinkIntoCard(dialog, dialog::dismiss);
        });
        host.registerOpenDialog(dialog, flushOrDelete);
        dialog.setOnDismissListener(d -> {
            autoSaveHandler.removeCallbacksAndMessages(null);
            host.unregisterOpenDialog(dialog);
            UiStyle.revealHiddenCard();
            flushOrDelete.run();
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
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN);
        }
        if (!host.isTabletMode()) {
            UiStyle.cardPageParts(dialog, null, titleInput, detailsInput);
            UiStyle.growFromCard(dialog);
        }
        else UiStyle.pendingCard = null;
        UiStyle.show(dialog);
    }

    // =========================================================================
    // 4. FULL-SCREEN IMAGE VIEWER (`dialog.image-viewer`, Section 2.3)
    // =========================================================================
    static void showImageViewer(
            Context ctx, String listSharedId, JSONArray images, int startIndex,
            Host host, ImageRemover onRemoveAt, java.util.function.BiConsumer<Integer, JSONObject> onReplaceAt) {
        if (images == null || images.length() == 0) return;
        final Bitmap[] shownBitmap = {null};
        final byte[][] shownBytes = {null};
        final int[] curIdx = {Math.max(0, Math.min(startIndex, images.length() - 1))};
        final JSONArray[] curArr = {copyJsonArray(images)};

        Dialog d = UiStyle.createFullScreenDialog(ctx, 0xF7000000, WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN);
        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xF7000000);

        LinearLayout hdr = new LinearLayout(ctx);
        hdr.setOrientation(LinearLayout.HORIZONTAL);
        hdr.setGravity(Gravity.CENTER_VERTICAL);
        hdr.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 8));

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

        NoticasIcons.IconView downloadBtn = new NoticasIcons.IconView(ctx, "download", 20f, 0xFFFFFFFF);
        downloadBtn.setContentDescription("Download image");
        downloadBtn.setBackground(UiStyle.pressedFill(0x29FFFFFF, 0xFFFFFFFF));
        downloadBtn.setClickable(true);
        downloadBtn.setFocusable(true);
        hdr.addView(downloadBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));

        // Edit opens the picture editor; saved, the edited copy takes the picture's place (image-views.js edit).
        // Edit and Remove are named as well as drawn, on a light fill, so they stand out against the dark
        // (.image-viewer-action).
        View editBtn = viewerAction(ctx, host.fonts(), "edit", "Edit", "Edit image");
        editBtn.setVisibility(onReplaceAt != null ? View.VISIBLE : View.GONE);
        LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 44));
        elp.leftMargin = UiStyle.dp(ctx, 4);
        hdr.addView(editBtn, elp);

        View trashBtn = viewerAction(ctx, host.fonts(), "trash", "Remove", "Remove image");
        trashBtn.setVisibility(onRemoveAt != null ? View.VISIBLE : View.GONE);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 44));
        tlp.leftMargin = UiStyle.dp(ctx, 4);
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
        statusTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        statusTv.setTextColor(0xCCFFFFFF);
        statusTv.setGravity(Gravity.CENTER);
        statusTv.setPadding(UiStyle.dp(ctx, 24), 0, UiStyle.dp(ctx, 24), 0);
        statusTv.setVisibility(View.GONE);
        FrameLayout.LayoutParams stlp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        stlp.gravity = Gravity.CENTER;
        stage.addView(statusTv, stlp);

        NoticasIcons.IconView prevBtn = new NoticasIcons.IconView(ctx, "chevron-left", 24f, 0xFFFFFFFF);
        prevBtn.setContentDescription("Previous image");
        FrameLayout.LayoutParams plp = new FrameLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48));
        plp.gravity = Gravity.START | Gravity.CENTER_VERTICAL;
        stage.addView(prevBtn, plp);

        NoticasIcons.IconView nextBtn = new NoticasIcons.IconView(ctx, "chevron-right", 24f, 0xFFFFFFFF);
        nextBtn.setContentDescription("Next image");
        FrameLayout.LayoutParams nlp = new FrameLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48));
        nlp.gravity = Gravity.END | Gravity.CENTER_VERTICAL;
        stage.addView(nextBtn, nlp);
        root.addView(stage, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        Runnable render = () -> {
            int total = curArr[0].length();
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
            JSONObject ref = curArr[0].optJSONObject(curIdx[0]);
            if (ref != null) {
                host.loadImageAsync(listSharedId, ref, bytes -> {
                    if (ref != curArr[0].optJSONObject(curIdx[0])) return;
                    if (bytes == null || bytes.length == 0) {
                        imgMainHandler.post(() -> {
                            if (d.isShowing() && ref == curArr[0].optJSONObject(curIdx[0])) {
                                statusTv.setText("This image isn’t on this device yet.");
                                statusTv.setVisibility(View.VISIBLE);
                            }
                        });
                        return;
                    }
                    imgDecodePool.execute(() -> {
                        Bitmap bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                        imgMainHandler.post(() -> {
                            if (d.isShowing() && ref == curArr[0].optJSONObject(curIdx[0])) {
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
        Runnable goNext = () -> { if (curIdx[0] < curArr[0].length() - 1) { curIdx[0]++; render.run(); } };
        prevBtn.setOnClickListener(v -> goPrev.run());
        nextBtn.setOnClickListener(v -> goNext.run());
        photo.setOnSwipe(goPrev, goNext);
        downloadBtn.setOnClickListener(v -> {
            byte[] bytes = shownBytes[0];
            JSONObject ref = curArr[0].optJSONObject(curIdx[0]);
            if (bytes == null || bytes.length == 0 || ref == null) return;
            String id = ref.optString("id", "image");
            String name = "noticas-" + id.substring(0, Math.min(8, id.length())) + ".jpg";
            imgDecodePool.execute(() -> {
                boolean saved = saveImageToPictures(ctx, name, bytes);
                imgMainHandler.post(() -> android.widget.Toast.makeText(
                        ctx, saved ? "Image saved." : "Couldn’t save image.", android.widget.Toast.LENGTH_SHORT).show());
            });
        });
        editBtn.setOnClickListener(v -> {
            Bitmap bmp = shownBitmap[0];
            JSONObject ref = curArr[0].optJSONObject(curIdx[0]);
            if (bmp == null || ref == null || onReplaceAt == null) return;
            ImageEditor.show(ctx, bmp, host.fonts(), edited -> host.storeEditedImage(edited, stored -> {
                if (stored == null || !d.isShowing()) return;
                int at = -1;
                for (int i = 0; i < curArr[0].length(); i++) if (curArr[0].opt(i) == ref) at = i;
                if (at < 0) return;
                try { curArr[0].put(at, stored); } catch (JSONException ignored) { return; }
                onReplaceAt.accept(at, stored);
                curIdx[0] = at;
                render.run();
            }));
        });
        trashBtn.setOnClickListener(v -> {
            int removed = curIdx[0];
            JSONObject ref = curArr[0].optJSONObject(removed);
            String removedId = ref != null ? ref.optString("id", "") : "";
            curArr[0] = removeAtIndex(curArr[0], removed);
            if (onRemoveAt != null) onRemoveAt.removeAt(removed, restored -> {
                // Undo brings the picture back on screen.
                if (!d.isShowing() || restored == null) return;
                curArr[0] = copyJsonArray(restored);
                curIdx[0] = removed;
                for (int i = 0; i < curArr[0].length(); i++) {
                    JSONObject image = curArr[0].optJSONObject(i);
                    if (image != null && removedId.equals(image.optString("id", ""))) curIdx[0] = i;
                }
                render.run();
            });
            render.run();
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
    private static View viewerAction(Context ctx, UiStyle.Fonts fonts, String iconName, String label, String description) {
        LinearLayout b = new LinearLayout(ctx);
        b.setOrientation(LinearLayout.HORIZONTAL);
        b.setGravity(Gravity.CENTER_VERTICAL);
        b.setPadding(UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 16), 0);
        b.setBackground(UiStyle.pressedFill(0x29FFFFFF, 0xFFFFFFFF));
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
                        row.setBackground(UiStyle.sharpBox(p.background, p.accent, UiStyle.dp(v.getContext(), 2)));
                        row.setElevation(UiStyle.dp(v.getContext(), 6));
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
                                    row.setElevation(0);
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
        float half = (line - content) / 2f;
        // The extra spacing goes under each line, the last one too, so the half that belongs above the first line
        // moves into the top padding and comes off the bottom.
        et.setLineSpacing(line - content, 1f);
        et.setPadding(0, Math.round(UiStyle.dp(ctx, padTop) + half), 0,
                Math.max(0, Math.round(UiStyle.dp(ctx, padBottom) - half)));
        et.setMinHeight(UiStyle.dp(ctx, minHeightPx));
    }

    private static EditText borderlessInput(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, String hint, int textSp, boolean singleLineTitle) {
        EditText et = new EditText(ctx);
        et.setHint(hint);
        et.setHintTextColor(p.quietIcon);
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

    /** "Category / List": the category muted and regular; on a task's page the list in ink at 600, on a note's muted. */
    private static SpannableString formatPlaceSpan(String catName, String listName, ThemePalette p, UiStyle.Fonts fonts, boolean note) {
        String s = catName + " / " + listName;
        SpannableString span = new SpannableString(s);
        int sepEnd = Math.min(catName.length() + 3, s.length());
        span.setSpan(new ForegroundColorSpan(p.muted), 0, sepEnd, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
        span.setSpan(new ForegroundColorSpan(note ? p.muted : p.foreground), sepEnd, s.length(), Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
        // .task-screen-list sets its three parts 6px apart (gap), narrower than a 13px monospace space (7.8px).
        if (sepEnd == catName.length() + 3) {
            span.setSpan(new android.text.style.ScaleXSpan(6f / 7.8f), catName.length(), catName.length() + 1,
                    Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
            span.setSpan(new android.text.style.ScaleXSpan(6f / 7.8f), catName.length() + 2, catName.length() + 3,
                    Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        if (android.os.Build.VERSION.SDK_INT >= 28) {
            span.setSpan(new android.text.style.TypefaceSpan(fonts.regular), 0, sepEnd, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
            span.setSpan(new android.text.style.TypefaceSpan(note ? fonts.regular : fonts.semiBold), sepEnd, s.length(),
                    Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        return span;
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
            NoticasIcons.IconView bell = new NoticasIcons.IconView(ctx, "bell", 20f, tint);
            bell.setContentDescription("Add reminder");
            bell.setOnClickListener(v -> onPick.run());
            row.addView(bell, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));
            return;
        }

        LinearLayout pickGroup = new LinearLayout(ctx);
        pickGroup.setOrientation(LinearLayout.HORIZONTAL);
        pickGroup.setGravity(Gravity.CENTER_VERTICAL);
        pickGroup.setMinimumHeight(UiStyle.dp(ctx, 44));
        pickGroup.setClickable(true);
        pickGroup.setFocusable(true);
        pickGroup.setOnClickListener(v -> onPick.run());

        NoticasIcons.IconView bell = new NoticasIcons.IconView(ctx, "bell", 20f, tint);
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
        if (compactIconOnly) blp.leftMargin = UiStyle.dp(ctx, 12);
        blp.rightMargin = UiStyle.dp(ctx, compactIconOnly ? 10 : 18);
        pickGroup.addView(bell, blp);

        TextView label = new TextView(ctx);
        label.setTypeface(fonts.regular);
        String formatted = hasRem ? ReminderFormatter.format(reminder, nowMs, is24h) : "";
        if (hasRem) {
            label.setText(formatted);
            label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            label.setTextColor(tint);
            label.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 5), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 5));
            label.setBackground(UiStyle.sharpBox(0x00000000, overdue ? p.danger : p.line, UiStyle.dp(ctx, 1)));
        } else {
            label.setText("Add reminder");
            label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            label.setTextColor(p.quietIcon);
        }
        pickGroup.addView(label);

        JSONObject repObj = hasRem ? reminder.optJSONObject("repeat") : null;
        if (repObj != null) {
            NoticasIcons.IconView rep = new NoticasIcons.IconView(ctx, "repeat", 18f, tint);
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 18), UiStyle.dp(ctx, 18));
            rlp.leftMargin = UiStyle.dp(ctx, 10);
            pickGroup.addView(rep, rlp);
        }

        if (hasRem) {
            String desc = "Reminder " + formatted;
            if (repObj != null) desc += ", " + ReminderFormatter.describeRepeat(repObj);
            pickGroup.setContentDescription(desc + ". Change reminder");
        } else {
            pickGroup.setContentDescription("Add reminder");
        }
        row.addView(pickGroup);

        if (hasRem) {
            NoticasIcons.IconView clr = new NoticasIcons.IconView(ctx, "close", 20f, tint);
            clr.setContentDescription("Remove reminder");
            clr.setOnClickListener(v -> onClear.run());
            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44));
            clp.leftMargin = UiStyle.dp(ctx, 4);
            row.addView(clr, clp);
        }
    }

    private static void populateLinkPills(
            Context ctx, LinearLayout container, ThemePalette p, UiStyle.Fonts fonts, String text) {
        // linkButtonsHTML: each website address in the texts once, by its site and path.
        List<Links.Found> found = Links.distinct(text != null ? text : "");
        StringBuilder sig = new StringBuilder();
        for (Links.Found link : found) sig.append(link.href).append('\n');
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
            Uri hrefUri = link.href;
            String label = Links.label(hrefUri);

            LinearLayout pill = new LinearLayout(ctx);
            pill.setOrientation(LinearLayout.HORIZONTAL);
            pill.setGravity(Gravity.CENTER_VERTICAL);
            pill.setMinimumHeight(UiStyle.dp(ctx, 44));
            NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, "link", 18f, p.accentText);
            ic.setBaseStrokeWidth(2f);
            LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 18), UiStyle.dp(ctx, 18));
            ilp.rightMargin = UiStyle.dp(ctx, 8);
            pill.addView(ic, ilp);

            TextView tv = new TextView(ctx);
            tv.setText(label);
            tv.setTypeface(fonts.semiBold);
            tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            tv.setTextColor(p.accentText);
            tv.setSingleLine(true);
            tv.setEllipsize(TextUtils.TruncateAt.END);
            pill.addView(tv);

            pill.setOnClickListener(v -> {
                try {
                    ctx.startActivity(new Intent(Intent.ACTION_VIEW, hrefUri));
                } catch (RuntimeException ignored) {}
            });
            container.addView(pill);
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
        for (int i = 0; images != null && i < images.length(); i++) {
            final int idx = i;
            JSONObject ref = images.optJSONObject(i);
            if (ref == null) continue;
            FrameLayout tile = new FrameLayout(ctx);
            tile.setBackgroundColor(p.card);
            ImageView iv = new ImageView(ctx);
            iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
            tile.addView(iv, new FrameLayout.LayoutParams(size, size));
            host.loadImageAsync(listSharedId, ref, bytes -> {
                if (bytes != null && bytes.length > 0) {
                    imgDecodePool.execute(() -> {
                        Bitmap bmp = ImageShrinker.decodeSampled(bytes, size);
                        if (bmp == null) return;
                        imgMainHandler.post(() -> {
                            if (iv.isAttachedToWindow()) iv.setImageBitmap(bmp);
                        });
                    });
                }
            });
            tile.setOnClickListener(v -> showImageViewer(ctx, listSharedId, images, idx, host, onRemoveAt, onReplaceAt));
            tile.addView(circularRemoveBadge(ctx, () -> onRemoveAt.removeAt(idx, null)));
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
        NoticasIcons.IconView x = new NoticasIcons.IconView(ctx, "close", 13f, 0xFFFFFFFF);
        badge.addView(x, new FrameLayout.LayoutParams(s, s, Gravity.CENTER));
        badge.setOnClickListener(v -> onRemove.run());
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(s, s, Gravity.TOP | Gravity.END);
        lp.topMargin = UiStyle.dp(ctx, 4);
        lp.rightMargin = UiStyle.dp(ctx, 4);
        badge.setLayoutParams(lp);
        return badge;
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
        String st = savedTitle != null ? savedTitle : "";
        String sd = savedDetails != null ? savedDetails : "";
        if (!nt.equals(st) || !nd.equals(sd)) {
            return ImageRemoveAction.FLUSH_TEXT_THEN_UPDATE_IMAGES;
        }
        return ImageRemoveAction.UPDATE_IMAGES_ONLY;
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
