package com.grupico.noticas;

import android.app.AlertDialog;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Typeface;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/**
 * Lean native platform AlertDialogs for task/note/subtask editing, reminders, search,
 * categories, sharing, appearance (all 25 palettes), backups, trash, and recovery codes.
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
        void deleteListInSharedCategory(String sharedCategoryId, String sharedId);
        void jumpToItem(String categoryId, String listId, String taskId, boolean isNote);
    }

    private TaskDialogs() {}

    static void showQuickAdd(Context ctx, String listId, boolean isNotes, Actions actions) {
        LinearLayout box = paddedBox(ctx);
        EditText title = new EditText(ctx);
        title.setHint(isNotes ? "Note title (optional)" : "Task title");
        box.addView(title);
        EditText details = new EditText(ctx);
        details.setHint(isNotes ? "Write your note..." : "Details (optional)");
        details.setMinLines(isNotes ? 4 : 2);
        box.addView(details);

        new AlertDialog.Builder(ctx)
                .setTitle(isNotes ? "New note" : "New task")
                .setView(box)
                .setPositiveButton("Add", (d, w) -> {
                    try {
                        actions.dispatch(new JSONObject()
                                .put("type", "task.add")
                                .put("listId", listId)
                                .put("title", title.getText().toString())
                                .put("details", details.getText().toString()));
                    } catch (JSONException ignored) {}
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    static void showItemEditor(
            Context ctx, JSONObject listObj, JSONObject item, boolean isNotes, Actions actions) {
        String taskId = item.optString("id");
        String listId = listObj.optString("id");
        String listSharedId = listObj.optString("sharedId", "");
        int dp = Math.round(ctx.getResources().getDisplayMetrics().density);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout box = paddedBox(ctx);
        scroll.addView(box);

        EditText title = new EditText(ctx);
        title.setHint(isNotes ? "Title" : "Task title");
        title.setText(item.optString("title", ""));
        box.addView(title);

        EditText details = new EditText(ctx);
        details.setHint(isNotes ? "Note" : "Details");
        details.setMinLines(isNotes ? 6 : 3);
        details.setText(item.optString("details", ""));
        box.addView(details);

        // Reminder controls for tasks
        EditText remDate = new EditText(ctx);
        EditText remTime = new EditText(ctx);
        EditText remRepeat = new EditText(ctx);
        if (!isNotes) {
            JSONObject rem = item.optJSONObject("reminder");
            remDate.setHint("Reminder date (YYYY-MM-DD)");
            remTime.setHint("Time (HH:MM, optional)");
            remRepeat.setHint("Repeat unit (day|week|month|year, optional)");
            if (rem != null) {
                remDate.setText(rem.optString("date", ""));
                remTime.setText(rem.optString("time", ""));
                JSONObject rep = rem.optJSONObject("repeat");
                if (rep != null) remRepeat.setText(rep.optString("unit", ""));
            }
            box.addView(remDate);
            box.addView(remTime);
            box.addView(remRepeat);

            // Add subtask quick button (for top-level tasks)
            if (item.optString("parentId").isEmpty()) {
                Button addSub = new Button(ctx);
                addSub.setText("+ Add subtask");
                addSub.setAllCaps(false);
                addSub.setOnClickListener(v -> {
                    EditText subTitle = new EditText(ctx);
                    subTitle.setHint("Subtask title");
                    new AlertDialog.Builder(ctx)
                            .setTitle("New subtask")
                            .setView(paddedWrap(ctx, subTitle))
                            .setPositiveButton("Add", (d2, w2) -> {
                                try {
                                    actions.dispatch(new JSONObject()
                                            .put("type", "task.subtask.add")
                                            .put("listId", listId)
                                            .put("parentId", taskId)
                                            .put("title", subTitle.getText().toString()));
                                } catch (JSONException ignored) {}
                            })
                            .setNegativeButton("Cancel", null)
                            .show();
                });
                box.addView(addSub);
            }
        }

        // Images strip (loaded asynchronously off the main thread)
        JSONArray imgs = item.optJSONArray("images");
        if (imgs != null && imgs.length() > 0) {
            HorizontalScrollView hscroll = new HorizontalScrollView(ctx);
            LinearLayout strip = new LinearLayout(ctx);
            strip.setOrientation(LinearLayout.HORIZONTAL);
            for (int i = 0; i < imgs.length(); i++) {
                JSONObject ref = imgs.optJSONObject(i);
                if (ref == null) continue;
                ImageView iv = new ImageView(ctx);
                iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(96 * dp, 96 * dp);
                lp.rightMargin = 8 * dp;
                strip.addView(iv, lp);
                actions.loadImageAsync(listSharedId, ref, bytes -> {
                    if (bytes != null && bytes.length > 0) {
                        Bitmap bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                        if (bmp != null) iv.setImageBitmap(bmp);
                    }
                });
            }
            hscroll.addView(strip);
            box.addView(hscroll);
        }

        LinearLayout imgButtons = new LinearLayout(ctx);
        imgButtons.setOrientation(LinearLayout.HORIZONTAL);
        Button pickImg = new Button(ctx);
        pickImg.setText("Attach image");
        pickImg.setAllCaps(false);
        pickImg.setOnClickListener(v -> actions.requestPickImage(taskId));
        imgButtons.addView(pickImg);
        Button takePhoto = new Button(ctx);
        takePhoto.setText("Camera");
        takePhoto.setAllCaps(false);
        takePhoto.setOnClickListener(v -> actions.requestTakePhoto(taskId));
        imgButtons.addView(takePhoto);
        box.addView(imgButtons);

        new AlertDialog.Builder(ctx)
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
                            String ds = remDate.getText().toString().trim();
                            String ts = remTime.getText().toString().trim();
                            String ru = remRepeat.getText().toString().trim().toLowerCase();
                            if (ds.isEmpty()) {
                                if (item.optJSONObject("reminder") != null) {
                                    actions.dispatch(new JSONObject()
                                            .put("type", "task.reminder")
                                            .put("id", taskId)
                                            .put("reminder", JSONObject.NULL));
                                }
                            } else {
                                JSONObject rem = new JSONObject().put("date", ds);
                                if (!ts.isEmpty()) rem.put("time", ts);
                                if (ru.equals("day") || ru.equals("week") || ru.equals("month") || ru.equals("year")) {
                                    rem.put("repeat", new JSONObject().put("every", 1).put("unit", ru));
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
                .show();
    }

    static void showListMenu(
            Context ctx, String listId, String listName, boolean isNotes,
            boolean isShared, boolean authenticated, String inSharedCategoryId, String sharedId, Actions actions) {
        List<String> labels = new ArrayList<>();
        if (authenticated) labels.add(isShared ? "Sharing & people…" : "Share list…");
        labels.add("Rename list");
        labels.add(isNotes ? "Switch to tasks list" : "Switch to notes list");
        labels.add("Sort: manual / name / reminder");
        if (!isNotes) labels.add("Clear completed tasks");
        if (!isShared) {
            labels.add("Delete list");
        } else if (!inSharedCategoryId.isEmpty() && !sharedId.isEmpty()) {
            labels.add("Delete list in category");
        }

        new AlertDialog.Builder(ctx)
                .setTitle(listName)
                .setItems(labels.toArray(new String[0]), (d, which) -> {
                    String choice = labels.get(which);
                    if (choice.startsWith("Share") || choice.startsWith("Sharing")) {
                        actions.openListSharing(listId);
                    } else if (choice.startsWith("Rename")) {
                        EditText et = new EditText(ctx);
                        et.setText(listName);
                        new AlertDialog.Builder(ctx)
                                .setTitle("Rename list")
                                .setView(paddedWrap(ctx, et))
                                .setPositiveButton("Save", (d2, w2) -> {
                                    try {
                                        actions.dispatch(new JSONObject()
                                                .put("type", "list.rename")
                                                .put("id", listId)
                                                .put("name", et.getText().toString()));
                                    } catch (JSONException ignored) {}
                                })
                                .setNegativeButton("Cancel", null)
                                .show();
                    } else if (choice.startsWith("Switch")) {
                        try {
                            actions.dispatch(new JSONObject()
                                    .put("type", "list.kind")
                                    .put("id", listId)
                                    .put("kind", isNotes ? "tasks" : "notes"));
                        } catch (JSONException ignored) {}
                    } else if (choice.startsWith("Sort")) {
                        String[] orders = isNotes ? new String[]{"manual", "name"} : new String[]{"manual", "name", "reminder"};
                        new AlertDialog.Builder(ctx)
                                .setTitle("Sort order")
                                .setItems(orders, (d2, idx) -> {
                                    try {
                                        actions.dispatch(new JSONObject()
                                                .put("type", "list.sort")
                                                .put("id", listId)
                                                .put("sortOrder", orders[idx]));
                                    } catch (JSONException ignored) {}
                                })
                                .show();
                    } else if (choice.startsWith("Clear")) {
                        try {
                            actions.dispatch(new JSONObject().put("type", "list.delete-completed").put("id", listId));
                        } catch (JSONException ignored) {}
                    } else if (choice.startsWith("Delete list in category")) {
                        actions.deleteListInSharedCategory(inSharedCategoryId, sharedId);
                    } else if (choice.startsWith("Delete")) {
                        try {
                            actions.dispatch(new JSONObject().put("type", "list.delete").put("id", listId));
                        } catch (JSONException ignored) {}
                    }
                })
                .show();
    }

    static void showSearch(Context ctx, Actions actions) {
        LinearLayout box = paddedBox(ctx);
        EditText query = new EditText(ctx);
        query.setHint("Search tasks and notes...");
        query.setSingleLine(true);
        box.addView(query);

        LinearLayout resultsList = new LinearLayout(ctx);
        resultsList.setOrientation(LinearLayout.VERTICAL);
        ScrollView scroll = new ScrollView(ctx);
        scroll.addView(resultsList);
        box.addView(scroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 320 * Math.round(ctx.getResources().getDisplayMetrics().density)));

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
                int dp = Math.round(ctx.getResources().getDisplayMetrics().density);
                for (int i = 0; i < hits.length(); i++) {
                    JSONObject h = hits.optJSONObject(i);
                    if (h == null) continue;
                    TextView tv = new TextView(ctx);
                    tv.setText(h.optString("title", "(note)") + "\n" + h.optString("categoryName") + " / " + h.optString("listName"));
                    tv.setPadding(8 * dp, 10 * dp, 8 * dp, 10 * dp);
                    tv.setOnClickListener(v -> {
                        dialog.dismiss();
                        actions.jumpToItem(
                                h.optString("categoryId"),
                                h.optString("listId"),
                                h.optString("taskId"),
                                h.optBoolean("isNote"));
                    });
                    resultsList.addView(tv);
                }
            }
        });
        dialog.show();
    }

    static void showSettings(
            Context ctx, String email, boolean authenticated,
            String themeMode, String lightTheme, String darkTheme, JSONObject board, Actions actions) {
        boolean haptics = board == null || board.optBoolean("haptics", true);
        List<String> items = new ArrayList<>();
        items.add("Theme mode (" + themeMode + ")");
        items.add("Light theme (" + ThemePalette.byId(lightTheme).label + ")");
        items.add("Dark theme (" + ThemePalette.byId(darkTheme).label + ")");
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

        new AlertDialog.Builder(ctx)
                .setTitle("Noticas")
                .setItems(items.toArray(new String[0]), (d, which) -> {
                    String sel = items.get(which);
                    if (sel.startsWith("Theme mode")) {
                        String[] modes = {"auto", "light", "dark"};
                        new AlertDialog.Builder(ctx)
                                .setTitle("Theme mode")
                                .setItems(modes, (d2, i) -> {
                                    try {
                                        actions.dispatch(new JSONObject().put("type", "theme").put("mode", modes[i]));
                                    } catch (JSONException ignored) {}
                                })
                                .show();
                    } else if (sel.startsWith("Light theme")) {
                        String[] labels = new String[ThemePalette.LIGHT_IDS.length];
                        for (int i = 0; i < ThemePalette.LIGHT_IDS.length; i++) {
                            labels[i] = ThemePalette.byId(ThemePalette.LIGHT_IDS[i]).label;
                        }
                        new AlertDialog.Builder(ctx)
                                .setTitle("Light theme")
                                .setItems(labels, (d2, i) -> {
                                    try {
                                        actions.dispatch(new JSONObject().put("type", "theme").put("light", ThemePalette.LIGHT_IDS[i]));
                                    } catch (JSONException ignored) {}
                                })
                                .show();
                    } else if (sel.startsWith("Dark theme")) {
                        String[] labels = new String[ThemePalette.DARK_IDS.length];
                        for (int i = 0; i < ThemePalette.DARK_IDS.length; i++) {
                            labels[i] = ThemePalette.byId(ThemePalette.DARK_IDS[i]).label;
                        }
                        new AlertDialog.Builder(ctx)
                                .setTitle("Dark theme")
                                .setItems(labels, (d2, i) -> {
                                    try {
                                        actions.dispatch(new JSONObject().put("type", "theme").put("dark", ThemePalette.DARK_IDS[i]));
                                    } catch (JSONException ignored) {}
                                })
                                .show();
                    } else if (sel.startsWith("Haptics")) {
                        try {
                            actions.dispatch(new JSONObject().put("type", "haptics").put("enabled", !haptics));
                        } catch (JSONException ignored) {}
                    } else if (sel.startsWith("Recently deleted")) {
                        showTrash(ctx, board, actions);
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
                .show();
    }

    private static void showTrash(Context ctx, JSONObject board, Actions actions) {
        JSONArray trash = board != null ? board.optJSONArray("trash") : null;
        if (trash == null || trash.length() == 0) {
            new AlertDialog.Builder(ctx)
                    .setTitle("Recently deleted")
                    .setMessage("Trash is empty.")
                    .setPositiveButton("OK", null)
                    .show();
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
        new AlertDialog.Builder(ctx)
                .setTitle("Recently deleted")
                .setItems(names.toArray(new String[0]), (d, which) -> {
                    try {
                        actions.dispatch(new JSONObject().put("type", "undo").put("id", ids.get(which)));
                    } catch (JSONException ignored) {}
                })
                .setNegativeButton("Close", null)
                .show();
    }

    static void showTextPrompt(Context ctx, String title, String hint, String initial, java.util.function.Consumer<String> onOk) {
        EditText et = new EditText(ctx);
        et.setHint(hint);
        et.setText(initial);
        et.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        new AlertDialog.Builder(ctx)
                .setTitle(title)
                .setView(paddedWrap(ctx, et))
                .setPositiveButton("Save", (d, w) -> onOk.accept(et.getText().toString()))
                .setNegativeButton("Cancel", null)
                .show();
    }

    private static LinearLayout paddedBox(Context ctx) {
        int dp = Math.round(ctx.getResources().getDisplayMetrics().density);
        LinearLayout ll = new LinearLayout(ctx);
        ll.setOrientation(LinearLayout.VERTICAL);
        ll.setPadding(20 * dp, 12 * dp, 20 * dp, 12 * dp);
        return ll;
    }

    private static LinearLayout paddedWrap(Context ctx, android.view.View child) {
        LinearLayout ll = paddedBox(ctx);
        ll.addView(child);
        return ll;
    }
}
