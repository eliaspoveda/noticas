package com.grupico.noticas;

import android.app.Dialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.drawable.ColorDrawable;
import android.text.Editable;
import android.text.InputFilter;
import android.text.InputType;
import android.text.Spannable;
import android.text.SpannableString;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.text.style.BackgroundColorSpan;
import android.text.style.ForegroundColorSpan;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.GridLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.recyclerview.widget.ItemTouchHelper;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.function.Consumer;

/**
 * Full 1:1 Noticas Settings panel (`#account-panel` + sub-pages), Category Manager + 50-icon
 * Category Editor, Full-screen Search (`#task-search-screen`), and Full-screen New List page
 * (`.new-list-page`), matching `packages/board/src/` Omarchy styling.
 */
import static com.grupico.noticas.SettingsAndScreens.*;
import static com.grupico.noticas.AccountSettingsScreens.*;
import static com.grupico.noticas.CategoryAndListManagerScreens.*;

final class TrashAndDataScreens {
    private TrashAndDataScreens() {}

    static View buildTrashPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Recently deleted", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = settingsBody(ctx);
        scroll.addView(body);

        TextView note = new TextView(ctx);
        note.setText("Deleted items are kept for 30 days, up to your last 200. Older ones are gone for good.");
        note.setTypeface(fonts.regular);
        note.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        note.setTextColor(p.muted);
        body.addView(note);

        JSONObject board = host.currentBoard();
        java.util.Set<String> owned = ownedSharedLists(host);
        JSONArray trash = shownTrash(board, owned);
        java.util.function.Consumer<String> redraw = msg -> afterBoardChange(host, () -> {
            if (!dlg.isShowing()) return;
            renderSettingsTop(ctx, host, container, stack, dlg, 0);
            if (msg != null) AccountSettingsScreens.showDialogToast(ctx, host, container, msg);
        });
        if (trash.length() == 0) {
            TextView empty = new TextView(ctx);
            empty.setText("Nothing deleted recently.");
            empty.setTypeface(fonts.regular);
            empty.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            empty.setTextColor(p.muted);
            // .trash-empty: a hairline above, 21px under the note, and 8px from the line to the words.
            View line = new View(ctx);
            line.setBackgroundColor(p.selection);
            LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 1));
            llp.topMargin = UiStyle.dp(ctx, 21);
            body.addView(line, llp);
            LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            elp.topMargin = UiStyle.dp(ctx, 8);
            body.addView(empty, elp);
        } else {
            int purgeable = 0;
            for (int i = 0; i < trash.length(); i++) {
                JSONObject e = trash.optJSONObject(i);
                if (e != null && canPurge(e, owned)) purgeable++;
            }
            if (purgeable > 0) {
                final int count = purgeable;
                final String emptyMsg = trash.length() > count ? "Your items are deleted forever." : "Recently deleted is empty.";
                LinearLayout header = new LinearLayout(ctx);
                header.setGravity(Gravity.END);
                Button emptyAll = new Button(ctx);
                emptyAll.setText("Empty Recently deleted");
                smallSecondary(emptyAll, ctx, p, fonts, p.danger);
                emptyAll.setOnClickListener(v -> UiStyle.showDiscardDialog(
                        ctx, p, fonts,
                        count == 1 ? "Delete 1 item forever?" : "Delete " + count + " items forever?",
                        "They can’t be restored afterwards, on any of your devices.",
                        "Cancel", "Delete forever", () -> {
                            try {
                                redraw.accept(emptyMsg);
                                host.dispatch(new JSONObject().put("type", "trash.purge").put("owned", new JSONArray(owned)));
                                Sounds.play("delete");
                            } catch (JSONException ignored) {}
                        }));
                header.addView(emptyAll);
                LinearLayout.LayoutParams hlp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                hlp.topMargin = UiStyle.dp(ctx, 12);
                hlp.bottomMargin = UiStyle.dp(ctx, 8);
                body.addView(header, hlp);
            }

            boolean first = true;
            for (int i = trash.length() - 1; i >= 0; i--) {
                JSONObject entry = trash.optJSONObject(i);
                if (entry == null) continue;
                JSONObject entity = entry.optJSONObject("entity");
                if (entity == null) continue;
                String id = entity.optString("id");
                String[] d = trashEntryDetails(board, entry);
                String kind = d[0], name = d[1], where = d[2], blocked = d[3], glyph = d[4];

                if (!first) {
                    View line = new View(ctx);
                    line.setBackgroundColor(p.selection);
                    body.addView(line, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 1)));
                }
                first = false;

                LinearLayout row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setMinimumHeight(UiStyle.dp(ctx, 56));
                row.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8));

                NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, glyph, 20f, p.muted);
                LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
                ilp.rightMargin = UiStyle.dp(ctx, 12);
                row.addView(ic, ilp);

                LinearLayout col = new LinearLayout(ctx);
                col.setOrientation(LinearLayout.VERTICAL);
                TextView tv = new TextView(ctx);
                tv.setText(name);
                tv.setTypeface(fonts.medium);
                tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                tv.setTextColor(p.foreground);
                tv.setSingleLine(true);
                tv.setEllipsize(TextUtils.TruncateAt.END);
                col.addView(tv);
                TextView kv = new TextView(ctx);
                kv.setText(where.isEmpty() ? kind : kind + " · " + where);
                kv.setTypeface(fonts.regular);
                kv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                kv.setTextColor(p.muted);
                LinearLayout.LayoutParams klp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                klp.topMargin = UiStyle.dp(ctx, 2);
                col.addView(kv, klp);
                if (!blocked.isEmpty()) {
                    TextView bv = new TextView(ctx);
                    bv.setText(blocked);
                    bv.setTypeface(fonts.regular, android.graphics.Typeface.ITALIC);
                    bv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                    bv.setTextColor(p.subtle);
                    LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    blp.topMargin = UiStyle.dp(ctx, 2);
                    col.addView(bv, blp);
                }
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                clp.rightMargin = UiStyle.dp(ctx, 12);
                row.addView(col, clp);

                Button restore = new Button(ctx);
                restore.setText("Restore");
                smallSecondary(restore, ctx, p, fonts, p.muted);
                restore.setContentDescription("Restore “" + name + "”");
                if (!blocked.isEmpty()) {
                    restore.setEnabled(false);
                    restore.setAlpha(0.4f);
                }
                restore.setOnClickListener(v -> {
                    restore.setEnabled(false);
                    try {
                        Sounds.play("undo");
                        redraw.accept("“" + name + "” restored.");
                        host.dispatch(new JSONObject().put("type", "undo").put("id", id));
                    } catch (JSONException ignored) {}
                });
                row.addView(restore);

                if (canPurge(entry, owned)) {
                    NoticasIcons.IconView del = new NoticasIcons.IconView(ctx, "trash", 20f, p.muted);
                    del.setContentDescription("Delete “" + name + "” forever");
                    del.setBackground(pressedBackground(ctx, p));
                    del.setOnClickListener(v -> UiStyle.showDiscardDialog(
                            ctx, p, fonts,
                            "Delete “" + name + "” forever?",
                            "It can’t be restored afterwards, on any of your devices.",
                            "Cancel", "Delete forever", () -> {
                                try {
                                    redraw.accept("“" + name + "” deleted forever.");
                                    host.dispatch(new JSONObject().put("type", "trash.purge").put("id", id)
                                            .put("owned", new JSONArray(owned)));
                                    Sounds.play("delete");
                                } catch (JSONException ignored) {}
                            }));
                    LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48));
                    dlp.leftMargin = UiStyle.dp(ctx, 4);
                    row.addView(del, dlp);
                }
                body.addView(row);
            }
        }

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    // A compact .secondary-button (32dp, 4/12 padding, 12sp), as the trash header and rows use.
    private static void smallSecondary(Button b, Context ctx, ThemePalette p, UiStyle.Fonts fonts, int textColor) {
        UiStyle.styleSecondaryButton(b, ctx, p, fonts);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        b.setTextColor(textColor);
        b.setMinimumHeight(UiStyle.dp(ctx, 32));
        b.setMinHeight(UiStyle.dp(ctx, 32));
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 4));
    }

    /** The shared lists this account owns (app.js ownedSharedLists): only their deletions can be deleted for good here. */
    static java.util.Set<String> ownedSharedLists(Host host) {
        String me = host instanceof SharingDialogs.Host ? ((SharingDialogs.Host) host).accountId() : "";
        return ownedSharedLists(host.currentBoard(), me);
    }

    static java.util.Set<String> ownedSharedLists(JSONObject board, String me) {
        java.util.Set<String> owned = new java.util.HashSet<>();
        JSONArray cats = board != null ? board.optJSONArray("categories") : null;
        if (me == null || me.isEmpty() || cats == null) return owned;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            JSONArray lists = c != null ? c.optJSONArray("lists") : null;
            for (int j = 0; lists != null && j < lists.length(); j++) {
                JSONObject l = lists.optJSONObject(j);
                JSONObject shared = l != null ? l.optJSONObject("shared") : null;
                String sid = l != null ? l.optString("sharedId", "") : "";
                if (shared != null && !sid.isEmpty() && me.equals(shared.optString("owner"))) owned.add(sid);
            }
        }
        return owned;
    }

    /**
     * What Recently deleted shows (trash.js shownTrash): not what was deleted in a list someone else owns, except a
     * replaced text, which may be this person's and whose notice leads here.
     */
    static JSONArray shownTrash(JSONObject board, java.util.Set<String> owned) {
        JSONArray shown = new JSONArray();
        JSONArray trash = board != null ? board.optJSONArray("trash") : null;
        for (int i = 0; trash != null && i < trash.length(); i++) {
            JSONObject entry = trash.optJSONObject(i);
            if (entry != null && (canPurge(entry, owned) || entry.optJSONObject("replaced") != null)) shown.put(entry);
        }
        return shown;
    }

    /** Whether this account can delete a trash entry for good: its own, or one from a shared list it owns. */
    static boolean canPurge(JSONObject entry, java.util.Set<String> owned) {
        String shared = entry.optString("shared", "");
        return shared.isEmpty() || owned.contains(shared);
    }

    // What a trash entry shows (trash.js trashEntryDetails): kind, name, where it was, why it can't come back, icon.
    static String[] trashEntryDetails(JSONObject board, JSONObject entry) {
        if (entry == null) return new String[]{"Task", "", "", "", "check"};
        JSONObject entity = entry.optJSONObject("entity");
        if (entity == null) entity = new JSONObject();
        String kind = entry.optString("kind", "task");
        JSONArray cats = board != null ? board.optJSONArray("categories") : null;
        JSONArray trash = board != null ? board.optJSONArray("trash") : null;
        java.util.List<JSONObject> allCats = new java.util.ArrayList<>();
        java.util.List<JSONObject> allLists = new java.util.ArrayList<>();
        if (cats != null) for (int i = 0; i < cats.length(); i++) if (cats.optJSONObject(i) != null) allCats.add(cats.optJSONObject(i));
        if (trash != null) for (int i = 0; i < trash.length(); i++) {
            JSONObject t = trash.optJSONObject(i);
            if (t != null && "category".equals(t.optString("kind")) && t.optJSONObject("entity") != null) allCats.add(t.optJSONObject("entity"));
        }
        for (JSONObject c : allCats) {
            JSONArray ls = c.optJSONArray("lists");
            if (ls != null) for (int i = 0; i < ls.length(); i++) if (ls.optJSONObject(i) != null) allLists.add(ls.optJSONObject(i));
        }
        if (trash != null) for (int i = 0; i < trash.length(); i++) {
            JSONObject t = trash.optJSONObject(i);
            if (t != null && "list".equals(t.optString("kind")) && t.optJSONObject("entity") != null) allLists.add(t.optJSONObject("entity"));
        }
        String catId = entry.optString("categoryId", "");
        String listId = entry.optString("listId", "");
        String categoryName = "";
        for (JSONObject c : allCats) if (catId.equals(c.optString("id"))) { categoryName = c.optString("name"); break; }

        // Blocked: what holds it is deleted too, or gone for good.
        String blocked = "";
        if (!"category".equals(kind)) {
            JSONObject category = null;
            if (cats != null) for (int i = 0; i < cats.length(); i++) {
                JSONObject c = cats.optJSONObject(i);
                if (c != null && catId.equals(c.optString("id"))) { category = c; break; }
            }
            boolean listThere = false;
            if (category != null && "task".equals(kind)) {
                JSONArray ls = category.optJSONArray("lists");
                if (ls != null) for (int i = 0; i < ls.length(); i++) {
                    JSONObject l = ls.optJSONObject(i);
                    if (l != null && listId.equals(l.optString("id"))) { listThere = true; break; }
                }
            }
            if (category == null || ("task".equals(kind) && !listThere)) {
                JSONObject holder = null;
                if (trash != null) for (int i = 0; i < trash.length(); i++) {
                    JSONObject o = trash.optJSONObject(i);
                    if (o == null || o == entry) continue;
                    JSONObject oe = o.optJSONObject("entity");
                    if (oe == null) continue;
                    String ok = o.optString("kind");
                    if (("category".equals(ok) && catId.equals(oe.optString("id")))
                            || ("list".equals(ok) && listId.equals(oe.optString("id")))) { holder = oe; break; }
                }
                blocked = holder != null ? "Restore “" + holder.optString("name") + "” first"
                        : "Its list is no longer kept, so it can’t come back.";
            }
        }

        if ("category".equals(kind)) {
            JSONArray ls = entity.optJSONArray("lists");
            int n = ls != null ? ls.length() : 0;
            return new String[]{"Category", entity.optString("name"), n + " " + (n == 1 ? "list" : "lists"), blocked,
                    NoticasIcons.resolveCategoryIcon(entity)};
        }
        if ("list".equals(kind)) {
            JSONArray ts = entity.optJSONArray("tasks");
            int n = ts != null ? ts.length() : 0, notes = 0;
            for (int i = 0; i < n; i++) if (TaskOrder.isNote(ts.optJSONObject(i))) notes++;
            String count = TaskOrder.countWords(n - notes, notes);
            String where = categoryName.isEmpty() ? count : categoryName + " · " + count;
            return new String[]{"List", entity.optString("name"), where, blocked, "notes"};
        }
        JSONObject list = null;
        for (JSONObject l : allLists) if (listId.equals(l.optString("id"))) { list = l; break; }
        boolean note = TaskOrder.isNote(entity)
                || (entity.optString("title", "").isEmpty() && !entity.optString("details", "").isEmpty());
        JSONArray children = entry.optJSONArray("children");
        JSONObject replaced = entry.optJSONObject("replaced");
        String name = trashItemName(entity);
        if (replaced != null) {
            String text = entity.optString(replaced.optString("field"), "").trim();
            int nl = text.indexOf('\n');
            if (nl >= 0) text = text.substring(0, nl);
            if (text.length() > 120) text = text.substring(0, 120);
            if (!text.isEmpty()) name = text;
        }
        StringBuilder where = new StringBuilder();
        String path = categoryName;
        if (list != null) path = path.isEmpty() ? list.optString("name") : path + " › " + list.optString("name");
        where.append(path);
        if (!entry.optString("shared", "").isEmpty()) where.append(where.length() > 0 ? " · " : "").append("Shared list");
        if (children != null && children.length() > 0) {
            int n = children.length();
            where.append(where.length() > 0 ? " · " : "").append(n).append(n == 1 ? " subtask" : " subtasks");
        }
        String k = replaced != null ? "Replaced text" : note ? "Note" : "Task";
        return new String[]{k, name, where.toString(), blocked, note ? "file" : "check"};
    }

    // core model itemName: the title, or the details' first line, or Image for a note of only images.
    static String trashItemName(JSONObject item) {
        String title = item.optString("title", "");
        if (!title.isEmpty()) return title;
        String details = item.optString("details", "").trim();
        int nl = details.indexOf('\n');
        String line = (nl >= 0 ? details.substring(0, nl) : details).trim();
        if (!line.isEmpty()) return line;
        JSONArray images = item.optJSONArray("images");
        return images != null && images.length() > 0 ? "Image" : "";
    }

    // ---- Data & backups (settings.js backupsHTML): Storage, Backup, then Other apps ----

    static View buildDataPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Storage & backups", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = settingsBody(ctx);
        scroll.addView(body);

        // Storage: how full the fuller of the workspace and image storage is (settings.js storageSummary).
        body.addView(pageHeading(ctx, p, fonts, "Storage"));
        double workspaceShare = measureBoardStorage(host.currentBoard()).total / (double) (1024 * 1024);
        boolean imagesOnAccount = BuildConfig.AUTHENTICATED && host.isSignedIn();
        TextView share = settingsValue(ctx, p, fonts, "");
        java.util.function.LongConsumer showShare = usedBytes -> {
            double images = imagesOnAccount && usedBytes >= 0 ? usedBytes / (double) IMAGE_QUOTA_BYTES : 0;
            share.setText(spaceUsage(Math.max(workspaceShare, images)));
            share.setTextColor(workspaceShare >= 0.9 || images >= 0.9 ? p.danger : p.muted);
        };
        showShare.accept(imagesOnAccount ? host.lastImageUsage() : -1);
        if (imagesOnAccount) host.refreshImageUsage(usedBytes -> {
            if (share.isAttachedToWindow()) showShare.accept(usedBytes);
        });
        body.addView(settingsRow(ctx, p, fonts, "Space used", share, true,
                () -> pushPage(ctx, host, container, stack, dlg, "data.storage")));

        // Backup: export one (its value says when this device last did), restore one, and recovery copies.
        settingsBreak(ctx, p, body);
        body.addView(pageHeading(ctx, p, fonts, "Backup"));
        long lastExport = host.lastExportMillis();
        body.addView(settingsRow(ctx, p, fonts, "download", "Export backup",
                settingsValue(ctx, p, fonts, lastExport > 0 ? "Last: " + exportedWhen(lastExport) : "Not yet"), false, () -> {
                    dlg.dismiss();
                    host.requestExportBackup("backup");
                }));
        // The file is chosen first, and what it holds is shown in the question before it replaces anything.
        body.addView(settingsRow(ctx, p, fonts, "upload", "Restore from backup", null, true, () -> {
            dlg.dismiss();
            host.requestImportBackup();
        }));
        // Recovery copies shows only while this device has some (settings.js hasRecoveryCopies).
        if (host.recoveryCopies().length() > 0) {
            body.addView(settingsRow(ctx, p, fonts, "clock", "Recovery copies", null, true,
                    () -> pushPage(ctx, host, container, stack, dlg, "data.recovery")));
        }

        // Other apps: Markdown out, Google Tasks in.
        settingsBreak(ctx, p, body);
        body.addView(pageHeading(ctx, p, fonts, "Other apps"));
        body.addView(settingsRow(ctx, p, fonts, "download", "Export as Markdown", null, false, () -> {
            dlg.dismiss();
            host.requestExportBackup("markdown");
        }));
        body.addView(settingsRow(ctx, p, fonts, "upload", "Import from Google Tasks", null, true, () ->
                showGoogleTasksImportDialog(ctx, p, fonts, dlg, host::requestImportGoogleTasks)));
        body.addView(settingsRow(ctx, p, fonts, "upload", "Import from Google Keep", null, true, () ->
                showGoogleKeepImportDialog(ctx, p, fonts, dlg, host::requestImportGoogleKeep)));
        body.addView(dataText(ctx, p, fonts,
                "Markdown is for Obsidian, Notion, Bear and other apps. Noticas can’t restore from it.", 12, 6));

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    static Dialog showGoogleTasksImportDialog(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, Dialog parentDlg, Runnable onChooseFile) {
        return showGoogleImportDialog(ctx, p, fonts, parentDlg,
                "Import from Google Tasks",
                "1. Export your tasks from ",
                " as a .zip file.\n\n2. Choose the .zip file (or the Tasks.json inside it). Its lists are added beside yours.",
                "https://takeout.google.com/settings/takeout/custom/tasks",
                onChooseFile);
    }

    static Dialog showGoogleKeepImportDialog(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, Dialog parentDlg, Runnable onChooseFile) {
        return showGoogleImportDialog(ctx, p, fonts, parentDlg,
                "Import from Google Keep",
                "1. Export your notes from ",
                " as a .zip file.\n\n2. Choose the .zip file (or a Keep .json file). Its notes, checklists and images are added in a new category beside yours.",
                "https://takeout.google.com/settings/takeout/custom/keep",
                onChooseFile);
    }

    private static Dialog showGoogleImportDialog(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, Dialog parentDlg,
            String title, String step1Prefix, String step1Suffix, String takeoutUrl, Runnable onChooseFile) {
        UiStyle.CompactDialog cd = new UiStyle.CompactDialog(ctx, p);
        Dialog importDlg = cd.dialog;
        LinearLayout panel = cd.root;

        TextView heading = new TextView(ctx);
        heading.setText(title);
        heading.setTypeface(fonts.bold);
        heading.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        heading.setTextColor(p.foreground);
        heading.setPadding(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 12));
        panel.addView(heading);

        String takeoutLabel = "Google Takeout";
        SpannableString stepsSpan = new SpannableString(step1Prefix + takeoutLabel + step1Suffix);
        stepsSpan.setSpan(new android.text.style.ClickableSpan() {
            @Override public void onClick(View w) {
                try {
                    ctx.startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW,
                            android.net.Uri.parse(takeoutUrl)));
                } catch (RuntimeException ignored) {}
            }
            @Override public void updateDrawState(android.text.TextPaint ds) {
                ds.setColor(p.accentText);
                ds.setUnderlineText(true);
            }
        }, step1Prefix.length(), step1Prefix.length() + takeoutLabel.length(), Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
        TextView msg = new TextView(ctx);
        msg.setText(stepsSpan);
        msg.setMovementMethod(android.text.method.LinkMovementMethod.getInstance());
        msg.setHighlightColor(0);
        msg.setTypeface(fonts.regular);
        msg.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        UiStyle.cssLines(msg, 13 * 1.45f);
        msg.setTextColor(p.muted);
        msg.setPadding(UiStyle.dp(ctx, 16), msg.getPaddingTop() + UiStyle.dp(ctx, 3),
                UiStyle.dp(ctx, 16), msg.getPaddingBottom() + UiStyle.dp(ctx, 16));
        panel.addView(msg);

        panel.addView(UiStyle.lineView(ctx, p.selection));

        LinearLayout footer = new LinearLayout(ctx);
        footer.setOrientation(LinearLayout.HORIZONTAL);
        footer.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        footer.setPadding(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 12));
        Button cancel = new Button(ctx);
        cancel.setText("Cancel");
        UiStyle.styleTextButton(cancel, ctx, p, p.foreground, fonts);
        cancel.setBackground(UiStyle.pressedControl(ctx, p));
        cancel.setPadding(UiStyle.dp(ctx, 20), 0, UiStyle.dp(ctx, 20), 0);
        cancel.setMinHeight(UiStyle.dp(ctx, 44));
        cancel.setMinimumHeight(UiStyle.dp(ctx, 44));
        cancel.setOnClickListener(v -> importDlg.dismiss());
        footer.addView(cancel);
        Button pick = new Button(ctx);
        pick.setText("Choose file");
        UiStyle.stylePrimaryButton(pick, ctx, p, fonts);
        pick.setMinHeight(UiStyle.dp(ctx, 44));
        pick.setMinimumHeight(UiStyle.dp(ctx, 44));
        pick.setOnClickListener(v -> {
            importDlg.dismiss();
            if (parentDlg != null) parentDlg.dismiss();
            onChooseFile.run();
        });
        LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        plp.leftMargin = UiStyle.dp(ctx, 8);
        footer.addView(pick, plp);
        panel.addView(footer);

        cd.show(350, 24);
        return importDlg;
    }

    // ---- Storage (settings.js storagePageHTML): what takes the space, and the deletions that free it ----

    static View buildStoragePage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Storage", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 32));
        scroll.addView(body);

        // .storage-section: how much of the 1 MB workspace each part takes, as a bar and a row for each part.
        StorageBreakdown sb = measureBoardStorage(host.currentBoard());
        final int budgetBytes = 1024 * 1024;
        LinearLayout storage = new LinearLayout(ctx);
        storage.setOrientation(LinearLayout.VERTICAL);
        storage.setPadding(UiStyle.dp(ctx, 20), 0, UiStyle.dp(ctx, 20), 0);
        LinearLayout used = new LinearLayout(ctx);
        used.setOrientation(LinearLayout.HORIZONTAL);
        used.setGravity(Gravity.CENTER_VERTICAL);
        used.setMinimumHeight(UiStyle.dp(ctx, 56));
        TextView usedLabel = dataText(ctx, p, fonts, "Tasks and notes", 15, 0);
        usedLabel.setTextColor(p.foreground);
        used.addView(usedLabel, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView usedPct = dataText(ctx, p, fonts, spaceUsage(sb.total / (double) budgetBytes), 13, 0);
        if (sb.total / (double) budgetBytes >= 0.9) usedPct.setTextColor(p.danger);
        used.addView(usedPct);
        storage.addView(used);
        StorageBarView bar = new StorageBarView(ctx, p, sb.active, sb.completed, sb.trash, budgetBytes);
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 8));
        blp.topMargin = UiStyle.dp(ctx, 4);
        blp.bottomMargin = UiStyle.dp(ctx, 8);
        storage.addView(bar, blp);
        String[] names = {"Open", "Completed", "Recently deleted"};
        int[] bytes = {sb.active, sb.completed, sb.trash};
        int[] keys = {p.accent, StorageBarView.completedColor(p), p.quietIcon};
        for (int i = 0; i < 3; i++) {
            LinearLayout part = new LinearLayout(ctx);
            part.setOrientation(LinearLayout.HORIZONTAL);
            part.setGravity(Gravity.CENTER_VERTICAL);
            part.setMinimumHeight(UiStyle.dp(ctx, 36));
            View key = new View(ctx);
            key.setBackgroundColor(keys[i]);
            LinearLayout.LayoutParams klp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 10));
            klp.rightMargin = UiStyle.dp(ctx, 10);
            part.addView(key, klp);
            TextView pn = dataText(ctx, p, fonts, names[i], 15, 0);
            pn.setTextColor(p.foreground);
            part.addView(pn, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            part.addView(dataText(ctx, p, fonts, bytes[i] > 0 ? spaceUsage(bytes[i] / (double) budgetBytes) : "0%", 13, 0));
            storage.addView(part);
        }
        int completedCount = countCompleted(host.currentBoard());
        JSONArray trash = host.currentBoard() != null ? host.currentBoard().optJSONArray("trash") : null;
        int purgeable = 0;
        boolean trashHasImages = false;
        java.util.Set<String> owned = ownedSharedLists(host);
        if (trash != null) {
            for (int i = 0; i < trash.length(); i++) {
                JSONObject e = trash.optJSONObject(i);
                if (e != null && canPurge(e, owned)) {
                    purgeable++;
                    if (trashEntryHasImages(e)) trashHasImages = true;
                }
            }
        }
        LinearLayout storageActions = new LinearLayout(ctx);
        storageActions.setOrientation(LinearLayout.VERTICAL);
        if (completedCount > 0) {
            final int delCount = completedCount;
            Button del = new Button(ctx);
            del.setText("Delete completed tasks");
            storageButton(del, ctx, p, fonts);
            del.setOnClickListener(v -> UiStyle.showDiscardDialog(ctx, p, fonts, "Delete completed tasks?",
                    "This permanently deletes " + delCount + " completed " + (delCount == 1 ? "task" : "tasks") + ".",
                    "Cancel", "Delete", () -> {
                        afterBoardChange(host, () -> {
                            if (!dlg.isShowing()) return;
                            renderSettingsTop(ctx, host, container, stack, dlg, 0);
                            AccountSettingsScreens.showDialogToast(ctx, host, container,
                                    "Deleted " + delCount + " completed " + (delCount == 1 ? "task." : "tasks."));
                        });
                        clearAllCompleted(host);
                    }));
            storageActions.addView(del, storageButtonParams(ctx));
        }
        if (purgeable > 0) {
            final int purgeCount = purgeable;
            final boolean hasImgs = trashHasImages;
            final String emptyMsg = trash != null && trash.length() > purgeCount
                    ? "Your items are deleted forever." : "Recently deleted is empty.";
            Button empty = new Button(ctx);
            empty.setText("Empty Recently deleted");
            storageButton(empty, ctx, p, fonts);
            String purgeMsg = (purgeCount == 1
                    ? "It can’t be restored afterwards, on any of your devices."
                    : "They can’t be restored afterwards, on any of your devices.")
                    + (hasImgs ? (purgeCount == 1 ? " Its images stop counting toward your image storage."
                    : " Their images stop counting toward your image storage.") : "");
            empty.setOnClickListener(v -> UiStyle.showDiscardDialog(ctx, p, fonts,
                    purgeCount == 1 ? "Delete 1 item forever?" : "Delete " + purgeCount + " items forever?",
                    purgeMsg,
                    "Cancel", "Delete forever", () -> {
                        try {
                            afterBoardChange(host, () -> {
                                if (!dlg.isShowing()) return;
                                renderSettingsTop(ctx, host, container, stack, dlg, 0);
                                AccountSettingsScreens.showDialogToast(ctx, host, container, emptyMsg);
                            });
                            host.dispatch(new JSONObject().put("type", "trash.purge").put("owned", new JSONArray(owned)));
                        } catch (JSONException ignored) {}
                    }));
            storageActions.addView(empty, storageButtonParams(ctx));
        }
        if (storageActions.getChildCount() > 0) {
            storage.addView(storageActions, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        }
        TextView wsNote = dataText(ctx, p, fonts,
                "When Noticas is full, it makes room by permanently deleting the oldest items in Recently deleted first.",
                12, 12);
        UiStyle.cssLines(wsNote, 12 * 1.5f);
        wsNote.setPadding(0, wsNote.getPaddingTop() + UiStyle.dp(ctx, 12), 0, wsNote.getPaddingBottom());
        storage.addView(wsNote);
        body.addView(storage);

        // .image-usage: the account's image storage, shown while images go to the account (settings.js
        // storageSectionsHTML). It opens with the figure this device last learned and shows the server's once it
        // arrives (app.js showImageUsage).
        if (BuildConfig.AUTHENTICATED && host.isSignedIn()) {
            View secRule = UiStyle.lineView(ctx, p.selection);
            LinearLayout.LayoutParams srlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 1));
            srlp.setMargins(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 20), 0);
            body.addView(secRule, srlp);
            LinearLayout images = new LinearLayout(ctx);
            images.setOrientation(LinearLayout.VERTICAL);
            images.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 24));
            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setMinimumHeight(UiStyle.dp(ctx, 56));
            TextView label = dataText(ctx, p, fonts, "Images", 15, 0);
            label.setTextColor(p.foreground);
            row.addView(label, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            TextView value = dataText(ctx, p, fonts, "", 13, 0);
            row.addView(value);
            images.addView(row);
            FrameLayout meter = new FrameLayout(ctx);
            LinearLayout.LayoutParams meterLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 8));
            meterLp.topMargin = UiStyle.dp(ctx, 4);
            meterLp.bottomMargin = UiStyle.dp(ctx, 8);
            images.addView(meter, meterLp);
            TextView imgNote = dataText(ctx, p, fonts, "Removed images free space once they leave Recently deleted.", 12, 12);
            UiStyle.cssLines(imgNote, 12 * 1.5f);
            imgNote.setPadding(0, imgNote.getPaddingTop() + UiStyle.dp(ctx, 12), 0, imgNote.getPaddingBottom());
            images.addView(imgNote);
            java.util.function.LongConsumer show = usedBytes -> {
                value.setText(usedBytes < 0 ? "Shows when online"
                        : megabytes(usedBytes) + " of " + megabytes(IMAGE_QUOTA_BYTES));
                value.setTextColor(usedBytes >= IMAGE_QUOTA_BYTES * 9 / 10 ? p.danger : p.muted);
                meter.removeAllViews();
                meter.addView(new StorageBarView(ctx, p, (int) Math.max(0, Math.min(usedBytes, IMAGE_QUOTA_BYTES)), 0, 0,
                        (int) IMAGE_QUOTA_BYTES));
            };
            show.accept(host.lastImageUsage());
            host.refreshImageUsage(usedBytes -> {
                if (images.isAttachedToWindow()) show.accept(usedBytes);
            });
            body.addView(images);
        }

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    // images.js IMAGE_QUOTA_BYTES: how much image storage an account has on the server.
    static final long IMAGE_QUOTA_BYTES = 100L * 1024 * 1024;

    // text.js megabytes.
    static String megabytes(long bytes) {
        double value = bytes / (1024.0 * 1024.0);
        if (value == 0) return "0 MB";
        if (value < 0.1) return "0.1 MB";
        if (value < 10) {
            double r = Math.round(value * 10) / 10.0;
            return (r == Math.rint(r) ? String.valueOf((long) r) : String.valueOf(r)) + " MB";
        }
        return Math.round(value) + " MB";
    }

    // The copy the Remove recovery copy page is about.
    private static JSONObject recoveryToRemove;

    private static boolean isListCopy(JSONObject copy) {
        return "list".equals(copy.optString("side", "list"));
    }

    // The web's recoveryName and recoveryReason.
    private static String recoveryTitle(JSONObject copy) {
        String side = copy.optString("side", "list");
        if ("cloud".equals(side)) return "Cloud copy";
        if (!"list".equals(side)) return "Device copy";
        String name = copy.optString("name", "");
        return "Shared list “" + (name.isEmpty() ? "List" : name) + "”";
    }

    private static String recoveryReason(JSONObject copy) {
        String reason = copy.optString("reason", "");
        if ("conflict-cloud".equals(reason)) return "Saved when you kept the cloud copy";
        if ("conflict-device".equals(reason)) return "Saved when you kept this device’s copy";
        if ("conflict-merge".equals(reason)) return "Saved before merging a sync conflict";
        if ("sync-replay".equals(reason)) return "Saved when an edit during sync couldn’t be applied";
        return "";
    }

    private static String recoverySavedAt(Context ctx, JSONObject copy) {
        java.util.Date when = new java.util.Date(copy.optLong("savedAt"));
        return android.text.format.DateFormat.getDateFormat(ctx).format(when) + ", "
                + android.text.format.DateFormat.getTimeFormat(ctx).format(when);
    }

    private static TextView recoveryAction(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String label) {
        TextView b = new TextView(ctx);
        b.setText(label);
        b.setTypeface(fonts.regular);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        b.setTextColor(p.foreground);
        b.setGravity(Gravity.CENTER);
        b.setPaintFlags(b.getPaintFlags() | Paint.UNDERLINE_TEXT_FLAG);
        b.setMinHeight(UiStyle.dp(ctx, 40));
        b.setPadding(UiStyle.dp(ctx, 4), 0, UiStyle.dp(ctx, 4), 0);
        b.setBackground(pressedBackground(ctx, p));
        b.setClickable(true);
        return b;
    }

    /** The web's Recovery copies page (sync-dialog.js showRecoveryCopies), with copies of shared lists only. */
    static View buildRecoveryCopiesPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Recovery copies", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = settingsBody(ctx);
        scroll.addView(body);
        JSONArray copies = host.recoveryCopies();
        if (copies.length() == 0) {
            body.addView(dataText(ctx, p, fonts, "There are no recovery copies on this device.", 13, 0));
        } else {
            boolean lists = false, workspaces = false;
            for (int i = 0; i < copies.length(); i++) {
                JSONObject c = copies.optJSONObject(i);
                if (c == null) continue;
                if (isListCopy(c)) lists = true; else workspaces = true;
            }
            if (lists) body.addView(dataText(ctx, p, fonts,
                    "Saved automatically on this device and removed after 30 days. Download a copy as a backup to keep it permanently. A copy of a shared list can go back on your board as a list of your own.", 13, 0));
            if (workspaces) body.addView(dataText(ctx, p, fonts, lists
                    ? "For a device or cloud copy, restore it directly to replace your current workspace, or download it as a backup file."
                    : "Saved automatically on this device after a sync conflict or replay issue, and removed after 30 days. Restore a copy to replace your current workspace, or download it as a backup to keep it permanently.", 13, lists ? 8 : 0));
            TextView error = dataText(ctx, p, fonts, "", 13, 8);
            error.setTextColor(p.danger);
            error.setVisibility(View.GONE);
            body.addView(error);
            for (int i = 0; i < copies.length(); i++) {
                JSONObject copy = copies.optJSONObject(i);
                if (copy == null) continue;
                // .sync-copy: its name and when it was saved, then its actions, a line under each.
                LinearLayout row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.VERTICAL);
                row.setPadding(0, UiStyle.dp(ctx, 10), 0, UiStyle.dp(ctx, 10));
                android.graphics.drawable.GradientDrawable fill = new android.graphics.drawable.GradientDrawable();
                fill.setColor(p.background);
                android.graphics.drawable.GradientDrawable rule = new android.graphics.drawable.GradientDrawable();
                rule.setColor(p.line);
                android.graphics.drawable.LayerDrawable bg = new android.graphics.drawable.LayerDrawable(
                        new android.graphics.drawable.Drawable[]{rule, fill});
                bg.setLayerInset(1, 0, 0, 0, Math.max(1, UiStyle.dp(ctx, 1)));
                row.setBackground(bg);
                TextView name = new TextView(ctx);
                name.setText(recoveryTitle(copy));
                name.setTypeface(fonts.bold);
                name.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                name.setTextColor(p.foreground);
                row.addView(name);
                String reason = recoveryReason(copy);
                if (!reason.isEmpty()) {
                    TextView why = dataText(ctx, p, fonts, reason, 12, 4);
                    why.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13 * 5f / 6f);
                    row.addView(why);
                }
                TextView when = dataText(ctx, p, fonts, recoverySavedAt(ctx, copy), 12, 4);
                when.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13 * 5f / 6f);
                row.addView(when);
                LinearLayout actions = new LinearLayout(ctx);
                actions.setOrientation(LinearLayout.HORIZONTAL);
                actions.setGravity(Gravity.END);
                boolean listCopy = isListCopy(copy);
                TextView add = recoveryAction(ctx, p, fonts, listCopy ? "Add to my lists" : "Restore");
                TextView download = recoveryAction(ctx, p, fonts, "Download");
                TextView remove = recoveryAction(ctx, p, fonts, "Remove");
                if (!listCopy) add.setOnClickListener(v -> {
                    recoveryToRemove = copy;
                    pushPage(ctx, host, container, stack, dlg, "data.recovery.restore");
                });
                else add.setOnClickListener(v -> {
                    error.setVisibility(View.GONE);
                    add.setEnabled(false);
                    host.recoveryAction(req("type", "recovery.add", "id", copy.optString("id")), res -> {
                        if (res.optBoolean("ok")) {
                            dlg.dismiss();
                            if (host instanceof SharingDialogs.Host) ((SharingDialogs.Host) host).notice(
                                    "“" + copy.optString("name", "List") + "” is on your board again, as a list of your own.");
                            return;
                        }
                        add.setEnabled(true);
                        error.setText(res.optString("error", "Couldn’t add this list. Try again."));
                        error.setVisibility(View.VISIBLE);
                    });
                });
                download.setOnClickListener(v -> host.requestExportBackup("recovery:" + copy.optString("id")));
                remove.setOnClickListener(v -> {
                    recoveryToRemove = copy;
                    pushPage(ctx, host, container, stack, dlg, "data.recovery.remove");
                });
                for (TextView b : new TextView[]{add, download, remove}) {
                    LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 40));
                    lp.leftMargin = UiStyle.dp(ctx, 4);
                    actions.addView(b, lp);
                }
                LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                alp.topMargin = UiStyle.dp(ctx, 4);
                row.addView(actions, alp);
                LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                rlp.topMargin = UiStyle.dp(ctx, 8);
                body.addView(row, rlp);
            }
        }
        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    /** The web's Restore recovery copy? (confirmRecoveryRestore). */
    static View buildRestoreRecoveryPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Restore recovery copy?", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        LinearLayout body = settingsBody(ctx);
        JSONObject copy = recoveryToRemove != null ? recoveryToRemove : new JSONObject();
        body.addView(dataText(ctx, p, fonts, recoveryTitle(copy) + " · " + recoverySavedAt(ctx, copy), 13, 0));
        // .restore-warning: a 3px danger edge on the danger tint, what happens in bold danger, then the detail.
        LinearLayout warning = new LinearLayout(ctx);
        warning.setOrientation(LinearLayout.VERTICAL);
        warning.setPadding(UiStyle.dp(ctx, 14 + 3), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 12));
        android.graphics.drawable.GradientDrawable edge = new android.graphics.drawable.GradientDrawable();
        edge.setColor(p.danger);
        android.graphics.drawable.GradientDrawable tint = new android.graphics.drawable.GradientDrawable();
        tint.setColor(androidx.core.graphics.ColorUtils.compositeColors(p.dangerTint, p.background));
        android.graphics.drawable.LayerDrawable wbg = new android.graphics.drawable.LayerDrawable(
                new android.graphics.drawable.Drawable[]{edge, tint});
        wbg.setLayerInset(1, UiStyle.dp(ctx, 3), 0, 0, 0);
        warning.setBackground(wbg);
        TextView strong = dataText(ctx, p, fonts, "Replaces your current workspace", 13, 0);
        strong.setTypeface(fonts.bold);
        strong.setTextColor(p.danger);
        warning.addView(strong);
        String email = host.accountEmail();
        warning.addView(dataText(ctx, p, fonts, (email != null && !email.isEmpty() ? "The workspace for " + email : "The workspace on this device")
                + ", including its undo history, will be replaced. Export a backup first if you want to keep a copy.", 13, 4));
        LinearLayout.LayoutParams wl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        wl.topMargin = UiStyle.dp(ctx, 12);
        body.addView(warning, wl);
        TextView error = dataText(ctx, p, fonts, "", 13, 8);
        error.setTextColor(p.danger);
        error.setVisibility(View.GONE);
        body.addView(error);
        Button restore = new Button(ctx);
        restore.setText("Restore recovery copy");
        UiStyle.styleDangerButton(restore, ctx, p, fonts);
        restore.setOnClickListener(v -> {
            restore.setEnabled(false);
            error.setVisibility(View.GONE);
            host.recoveryAction(req("type", "recovery.restore", "id", copy.optString("id")), res -> {
                if (!dlg.isShowing() || !shell.isAttachedToWindow()) return;
                if (!res.optBoolean("ok")) {
                    restore.setEnabled(true);
                    error.setText(res.optString("error", "This backup couldn’t be read."));
                    error.setVisibility(View.VISIBLE);
                    return;
                }
                dlg.dismiss();
                if (host instanceof SharingDialogs.Host) ((SharingDialogs.Host) host).notice("Workspace restored.");
            });
        });
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        blp.gravity = Gravity.END;
        blp.topMargin = UiStyle.dp(ctx, 16);
        body.addView(restore, blp);
        shell.addView(body);
        return shell;
    }

    /** The web's Remove recovery copy? (confirmRecoveryRemoval). */
    static View buildRemoveRecoveryPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Remove recovery copy?", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        LinearLayout body = settingsBody(ctx);
        JSONObject copy = recoveryToRemove != null ? recoveryToRemove : new JSONObject();
        body.addView(dataText(ctx, p, fonts, recoveryTitle(copy) + " · " + recoverySavedAt(ctx, copy), 13, 0));
        body.addView(dataText(ctx, p, fonts, "This removes the recovery copy from this device.", 13, 8));
        TextView error = dataText(ctx, p, fonts, "", 13, 8);
        error.setTextColor(p.danger);
        error.setVisibility(View.GONE);
        body.addView(error);
        Button remove = new Button(ctx);
        remove.setText("Remove");
        UiStyle.styleDangerButton(remove, ctx, p, fonts);
        remove.setOnClickListener(v -> {
            remove.setEnabled(false);
            error.setVisibility(View.GONE);
            host.recoveryAction(req("type", "recovery.remove", "id", copy.optString("id")), res -> {
                if (!dlg.isShowing() || !shell.isAttachedToWindow()) return;
                if (!res.optBoolean("ok")) {
                    remove.setEnabled(true);
                    error.setText("Couldn’t remove the recovery copy. Try again.");
                    error.setVisibility(View.VISIBLE);
                    return;
                }
                popPage(ctx, host, container, stack, dlg);
                AccountSettingsScreens.showDialogToast(ctx, host, container, "Recovery copy removed.");
            });
        });
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        blp.gravity = Gravity.END;
        blp.topMargin = UiStyle.dp(ctx, 16);
        body.addView(remove, blp);
        shell.addView(body);
        return shell;
    }

    private static TextView dataText(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text, int sp, int topDp) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTypeface(fonts.regular);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        tv.setLineSpacing(0, sp >= 15 ? 1f : 1.3f);
        tv.setTextColor(p.muted);
        tv.setPadding(0, UiStyle.dp(ctx, topDp), 0, 0);
        return tv;
    }

    private static void storageButton(Button b, Context ctx, ThemePalette p, UiStyle.Fonts fonts) {
        UiStyle.styleSecondaryButton(b, ctx, p, fonts);
        b.setTextColor(p.danger);
        b.setBackground(UiStyle.pressedBox(ctx, p, 0x00000000, p.danger, 1f, p.dangerTint, p.surfaceStyle.radiusControlDp));
        b.setMinWidth(0);
        b.setMinimumWidth(0);
    }

    private static LinearLayout.LayoutParams storageButtonParams(Context ctx) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = UiStyle.dp(ctx, 8);
        return lp;
    }

    static String spaceUsage(double share) {
        return share < 0.01 ? "Less than 1%" : Math.min(100, Math.round(share * 100)) + "%";
    }

    // "today", "yesterday", else "18 Dec 2026" (backups.js exportedWhen).
    private static String exportedWhen(long at) {
        java.time.LocalDate day = java.time.Instant.ofEpochMilli(at).atZone(java.time.ZoneId.systemDefault()).toLocalDate();
        long days = java.time.temporal.ChronoUnit.DAYS.between(day, java.time.LocalDate.now());
        if (days == 0) return "today";
        if (days == 1) return "yesterday";
        return day.format(java.time.format.DateTimeFormatter.ofPattern("d MMM yyyy", Locale.getDefault()));
    }

    static int countCompleted(JSONObject board) {
        int n = 0;
        JSONArray cats = board != null ? board.optJSONArray("categories") : null;
        for (int i = 0; cats != null && i < cats.length(); i++) {
            JSONObject cat = cats.optJSONObject(i);
            JSONArray lists = cat != null ? cat.optJSONArray("lists") : null;
            for (int j = 0; lists != null && j < lists.length(); j++) {
                JSONObject l = lists.optJSONObject(j);
                if (l == null || l.optJSONObject("shared") != null || !l.optString("sharedId").isEmpty()) continue;
                JSONArray ts = l.optJSONArray("tasks");
                for (int k = 0; ts != null && k < ts.length(); k++) {
                    JSONObject t = ts.optJSONObject(k);
                    if (t != null && t.optBoolean("done")) n++;
                }
            }
        }
        return n;
    }

    private static void clearAllCompleted(Host host) {
        try {
            host.dispatch(new JSONObject().put("type", "workspace.delete-completed"));
        } catch (JSONException ignored) {}
    }

    static final class StorageBreakdown {
        int active, completed, trash, total;
    }

    // Shared lists and what was deleted in them are saved apart, so they count toward none of it (model.js workspaceSpace).
    static StorageBreakdown measureBoardStorage(JSONObject board) {
        StorageBreakdown sb = new StorageBreakdown();
        if (board == null) return sb;
        int apart = 0;
        JSONArray cats = board.optJSONArray("categories");
        if (cats != null) {
            for (int i = 0; i < cats.length(); i++) {
                JSONObject c = cats.optJSONObject(i);
                JSONArray lists = c != null ? c.optJSONArray("lists") : null;
                if (lists == null) continue;
                for (int j = 0; j < lists.length(); j++) {
                    JSONObject l = lists.optJSONObject(j);
                    JSONArray tasks = l != null ? l.optJSONArray("tasks") : null;
                    if (tasks == null) continue;
                    if (!l.optString("sharedId", "").isEmpty()) {
                        apart += tasks.toString().getBytes(StandardCharsets.UTF_8).length;
                        continue;
                    }
                    for (int k = 0; k < tasks.length(); k++) {
                        JSONObject t = tasks.optJSONObject(k);
                        if (t == null) continue;
                        int bytes = t.toString().getBytes(StandardCharsets.UTF_8).length;
                        if (t.optBoolean("done")) sb.completed += bytes;
                        else sb.active += bytes;
                    }
                }
            }
        }
        JSONArray tr = board.optJSONArray("trash");
        for (int i = 0; tr != null && i < tr.length(); i++) {
            JSONObject entry = tr.optJSONObject(i);
            if (entry == null) continue;
            int bytes = entry.toString().getBytes(StandardCharsets.UTF_8).length;
            if (entry.optString("shared", "").isEmpty()) sb.trash += bytes;
            else apart += bytes;
        }
        sb.total = board.toString().getBytes(StandardCharsets.UTF_8).length - apart;
        return sb;
    }

    private static final class StorageBarView extends View {
        private final ThemePalette p;
        private final int active, completed, trash, budget;
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final android.graphics.Path clip = new android.graphics.Path();

        StorageBarView(Context ctx, ThemePalette p, int active, int completed, int trash, int budget) {
            super(ctx);
            this.p = p;
            this.active = active;
            this.completed = completed;
            this.trash = trash;
            this.budget = Math.max(1, budget);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float w = getWidth();
            float h = getHeight();
            float r = UiStyle.dp(getContext(), p.surfaceStyle.radiusChipDp);
            if (r > 0f) {
                canvas.save();
                clip.reset();
                clip.addRoundRect(0, 0, w, h, r, r, android.graphics.Path.Direction.CW);
                canvas.clipPath(clip);
            }
            paint.setColor(androidx.core.graphics.ColorUtils.setAlphaComponent(p.foreground, 26));
            canvas.drawRect(0, 0, w, h, paint);
            float x = 0f;
            float aw = Math.min(w, w * (active / (float) budget));
            if (aw > 0) {
                paint.setColor(p.accent);
                canvas.drawRect(x, 0, x + aw, h, paint);
                x += aw;
            }
            float cw = Math.min(w - x, w * (completed / (float) budget));
            if (cw > 0) {
                paint.setColor(completedColor(p));
                canvas.drawRect(x, 0, x + cw, h, paint);
                x += cw;
            }
            float tw = Math.min(w - x, w * (trash / (float) budget));
            if (tw > 0) {
                paint.setColor(p.quietIcon);
                canvas.drawRect(x, 0, x + tw, h, paint);
            }
            if (r > 0f) canvas.restore();
        }

        /** --accent 45% over the page. */
        static int completedColor(ThemePalette p) {
            return androidx.core.graphics.ColorUtils.blendARGB(p.background, p.accent, .45f);
        }
    }


    static boolean trashEntryHasImages(JSONObject entry) {
        if (entry == null) return false;
        JSONObject ent = entry.optJSONObject("entity");
        if (ent != null) {
            JSONArray imgs = ent.optJSONArray("images");
            if (imgs != null && imgs.length() > 0) return true;
            JSONArray tasks = ent.optJSONArray("tasks");
            for (int i = 0; tasks != null && i < tasks.length(); i++) {
                JSONObject t = tasks.optJSONObject(i);
                JSONArray ti = t != null ? t.optJSONArray("images") : null;
                if (ti != null && ti.length() > 0) return true;
            }
            JSONArray lists = ent.optJSONArray("lists");
            for (int i = 0; lists != null && i < lists.length(); i++) {
                JSONObject l = lists.optJSONObject(i);
                JSONArray lt = l != null ? l.optJSONArray("tasks") : null;
                for (int j = 0; lt != null && j < lt.length(); j++) {
                    JSONObject t = lt.optJSONObject(j);
                    JSONArray ti = t != null ? t.optJSONArray("images") : null;
                    if (ti != null && ti.length() > 0) return true;
                }
            }
        }
        JSONArray children = entry.optJSONArray("children");
        for (int i = 0; children != null && i < children.length(); i++) {
            JSONObject c = children.optJSONObject(i);
            JSONArray ci = c != null ? c.optJSONArray("images") : null;
            if (ci != null && ci.length() > 0) return true;
        }
        return false;
    }

}
