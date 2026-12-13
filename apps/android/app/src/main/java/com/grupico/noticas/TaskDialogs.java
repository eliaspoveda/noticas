package com.grupico.noticas;

import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.app.TimePickerDialog;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.text.format.DateFormat;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.GridLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.time.LocalDate;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.function.Consumer;

/**
 * Omarchy-styled native dialogs (0dp corners, 2dp accent border, JetBrains Mono typography):
 * task/note quick-add & editor with native DatePickerDialog/TimePickerDialog, Manage categories
 * with the 50-icon NoticasIcons picker, list reorder, search, appearance (all 25 palettes),
 * trash, backups, and settings.
 */
final class TaskDialogs {
    interface Actions {
        void dispatch(JSONObject action);
        void requestPickImage(String taskId);
        void requestTakePhoto(String taskId);
        void requestExportBackup(String format);
        void requestImportBackup();
        void requestGenerateRecoveryCode();
        void requestSync();
        void requestSignOut();
        void loadImageAsync(String listSharedId, JSONObject imageRef, Consumer<byte[]> onLoaded);
        JSONArray searchSync(String query);
        void openSharingOffers();
        void openListSharing(String listId);
        void openCategorySharing(JSONObject category);
        void deleteListInSharedCategory(String sharedCategoryId, String sharedId);
        void jumpToItem(String categoryId, String listId, String taskId, boolean isNote);
    }

    private TaskDialogs() {}

    static void showQuickAdd(
            Context ctx, String listId, boolean isNotes,
            ThemePalette palette, UiStyle.Fonts fonts, Actions actions) {
        LinearLayout box = paddedBox(ctx);
        EditText title = sharpInput(ctx, palette, fonts, isNotes ? "Note title (optional)" : "Task title",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        title.setTypeface(fonts.semiBold);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tlp.bottomMargin = UiStyle.dp(ctx, 10);
        box.addView(title, tlp);

        EditText details = sharpMultilineInput(ctx, palette, fonts,
                isNotes ? "Write your note…" : "Details (optional)", isNotes ? 5 : 3);
        box.addView(details, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        AlertDialog dialog = new AlertDialog.Builder(ctx)
                .setTitle(isNotes ? "New note" : "New task")
                .setView(box)
                .setPositiveButton("Save", (d, w) -> {
                    try {
                        actions.dispatch(new JSONObject()
                                .put("type", "task.add")
                                .put("listId", listId)
                                .put("title", title.getText().toString())
                                .put("details", details.getText().toString()));
                    } catch (JSONException ignored) {}
                })
                .setNegativeButton("Cancel", null)
                .create();
        UiStyle.showStyled(dialog, palette, fonts);
    }

    static void showItemEditor(
            Context ctx, JSONObject listObj, JSONObject item, boolean isNotes,
            JSONObject board, ThemePalette palette, UiStyle.Fonts fonts, Actions actions) {
        String taskId = item.optString("id");
        String listId = listObj.optString("id");
        String listSharedId = listObj.optString("sharedId", "");
        boolean is24h = DateFormat.is24HourFormat(ctx);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout box = paddedBox(ctx);
        scroll.addView(box);

        EditText title = sharpInput(ctx, palette, fonts, isNotes ? "Title" : "Task title",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        title.setTypeface(fonts.semiBold);
        title.setText(item.optString("title", ""));
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tlp.bottomMargin = UiStyle.dp(ctx, 10);
        box.addView(title, tlp);

        EditText details = sharpMultilineInput(ctx, palette, fonts, isNotes ? "Note" : "Details", isNotes ? 6 : 3);
        details.setText(item.optString("details", ""));
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        dlp.bottomMargin = UiStyle.dp(ctx, 12);
        box.addView(details, dlp);

        // Reminder controls with native DatePickerDialog & TimePickerDialog
        JSONObject initialRem = item.optJSONObject("reminder");
        final String[] remDate = {initialRem != null ? initialRem.optString("date", "") : ""};
        final String[] remTime = {initialRem != null ? initialRem.optString("time", "") : ""};
        final String[] remRepeat = {initialRem != null && initialRem.optJSONObject("repeat") != null
                ? initialRem.optJSONObject("repeat").optString("unit", "") : ""};

        if (!isNotes) {
            TextView remDisplay = new TextView(ctx);
            remDisplay.setTypeface(fonts.regular);
            remDisplay.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            remDisplay.setPadding(0, 0, 0, UiStyle.dp(ctx, 6));
            Runnable updateRemLabel = () -> {
                if (remDate[0].isEmpty()) {
                    remDisplay.setText("Reminder: none");
                    remDisplay.setTextColor(palette.muted);
                } else {
                    try {
                        JSONObject tmp = new JSONObject().put("date", remDate[0]);
                        if (!remTime[0].isEmpty()) tmp.put("time", remTime[0]);
                        String s = "Reminder: " + ReminderFormatter.format(tmp, System.currentTimeMillis(), is24h);
                        if (!remRepeat[0].isEmpty()) s += " (every " + remRepeat[0] + ")";
                        remDisplay.setText(s);
                        remDisplay.setTextColor(palette.accentText);
                    } catch (JSONException ignored) {}
                }
            };
            updateRemLabel.run();
            box.addView(remDisplay);

            HorizontalScrollView remBarScroll = new HorizontalScrollView(ctx);
            remBarScroll.setHorizontalScrollBarEnabled(false);
            LinearLayout remBar = new LinearLayout(ctx);
            remBar.setOrientation(LinearLayout.HORIZONTAL);
            remBarScroll.addView(remBar);

            remBar.addView(chipBtn(ctx, palette, fonts, "Today", v -> {
                remDate[0] = LocalDate.now().toString();
                updateRemLabel.run();
            }));
            remBar.addView(chipBtn(ctx, palette, fonts, "Tomorrow", v -> {
                remDate[0] = LocalDate.now().plusDays(1).toString();
                updateRemLabel.run();
            }));
            remBar.addView(chipBtn(ctx, palette, fonts, "Date…", v -> {
                LocalDate cur = LocalDate.now();
                if (!remDate[0].isEmpty()) {
                    try { cur = LocalDate.parse(remDate[0]); } catch (RuntimeException ignored) {}
                }
                new DatePickerDialog(ctx, (view, y, m, d) -> {
                    remDate[0] = String.format(Locale.US, "%04d-%02d-%02d", y, m + 1, d);
                    updateRemLabel.run();
                }, cur.getYear(), cur.getMonthValue() - 1, cur.getDayOfMonth()).show();
            }));
            remBar.addView(chipBtn(ctx, palette, fonts, "Time…", v -> {
                int h = 9, min = 0;
                if (!remTime[0].isEmpty()) {
                    try {
                        LocalTime lt = LocalTime.parse(remTime[0]);
                        h = lt.getHour();
                        min = lt.getMinute();
                    } catch (RuntimeException ignored) {}
                }
                new TimePickerDialog(ctx, (view, hh, mm) -> {
                    if (remDate[0].isEmpty()) remDate[0] = LocalDate.now().toString();
                    remTime[0] = String.format(Locale.US, "%02d:%02d", hh, mm);
                    updateRemLabel.run();
                }, h, min, is24h).show();
            }));
            remBar.addView(chipBtn(ctx, palette, fonts, "Repeat…", v -> {
                String[] opts = {"Does not repeat", "Every day", "Every week", "Every month", "Every year"};
                String[] vals = {"", "day", "week", "month", "year"};
                AlertDialog rd = new AlertDialog.Builder(ctx)
                        .setTitle("Repeat")
                        .setItems(opts, (d2, i) -> {
                            remRepeat[0] = vals[i];
                            if (!vals[i].isEmpty() && remDate[0].isEmpty()) remDate[0] = LocalDate.now().toString();
                            updateRemLabel.run();
                        })
                        .create();
                UiStyle.showStyled(rd, palette, fonts);
            }));
            remBar.addView(chipBtn(ctx, palette, fonts, "Clear", v -> {
                remDate[0] = "";
                remTime[0] = "";
                remRepeat[0] = "";
                updateRemLabel.run();
            }));

            LinearLayout.LayoutParams rblp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rblp.bottomMargin = UiStyle.dp(ctx, 12);
            box.addView(remBarScroll, rblp);

            if (item.optString("parentId").isEmpty()) {
                Button addSub = sharpActionButton(ctx, palette, fonts, "+ Add subtask");
                addSub.setOnClickListener(v -> showTextPrompt(ctx, "New subtask", "Subtask title", "", palette, fonts, sub -> {
                    if (!sub.trim().isEmpty()) {
                        try {
                            actions.dispatch(new JSONObject()
                                    .put("type", "task.subtask.add")
                                    .put("listId", listId)
                                    .put("parentId", taskId)
                                    .put("title", sub));
                        } catch (JSONException ignored) {}
                    }
                }));
                LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 40));
                slp.bottomMargin = UiStyle.dp(ctx, 10);
                box.addView(addSub, slp);
            }
        }

        // Async image thumbnails
        JSONArray imgs = item.optJSONArray("images");
        if (imgs != null && imgs.length() > 0) {
            HorizontalScrollView hscroll = new HorizontalScrollView(ctx);
            LinearLayout strip = new LinearLayout(ctx);
            strip.setOrientation(LinearLayout.HORIZONTAL);
            int thumbPx = UiStyle.dp(ctx, 88);
            for (int i = 0; i < imgs.length(); i++) {
                JSONObject ref = imgs.optJSONObject(i);
                if (ref == null) continue;
                ImageView iv = new ImageView(ctx);
                iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
                iv.setBackgroundColor(palette.surface);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(thumbPx, thumbPx);
                lp.rightMargin = UiStyle.dp(ctx, 6);
                strip.addView(iv, lp);
                actions.loadImageAsync(listSharedId, ref, bytes -> {
                    if (bytes != null && bytes.length > 0) {
                        Bitmap bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                        if (bmp != null) iv.setImageBitmap(bmp);
                    }
                });
            }
            hscroll.addView(strip);
            LinearLayout.LayoutParams hslp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            hslp.bottomMargin = UiStyle.dp(ctx, 10);
            box.addView(hscroll, hslp);
        }

        LinearLayout imgButtons = new LinearLayout(ctx);
        imgButtons.setOrientation(LinearLayout.HORIZONTAL);
        Button pickImg = sharpActionButton(ctx, palette, fonts, "Attach image");
        pickImg.setOnClickListener(v -> actions.requestPickImage(taskId));
        LinearLayout.LayoutParams p1 = new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 40), 1f);
        p1.rightMargin = UiStyle.dp(ctx, 6);
        imgButtons.addView(pickImg, p1);

        Button takePhoto = sharpActionButton(ctx, palette, fonts, "Camera");
        takePhoto.setOnClickListener(v -> actions.requestTakePhoto(taskId));
        imgButtons.addView(takePhoto, new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 40), 1f));
        box.addView(imgButtons);

        // Move to another list button
        List<JSONObject> allLists = collectAllLists(board);
        if (allLists.size() > 1) {
            Button moveBtn = sharpActionButton(ctx, palette, fonts, "Move to list…");
            moveBtn.setOnClickListener(v -> {
                String[] labels = new String[allLists.size()];
                for (int i = 0; i < allLists.size(); i++) {
                    JSONObject entry = allLists.get(i);
                    labels[i] = entry.optString("catName") + " / " + entry.optString("listName");
                }
                AlertDialog md = new AlertDialog.Builder(ctx)
                        .setTitle("Move to list")
                        .setItems(labels, (d2, idx) -> {
                            String targetListId = allLists.get(idx).optString("listId");
                            if (!targetListId.equals(listId)) {
                                try {
                                    actions.dispatch(new JSONObject()
                                            .put("type", "task.move")
                                            .put("id", taskId)
                                            .put("listId", targetListId)
                                            .put("first", true));
                                } catch (JSONException ignored) {}
                            }
                        })
                        .create();
                UiStyle.showStyled(md, palette, fonts);
            });
            LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 40));
            mlp.topMargin = UiStyle.dp(ctx, 8);
            box.addView(moveBtn, mlp);
        }

        AlertDialog dialog = new AlertDialog.Builder(ctx)
                .setTitle(isNotes ? "Edit note" : "Edit task")
                .setView(scroll)
                .setPositiveButton("Save", (d, w) -> {
                    try {
                        actions.dispatch(new JSONObject()
                                .put("type", "task.edit")
                                .put("id", taskId)
                                .put("title", title.getText().toString())
                                .put("details", details.getText().toString()));
                        if (!isNotes) {
                            if (remDate[0].isEmpty()) {
                                if (initialRem != null) {
                                    actions.dispatch(new JSONObject()
                                            .put("type", "task.reminder")
                                            .put("id", taskId)
                                            .put("reminder", JSONObject.NULL));
                                }
                            } else {
                                JSONObject rem = new JSONObject().put("date", remDate[0]);
                                if (!remTime[0].isEmpty()) rem.put("time", remTime[0]);
                                if (!remRepeat[0].isEmpty()) {
                                    rem.put("repeat", new JSONObject().put("every", 1).put("unit", remRepeat[0]));
                                }
                                actions.dispatch(new JSONObject()
                                        .put("type", "task.reminder")
                                        .put("id", taskId)
                                        .put("reminder", rem));
                            }
                        }
                    } catch (JSONException ignored) {}
                })
                .setNeutralButton("Delete", (d, w) -> {
                    try {
                        actions.dispatch(new JSONObject().put("type", "task.delete").put("id", taskId));
                    } catch (JSONException ignored) {}
                })
                .setNegativeButton("Cancel", null)
                .create();
        UiStyle.showStyled(dialog, palette, fonts);
    }

    static void showNewListDialog(
            Context ctx, String categoryId, ThemePalette palette, UiStyle.Fonts fonts, Actions actions) {
        LinearLayout box = paddedBox(ctx);
        EditText nameInput = sharpInput(ctx, palette, fonts, "List name",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        LinearLayout.LayoutParams nlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        nlp.bottomMargin = UiStyle.dp(ctx, 12);
        box.addView(nameInput, nlp);

        // Sharp Tasks / Notes segmented toggle
        LinearLayout seg = new LinearLayout(ctx);
        seg.setOrientation(LinearLayout.HORIZONTAL);
        final boolean[] isNotes = {false};
        Button tasksBtn = sharpActionButton(ctx, palette, fonts, "Tasks");
        Button notesBtn = sharpActionButton(ctx, palette, fonts, "Notes");
        Runnable syncSeg = () -> {
            tasksBtn.setBackground(UiStyle.sharpBox(
                    !isNotes[0] ? palette.selection : 0x00000000, palette.fieldLine, UiStyle.dp(ctx, 1)));
            tasksBtn.setTextColor(!isNotes[0] ? palette.foreground : palette.muted);
            notesBtn.setBackground(UiStyle.sharpBox(
                    isNotes[0] ? palette.selection : 0x00000000, palette.fieldLine, UiStyle.dp(ctx, 1)));
            notesBtn.setTextColor(isNotes[0] ? palette.foreground : palette.muted);
        };
        syncSeg.run();
        tasksBtn.setOnClickListener(v -> { isNotes[0] = false; syncSeg.run(); });
        notesBtn.setOnClickListener(v -> { isNotes[0] = true; syncSeg.run(); });

        LinearLayout.LayoutParams s1 = new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 42), 1f);
        s1.rightMargin = UiStyle.dp(ctx, 8);
        seg.addView(tasksBtn, s1);
        seg.addView(notesBtn, new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 42), 1f));
        box.addView(seg);

        AlertDialog dialog = new AlertDialog.Builder(ctx)
                .setTitle("New list")
                .setView(box)
                .setPositiveButton("Create", (d, w) -> {
                    String name = nameInput.getText().toString().trim();
                    if (!name.isEmpty()) {
                        try {
                            JSONObject act = new JSONObject()
                                    .put("type", "list.add")
                                    .put("categoryId", categoryId)
                                    .put("name", name);
                            if (isNotes[0]) act.put("kind", "notes");
                            actions.dispatch(act);
                        } catch (JSONException ignored) {}
                    }
                })
                .setNegativeButton("Cancel", null)
                .create();
        UiStyle.showStyled(dialog, palette, fonts);
    }

    static void showListMenu(
            Context ctx, String listId, String listName, boolean isNotes,
            boolean isShared, boolean authenticated, String inSharedCategoryId, String sharedId,
            JSONObject activeCategory, ThemePalette palette, UiStyle.Fonts fonts, Actions actions) {
        List<String> labels = new ArrayList<>();
        if (authenticated) labels.add(isShared ? "Sharing…" : "Share list…");
        labels.add("Rename list");
        if (activeCategory != null && activeCategory.optJSONArray("lists") != null
                && activeCategory.optJSONArray("lists").length() > 1) {
            labels.add("Reorder lists…");
        }
        labels.add(isNotes ? "Change to task list" : "Change to notes list");
        labels.add("Sort by…");
        if (!isNotes) labels.add("Delete completed tasks");
        if (!isShared) {
            labels.add("Delete list");
        } else if (!inSharedCategoryId.isEmpty() && !sharedId.isEmpty()) {
            labels.add("Delete list in category");
        }

        AlertDialog dialog = new AlertDialog.Builder(ctx)
                .setTitle(listName)
                .setItems(labels.toArray(new String[0]), (d, which) -> {
                    String choice = labels.get(which);
                    if (choice.startsWith("Share") || choice.startsWith("Sharing")) {
                        actions.openListSharing(listId);
                    } else if (choice.startsWith("Rename")) {
                        showTextPrompt(ctx, "Rename list", "List name", listName, palette, fonts, name -> {
                            try {
                                actions.dispatch(new JSONObject()
                                        .put("type", "list.rename")
                                        .put("id", listId)
                                        .put("name", name));
                            } catch (JSONException ignored) {}
                        });
                    } else if (choice.startsWith("Reorder")) {
                        showListReorderDialog(ctx, activeCategory, palette, fonts, actions);
                    } else if (choice.startsWith("Change")) {
                        try {
                            actions.dispatch(new JSONObject()
                                    .put("type", "list.kind")
                                    .put("id", listId)
                                    .put("kind", isNotes ? "tasks" : "notes"));
                        } catch (JSONException ignored) {}
                    } else if (choice.startsWith("Sort")) {
                        String[] orders = isNotes ? new String[]{"manual", "name"} : new String[]{"manual", "name", "reminder"};
                        String[] orderLabels = isNotes ? new String[]{"My order", "By name"} : new String[]{"My order", "By name", "By reminder"};
                        AlertDialog sd = new AlertDialog.Builder(ctx)
                                .setTitle("Sort by")
                                .setItems(orderLabels, (d2, idx) -> {
                                    try {
                                        actions.dispatch(new JSONObject()
                                                .put("type", "list.sort")
                                                .put("id", listId)
                                                .put("sortOrder", orders[idx]));
                                    } catch (JSONException ignored) {}
                                })
                                .create();
                        UiStyle.showStyled(sd, palette, fonts);
                    } else if (choice.startsWith("Delete completed")) {
                        AlertDialog cd = new AlertDialog.Builder(ctx)
                                .setTitle("Delete completed tasks?")
                                .setMessage("This permanently deletes completed tasks from “" + listName + "”.")
                                .setPositiveButton("Delete", (d2, w2) -> {
                                    try {
                                        actions.dispatch(new JSONObject().put("type", "list.delete-completed").put("id", listId));
                                    } catch (JSONException ignored) {}
                                })
                                .setNegativeButton("Cancel", null)
                                .create();
                        UiStyle.showStyled(cd, palette, fonts);
                    } else if (choice.startsWith("Delete list in category")) {
                        actions.deleteListInSharedCategory(inSharedCategoryId, sharedId);
                    } else if (choice.startsWith("Delete list")) {
                        try {
                            actions.dispatch(new JSONObject().put("type", "list.delete").put("id", listId));
                        } catch (JSONException ignored) {}
                    }
                })
                .create();
        UiStyle.showStyled(dialog, palette, fonts);
    }

    static void showListReorderDialog(
            Context ctx, JSONObject activeCategory, ThemePalette palette, UiStyle.Fonts fonts, Actions actions) {
        if (activeCategory == null) return;
        JSONArray lists = activeCategory.optJSONArray("lists");
        if (lists == null || lists.length() < 2) return;
        String catId = activeCategory.optString("id");

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout box = paddedBox(ctx);
        scroll.addView(box);

        AlertDialog dialog = new AlertDialog.Builder(ctx)
                .setTitle("Reorder lists")
                .setView(scroll)
                .setNegativeButton("Done", null)
                .create();

        for (int i = 0; i < lists.length(); i++) {
            JSONObject l = lists.optJSONObject(i);
            if (l == null) continue;
            final int idx = i;
            final String lid = l.optString("id");

            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setMinimumHeight(UiStyle.dp(ctx, 48));
            row.setBackgroundColor(palette.surface);
            row.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 6));

            TextView name = new TextView(ctx);
            name.setText(l.optString("name", "List"));
            name.setTypeface(fonts.regular);
            name.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            name.setTextColor(palette.foreground);
            row.addView(name, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            if (idx > 0) {
                Button up = chipBtn(ctx, palette, fonts, "↑", v -> {
                    dialog.dismiss();
                    try {
                        actions.dispatch(new JSONObject()
                                .put("type", "list.move")
                                .put("id", lid)
                                .put("categoryId", catId)
                                .put("toIndex", idx - 1));
                    } catch (JSONException ignored) {}
                });
                row.addView(up);
            }
            if (idx < lists.length() - 1) {
                Button down = chipBtn(ctx, palette, fonts, "↓", v -> {
                    dialog.dismiss();
                    try {
                        actions.dispatch(new JSONObject()
                                .put("type", "list.move")
                                .put("id", lid)
                                .put("categoryId", catId)
                                .put("toIndex", idx + 1));
                    } catch (JSONException ignored) {}
                });
                row.addView(down);
            }

            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rlp.bottomMargin = UiStyle.dp(ctx, 6);
            box.addView(row, rlp);
        }

        UiStyle.showStyled(dialog, palette, fonts);
    }

    static void showOverflowCategoriesMenu(
            Context ctx, List<JSONObject> hiddenCategories,
            ThemePalette palette, UiStyle.Fonts fonts,
            Consumer<String> onSelectCategory, Runnable onManageCategories) {
        List<String> labels = new ArrayList<>();
        for (JSONObject c : hiddenCategories) {
            labels.add(c.optString("name", "Category"));
        }
        labels.add("Manage categories…");

        AlertDialog dialog = new AlertDialog.Builder(ctx)
                .setTitle("Categories")
                .setItems(labels.toArray(new String[0]), (d, which) -> {
                    if (which < hiddenCategories.size()) {
                        onSelectCategory.accept(hiddenCategories.get(which).optString("id"));
                    } else {
                        onManageCategories.run();
                    }
                })
                .create();
        UiStyle.showStyled(dialog, palette, fonts);
    }

    static void showCategoryManager(
            Context ctx, JSONObject board, boolean authenticated,
            ThemePalette palette, UiStyle.Fonts fonts, Actions actions) {
        if (board == null) return;
        JSONArray cats = board.optJSONArray("categories");
        if (cats == null) return;

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout box = paddedBox(ctx);
        scroll.addView(box);

        AlertDialog dialog = new AlertDialog.Builder(ctx)
                .setTitle("Manage categories")
                .setView(scroll)
                .setNegativeButton("Close", null)
                .create();

        for (int i = 0; i < cats.length(); i++) {
            JSONObject cat = cats.optJSONObject(i);
            if (cat == null) continue;
            final int idx = i;
            final String cid = cat.optString("id");
            final String cname = cat.optString("name", "Category");
            final boolean isShared = !cat.optString("sharedCategoryId").isEmpty();

            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setMinimumHeight(UiStyle.dp(ctx, 50));
            row.setBackgroundColor(palette.surface);
            row.setPadding(UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 6));

            NoticasIcons.IconView icon = new NoticasIcons.IconView(
                    ctx, NoticasIcons.resolveCategoryIcon(cat), 20f, palette.foreground);
            LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 32), UiStyle.dp(ctx, 32));
            ilp.rightMargin = UiStyle.dp(ctx, 8);
            row.addView(icon, ilp);

            TextView name = new TextView(ctx);
            name.setText(cname + (isShared ? " (shared)" : ""));
            name.setTypeface(fonts.regular);
            name.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            name.setTextColor(palette.foreground);
            row.addView(name, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            if (idx > 0) {
                row.addView(chipBtn(ctx, palette, fonts, "↑", v -> {
                    dialog.dismiss();
                    try {
                        actions.dispatch(new JSONObject()
                                .put("type", "category.move").put("id", cid).put("toIndex", idx - 1));
                    } catch (JSONException ignored) {}
                }));
            }
            if (idx < cats.length() - 1) {
                row.addView(chipBtn(ctx, palette, fonts, "↓", v -> {
                    dialog.dismiss();
                    try {
                        actions.dispatch(new JSONObject()
                                .put("type", "category.move").put("id", cid).put("toIndex", idx + 1));
                    } catch (JSONException ignored) {}
                }));
            }

            row.setOnClickListener(v -> {
                dialog.dismiss();
                showCategoryEditMenu(ctx, cat, authenticated, palette, fonts, actions);
            });

            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rlp.bottomMargin = UiStyle.dp(ctx, 6);
            box.addView(row, rlp);
        }

        // Full-width sharp primary 'New category' button
        Button addCat = new Button(ctx);
        addCat.setText("New category");
        addCat.setTypeface(fonts.semiBold);
        addCat.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        addCat.setAllCaps(false);
        addCat.setTextColor(palette.primaryInk);
        addCat.setBackground(UiStyle.sharpBox(palette.primaryFill, palette.primaryFill, UiStyle.dp(ctx, 1)));
        addCat.setStateListAnimator(null);
        addCat.setElevation(0f);
        addCat.setOnClickListener(v -> {
            dialog.dismiss();
            showTextPrompt(ctx, "New category", "Category name", "", palette, fonts, name -> {
                if (!name.trim().isEmpty()) {
                    try {
                        actions.dispatch(new JSONObject().put("type", "category.add").put("name", name));
                    } catch (JSONException ignored) {}
                }
            });
        });
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 46));
        alp.topMargin = UiStyle.dp(ctx, 10);
        box.addView(addCat, alp);

        UiStyle.showStyled(dialog, palette, fonts);
    }

    private static void showCategoryEditMenu(
            Context ctx, JSONObject cat, boolean authenticated,
            ThemePalette palette, UiStyle.Fonts fonts, Actions actions) {
        String cid = cat.optString("id");
        String cname = cat.optString("name", "Category");
        boolean shared = !cat.optString("sharedCategoryId").isEmpty();

        List<String> opts = new ArrayList<>();
        opts.add("Rename category");
        opts.add("Change icon…");
        if (authenticated) opts.add(shared ? "Sharing…" : "Share category…");
        if (!shared) opts.add("Delete category");

        AlertDialog dialog = new AlertDialog.Builder(ctx)
                .setTitle(cname)
                .setItems(opts.toArray(new String[0]), (d, which) -> {
                    String sel = opts.get(which);
                    if (sel.startsWith("Rename")) {
                        showTextPrompt(ctx, "Rename category", "Name", cname, palette, fonts, name -> {
                            try {
                                actions.dispatch(new JSONObject()
                                        .put("type", "category.rename").put("id", cid).put("name", name));
                            } catch (JSONException ignored) {}
                        });
                    } else if (sel.startsWith("Change icon")) {
                        showIconPicker(ctx, cid, NoticasIcons.resolveCategoryIcon(cat), palette, fonts, actions);
                    } else if (sel.startsWith("Share") || sel.startsWith("Sharing")) {
                        actions.openCategorySharing(cat);
                    } else if (sel.startsWith("Delete")) {
                        try {
                            actions.dispatch(new JSONObject().put("type", "category.delete").put("id", cid));
                        } catch (JSONException ignored) {}
                    }
                })
                .create();
        UiStyle.showStyled(dialog, palette, fonts);
    }

    private static void showIconPicker(
            Context ctx, String categoryId, String currentIcon,
            ThemePalette palette, UiStyle.Fonts fonts, Actions actions) {
        ScrollView scroll = new ScrollView(ctx);
        GridLayout grid = new GridLayout(ctx);
        grid.setColumnCount(5);
        int pad = UiStyle.dp(ctx, 14);
        grid.setPadding(pad, pad, pad, pad);
        scroll.addView(grid);

        AlertDialog dialog = new AlertDialog.Builder(ctx)
                .setTitle("Choose icon")
                .setView(scroll)
                .setNegativeButton("Cancel", null)
                .create();

        int cell = UiStyle.dp(ctx, 48);
        for (String iconId : NoticasIcons.CATEGORY_ICONS) {
            boolean selected = iconId.equals(currentIcon);
            NoticasIcons.IconView iv = new NoticasIcons.IconView(
                    ctx, iconId, 22f, selected ? palette.foreground : palette.muted);
            iv.setContentDescription(iconId);
            if (selected) iv.setBackgroundColor(palette.selection);
            iv.setOnClickListener(v -> {
                dialog.dismiss();
                try {
                    actions.dispatch(new JSONObject()
                            .put("type", "category.rename")
                            .put("id", categoryId)
                            .put("icon", iconId));
                } catch (JSONException ignored) {}
            });
            GridLayout.LayoutParams glp = new GridLayout.LayoutParams();
            glp.width = cell;
            glp.height = cell;
            glp.setMargins(UiStyle.dp(ctx, 2), UiStyle.dp(ctx, 2), UiStyle.dp(ctx, 2), UiStyle.dp(ctx, 2));
            grid.addView(iv, glp);
        }

        UiStyle.showStyled(dialog, palette, fonts);
    }

    static void showSearch(Context ctx, ThemePalette palette, UiStyle.Fonts fonts, Actions actions) {
        LinearLayout box = paddedBox(ctx);
        EditText query = sharpInput(ctx, palette, fonts, "Search tasks and notes…", InputType.TYPE_CLASS_TEXT);
        box.addView(query, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 46)));

        LinearLayout resultsList = new LinearLayout(ctx);
        resultsList.setOrientation(LinearLayout.VERTICAL);
        ScrollView scroll = new ScrollView(ctx);
        scroll.addView(resultsList);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 320));
        slp.topMargin = UiStyle.dp(ctx, 10);
        box.addView(scroll, slp);

        AlertDialog dialog = new AlertDialog.Builder(ctx)
                .setTitle("Search")
                .setView(box)
                .setNegativeButton("Close", null)
                .create();

        query.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void onTextChanged(CharSequence s, int a, int b, int c) {}
            @Override
            public void afterTextChanged(Editable s) {
                resultsList.removeAllViews();
                JSONArray hits = actions.searchSync(s.toString());
                if (hits == null) return;
                for (int i = 0; i < hits.length(); i++) {
                    JSONObject h = hits.optJSONObject(i);
                    if (h == null) continue;
                    LinearLayout row = new LinearLayout(ctx);
                    row.setOrientation(LinearLayout.VERTICAL);
                    row.setBackgroundColor(palette.surface);
                    row.setPadding(UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 10));

                    TextView t = new TextView(ctx);
                    t.setText(h.optString("title", "(note)"));
                    t.setTypeface(fonts.regular);
                    t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
                    t.setTextColor(palette.foreground);
                    row.addView(t);

                    TextView loc = new TextView(ctx);
                    loc.setText(h.optString("categoryName") + " / " + h.optString("listName"));
                    loc.setTypeface(fonts.regular);
                    loc.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
                    loc.setTextColor(palette.muted);
                    row.addView(loc);

                    row.setOnClickListener(v -> {
                        dialog.dismiss();
                        actions.jumpToItem(
                                h.optString("categoryId"),
                                h.optString("listId"),
                                h.optString("taskId"),
                                h.optBoolean("isNote"));
                    });
                    LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    rlp.bottomMargin = UiStyle.dp(ctx, 6);
                    resultsList.addView(row, rlp);
                }
            }
        });
        UiStyle.showStyled(dialog, palette, fonts);
    }

    static void showAppearanceDialog(
            Context ctx, String themeMode, String lightTheme, String darkTheme,
            ThemePalette palette, UiStyle.Fonts fonts, Actions actions) {
        String[] items = {
                "Theme mode (" + themeMode + ")",
                "Light theme (" + ThemePalette.byId(lightTheme).label + ")",
                "Dark theme (" + ThemePalette.byId(darkTheme).label + ")",
        };
        AlertDialog dialog = new AlertDialog.Builder(ctx)
                .setTitle("Appearance")
                .setItems(items, (d, which) -> {
                    if (which == 0) {
                        String[] modes = {"auto", "light", "dark"};
                        AlertDialog md = new AlertDialog.Builder(ctx)
                                .setTitle("Theme mode")
                                .setItems(modes, (d2, i) -> {
                                    try {
                                        actions.dispatch(new JSONObject().put("type", "theme").put("mode", modes[i]));
                                    } catch (JSONException ignored) {}
                                })
                                .create();
                        UiStyle.showStyled(md, palette, fonts);
                    } else if (which == 1) {
                        String[] labels = new String[ThemePalette.LIGHT_IDS.length];
                        for (int i = 0; i < ThemePalette.LIGHT_IDS.length; i++) {
                            labels[i] = ThemePalette.byId(ThemePalette.LIGHT_IDS[i]).label;
                        }
                        AlertDialog ld = new AlertDialog.Builder(ctx)
                                .setTitle("Light theme")
                                .setItems(labels, (d2, i) -> {
                                    try {
                                        actions.dispatch(new JSONObject().put("type", "theme").put("light", ThemePalette.LIGHT_IDS[i]));
                                    } catch (JSONException ignored) {}
                                })
                                .create();
                        UiStyle.showStyled(ld, palette, fonts);
                    } else {
                        String[] labels = new String[ThemePalette.DARK_IDS.length];
                        for (int i = 0; i < ThemePalette.DARK_IDS.length; i++) {
                            labels[i] = ThemePalette.byId(ThemePalette.DARK_IDS[i]).label;
                        }
                        AlertDialog dd = new AlertDialog.Builder(ctx)
                                .setTitle("Dark theme")
                                .setItems(labels, (d2, i) -> {
                                    try {
                                        actions.dispatch(new JSONObject().put("type", "theme").put("dark", ThemePalette.DARK_IDS[i]));
                                    } catch (JSONException ignored) {}
                                })
                                .create();
                        UiStyle.showStyled(dd, palette, fonts);
                    }
                })
                .create();
        UiStyle.showStyled(dialog, palette, fonts);
    }

    static void showSettings(
            Context ctx, String email, boolean authenticated,
            String themeMode, String lightTheme, String darkTheme,
            JSONObject board, ThemePalette palette, UiStyle.Fonts fonts, Actions actions) {
        boolean haptics = board == null || board.optBoolean("haptics", true);
        List<String> items = new ArrayList<>();
        items.add("Manage categories");
        items.add("Appearance (" + themeMode + ")");
        items.add("Haptics (" + (haptics ? "on" : "off") + ")");
        items.add("Recently deleted (Trash)");
        items.add("Export backup (.zip / .json)");
        items.add("Export Markdown");
        items.add("Import backup / Google Tasks");
        if (authenticated) {
            items.add("Sync now");
            items.add("Shared offers & invites");
            items.add("Generate recovery code");
            items.add("Sign out (" + email + ")");
        }

        AlertDialog dialog = new AlertDialog.Builder(ctx)
                .setTitle("Settings")
                .setItems(items.toArray(new String[0]), (d, which) -> {
                    String sel = items.get(which);
                    if (sel.startsWith("Manage categories")) {
                        showCategoryManager(ctx, board, authenticated, palette, fonts, actions);
                    } else if (sel.startsWith("Appearance")) {
                        showAppearanceDialog(ctx, themeMode, lightTheme, darkTheme, palette, fonts, actions);
                    } else if (sel.startsWith("Haptics")) {
                        try {
                            actions.dispatch(new JSONObject().put("type", "haptics").put("enabled", !haptics));
                        } catch (JSONException ignored) {}
                    } else if (sel.startsWith("Recently deleted")) {
                        showTrash(ctx, board, palette, fonts, actions);
                    } else if (sel.startsWith("Export backup")) {
                        actions.requestExportBackup("backup");
                    } else if (sel.startsWith("Export Markdown")) {
                        actions.requestExportBackup("markdown");
                    } else if (sel.startsWith("Import backup")) {
                        actions.requestImportBackup();
                    } else if (sel.startsWith("Sync now")) {
                        actions.requestSync();
                    } else if (sel.startsWith("Shared offers")) {
                        actions.openSharingOffers();
                    } else if (sel.startsWith("Generate recovery")) {
                        actions.requestGenerateRecoveryCode();
                    } else if (sel.startsWith("Sign out")) {
                        actions.requestSignOut();
                    }
                })
                .create();
        UiStyle.showStyled(dialog, palette, fonts);
    }

    private static void showTrash(
            Context ctx, JSONObject board, ThemePalette palette, UiStyle.Fonts fonts, Actions actions) {
        JSONArray trash = board != null ? board.optJSONArray("trash") : null;
        if (trash == null || trash.length() == 0) {
            AlertDialog d = new AlertDialog.Builder(ctx)
                    .setTitle("Recently deleted")
                    .setMessage("Trash is empty.")
                    .setPositiveButton("OK", null)
                    .create();
            UiStyle.showStyled(d, palette, fonts);
            return;
        }
        List<String> names = new ArrayList<>();
        List<String> ids = new ArrayList<>();
        for (int i = trash.length() - 1; i >= 0; i--) {
            JSONObject e = trash.optJSONObject(i);
            if (e == null) continue;
            JSONObject ent = e.optJSONObject("entity");
            if (ent == null) continue;
            String id = ent.optString("id");
            String name = ent.optString("title", ent.optString("name", "(item)"));
            names.add("Restore: " + name);
            ids.add(id);
        }
        AlertDialog d = new AlertDialog.Builder(ctx)
                .setTitle("Recently deleted")
                .setItems(names.toArray(new String[0]), (dlg, which) -> {
                    try {
                        actions.dispatch(new JSONObject().put("type", "undo").put("id", ids.get(which)));
                    } catch (JSONException ignored) {}
                })
                .setNegativeButton("Close", null)
                .create();
        UiStyle.showStyled(d, palette, fonts);
    }

    static void showTextPrompt(
            Context ctx, String title, String hint, String initial,
            ThemePalette palette, UiStyle.Fonts fonts, Consumer<String> onOk) {
        EditText et = sharpInput(ctx, palette, fonts, hint,
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        et.setText(initial);
        AlertDialog d = new AlertDialog.Builder(ctx)
                .setTitle(title)
                .setView(paddedWrap(ctx, et))
                .setPositiveButton("Save", (dlg, w) -> onOk.accept(et.getText().toString()))
                .setNegativeButton("Cancel", null)
                .create();
        UiStyle.showStyled(d, palette, fonts);
    }

    private static List<JSONObject> collectAllLists(JSONObject board) {
        List<JSONObject> out = new ArrayList<>();
        if (board == null) return out;
        JSONArray cats = board.optJSONArray("categories");
        if (cats == null) return out;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            if (c == null) continue;
            JSONArray ls = c.optJSONArray("lists");
            if (ls == null) continue;
            for (int j = 0; j < ls.length(); j++) {
                JSONObject l = ls.optJSONObject(j);
                if (l == null) continue;
                try {
                    out.add(new JSONObject()
                            .put("catName", c.optString("name", "Category"))
                            .put("listId", l.optString("id"))
                            .put("listName", l.optString("name", "List")));
                } catch (JSONException ignored) {}
            }
        }
        return out;
    }

    private static EditText sharpInput(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, String hint, int inputType) {
        EditText et = new EditText(ctx);
        et.setHint(hint);
        et.setHintTextColor(p.subtle);
        et.setTextColor(p.foreground);
        et.setTypeface(fonts.regular);
        et.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        et.setInputType(inputType);
        et.setSingleLine(true);
        et.setPadding(UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 10));
        et.setBackground(UiStyle.sharpBox(p.surface, p.fieldLine, UiStyle.dp(ctx, 1)));
        return et;
    }

    private static EditText sharpMultilineInput(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, String hint, int minLines) {
        EditText et = new EditText(ctx);
        et.setHint(hint);
        et.setHintTextColor(p.subtle);
        et.setTextColor(p.foreground);
        et.setTypeface(fonts.regular);
        et.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        et.setMinLines(minLines);
        et.setGravity(Gravity.TOP | Gravity.START);
        et.setPadding(UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 10));
        et.setBackground(UiStyle.sharpBox(p.surface, p.fieldLine, UiStyle.dp(ctx, 1)));
        return et;
    }

    private static Button sharpActionButton(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text) {
        Button b = new Button(ctx);
        b.setText(text);
        b.setTypeface(fonts.medium);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        b.setAllCaps(false);
        b.setTextColor(p.foreground);
        b.setBackground(UiStyle.sharpBox(0x00000000, p.fieldLine, UiStyle.dp(ctx, 1)));
        b.setStateListAnimator(null);
        b.setElevation(0f);
        return b;
    }

    private static Button chipBtn(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text, View.OnClickListener click) {
        Button b = new Button(ctx);
        b.setText(text);
        b.setTypeface(fonts.medium);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        b.setAllCaps(false);
        b.setTextColor(p.foreground);
        b.setMinimumWidth(0);
        b.setMinWidth(0);
        b.setPadding(UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 4));
        b.setBackground(UiStyle.sharpBox(p.surface, p.fieldLine, UiStyle.dp(ctx, 1)));
        b.setStateListAnimator(null);
        b.setElevation(0f);
        b.setOnClickListener(click);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 34));
        lp.rightMargin = UiStyle.dp(ctx, 6);
        b.setLayoutParams(lp);
        return b;
    }

    private static LinearLayout paddedBox(Context ctx) {
        LinearLayout ll = new LinearLayout(ctx);
        ll.setOrientation(LinearLayout.VERTICAL);
        ll.setPadding(UiStyle.dp(ctx, 18), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 18), UiStyle.dp(ctx, 12));
        return ll;
    }

    private static LinearLayout paddedWrap(Context ctx, View child) {
        LinearLayout ll = paddedBox(ctx);
        ll.addView(child);
        return ll;
    }
}
