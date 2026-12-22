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
import static com.grupico.noticas.TrashAndDataScreens.*;
import static com.grupico.noticas.AccountSettingsScreens.*;

final class CategoryAndListManagerScreens {
    private CategoryAndListManagerScreens() {}

    /**
     * The archived categories on a screen of their own, reached from the bar's More menu and from Manage categories
     * (the web's archived view of the category manager). Opening one closes this screen and `closeParent`'s.
     */
    static void showArchivedCategories(Context ctx, Host host, Runnable closeParent) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        Dialog dlg = UiStyle.createFullScreenDialog(ctx, p.background, WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Archived", true, dlg::dismiss, dlg::dismiss);
        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(UiStyle.dp(ctx, 20), 0, UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
        scroll.addView(body);
        Runnable close = () -> {
            dlg.dismiss();
            if (closeParent != null) closeParent.run();
        };
        Runnable render = () -> {
            body.removeAllViews();
            JSONArray cats = host.currentBoard() != null ? host.currentBoard().optJSONArray("categories") : null;
            List<JSONObject> archivedCats = new ArrayList<>();
            for (int i = 0; cats != null && i < cats.length(); i++) {
                JSONObject c = cats.optJSONObject(i);
                if (ArchivedCategories.isArchived(c)) archivedCats.add(c);
            }
            List<JSONObject[]> archivedListPairs = ArchivedCategories.archivedLists(cats);
            boolean both = !archivedCats.isEmpty() && !archivedListPairs.isEmpty();
            if (both) {
                TextView h = new TextView(ctx);
                h.setText("CATEGORIES");
                h.setTypeface(fonts.semiBold);
                h.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
                h.setTextColor(p.muted);
                h.setPadding(0, UiStyle.dp(ctx, 4), 0, UiStyle.dp(ctx, 4));
                body.addView(h);
            }
            boolean firstCat = true;
            for (JSONObject c : archivedCats) {
                LinearLayout row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setMinimumHeight(UiStyle.dp(ctx, 52));
                row.setPadding(0, UiStyle.dp(ctx, 6), 0, UiStyle.dp(ctx, 6));
                bindArchivedRow(ctx, host, row, c, firstCat, close, () -> {});
                body.addView(row);
                firstCat = false;
            }
            if (both) {
                TextView h = new TextView(ctx);
                h.setText("LISTS");
                h.setTypeface(fonts.semiBold);
                h.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
                h.setTextColor(p.muted);
                h.setPadding(0, UiStyle.dp(ctx, 16), 0, UiStyle.dp(ctx, 4));
                body.addView(h);
            }
            boolean firstList = true;
            for (JSONObject[] pair : archivedListPairs) {
                LinearLayout row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setMinimumHeight(UiStyle.dp(ctx, 52));
                row.setPadding(0, UiStyle.dp(ctx, 6), 0, UiStyle.dp(ctx, 6));
                bindArchivedListRow(ctx, host, row, pair[0], pair[1], firstList, close, () -> {});
                body.addView(row);
                firstList = false;
            }
            if (archivedCats.isEmpty() && archivedListPairs.isEmpty()) {
                TextView none = new TextView(ctx);
                none.setText("Nothing archived.");
                none.setTypeface(fonts.regular);
                none.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                none.setTextColor(p.muted);
                none.setPadding(0, UiStyle.dp(ctx, 8), 0, 0);
                body.addView(none);
            }
        };
        render.run();
        // Unarchiving or deleting one redraws the screen once the core has answered.
        Runnable onBoard = render;
        host.watchBoard(onBoard);
        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        dlg.setContentView(shell);
        dlg.setOnDismissListener(d -> host.unwatchBoard(onBoard));
        UiStyle.show(dlg);
    }

    @FunctionalInterface
    private interface ManagerBodyFactory {
        View build(Context ctx, Host host, Runnable closeParent, Runnable refreshSelf);
    }

    static void showCategoryManagerSlideUp(Context ctx, Host host) {
        showSlideUpManager(ctx, host, "Manage categories", CategoryAndListManagerScreens::buildCategoryManagerBody);
    }

    static void showListManagerSlideUp(Context ctx, Host host, String categoryId) {
        showSlideUpManager(ctx, host, "Manage lists",
                (c, h, closeParent, refreshSelf) -> buildListManagerBody(c, h, categoryId, closeParent, refreshSelf));
    }

    private static void showSlideUpManager(Context ctx, Host host, String title, ManagerBodyFactory factory) {
        ThemePalette p = host.palette();
        final Runnable[] slideDown = new Runnable[1];
        Dialog dlg = UiStyle.createTranslucentFullScreenDialog(ctx, p.background, WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        LinearLayout shell = buildSettingsPageShell(ctx, host, title, false, null, () -> slideDown[0].run());
        shell.setBackgroundColor(p.background);
        shell.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets bars = insets.getInsets(
                    android.view.WindowInsets.Type.systemBars() | android.view.WindowInsets.Type.displayCutout());
            android.graphics.Insets ime = insets.getInsets(android.view.WindowInsets.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            return android.view.WindowInsets.CONSUMED;
        });
        // A change redraws the manager in place, as the web's renderCategoryManager does, instead of reopening it.
        FrameLayout bodyHost = new FrameLayout(ctx);
        final Runnable[] render = new Runnable[1];
        // It redraws once the core has answered a change, not on a guess at how long that takes.
        final boolean[] awaiting = {false};
        render[0] = () -> {
            bodyHost.removeAllViews();
            bodyHost.addView(factory.build(ctx, host, () -> slideDown[0].run(), () -> awaiting[0] = true));
        };
        render[0].run();
        Runnable onBoard = () -> {
            if (!awaiting[0]) return;
            awaiting[0] = false;
            render[0].run();
        };
        host.watchBoard(onBoard);
        shell.addView(bodyHost, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        dlg.setContentView(shell);
        // It slides up over the live board in 260ms --ease, and back down in 200ms --ease-exit.
        Window w = dlg.getWindow();
        if (w != null) w.setWindowAnimations(0);
        final boolean[] leaving = {false};
        slideDown[0] = () -> {
            if (leaving[0]) return;
            int h = shell.getHeight();
            if (h == 0) { dlg.dismiss(); return; }
            leaving[0] = true;
            shell.animate().cancel();
            shell.animate().translationY(h).setDuration(200)
                    .setInterpolator(new android.view.animation.PathInterpolator(.4f, 0f, 1f, 1f))
                    .withEndAction(() -> {
                        if (dlg.isShowing()) dlg.dismiss();
                    }).start();
        };
        dlg.setOnKeyListener((d, keyCode, ev) -> {
            if (keyCode != android.view.KeyEvent.KEYCODE_BACK) return false;
            if (ev.getAction() == android.view.KeyEvent.ACTION_UP && !cancelManagerDrag()) slideDown[0].run();
            return true;
        });
        if (dlg instanceof UiStyle.PageDialog) {
            ((UiStyle.PageDialog) dlg).onBack = () -> {
                if (!cancelManagerDrag()) slideDown[0].run();
            };
        }
        // The full-screen manager sounds as it slides in and out, as the web's does.
        Sounds.play("bladeOpen");
        dlg.setOnDismissListener(d -> {
            host.unwatchBoard(onBoard);
            Sounds.play("bladeClose");
        });
        shell.setTranslationY(ctx.getResources().getDisplayMetrics().heightPixels);
        UiStyle.show(dlg);
        shell.post(() -> shell.animate().translationY(0f).setDuration(260)
                .setInterpolator(new android.view.animation.PathInterpolator(.2f, .8f, .2f, 1f)).start());
    }

    /** Runs r once, when the board next redraws after the change just dispatched. */
    static void afterBoardChange(Host host, Runnable r) {
        Runnable[] once = new Runnable[1];
        once[0] = () -> {
            host.unwatchBoard(once[0]);
            r.run();
        };
        host.watchBoard(once[0]);
    }

    static View buildCategoriesPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Manage categories", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        shell.addView(buildCategoryManagerBody(ctx, host, dlg::dismiss,
                () -> afterBoardChange(host, () -> renderSettingsTop(ctx, host, container, stack, dlg, 0))),
                new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    /** An archived category's row: tapping it opens it; Unarchive and Delete wait at the end. */
    private static void bindArchivedRow(Context ctx, Host host, LinearLayout row, JSONObject cat, boolean first,
                                        Runnable closeParent, Runnable refreshSelf) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        row.removeAllViews();
        if (first) row.setBackgroundColor(p.background);
        else {
            android.graphics.drawable.LayerDrawable bg = new android.graphics.drawable.LayerDrawable(
                    new android.graphics.drawable.Drawable[]{new ColorDrawable(p.background), new ColorDrawable(p.line)});
            bg.setLayerGravity(1, Gravity.TOP);
            bg.setLayerHeight(1, UiStyle.dp(ctx, 1));
            row.setBackground(bg);
        }
        String id = cat.optString("id");
        String name = cat.optString("name", "Category");
        LinearLayout open = new LinearLayout(ctx);
        open.setOrientation(LinearLayout.HORIZONTAL);
        open.setGravity(Gravity.CENTER_VERTICAL);
        open.setMinimumHeight(UiStyle.dp(ctx, 44));
        open.setPadding(UiStyle.dp(ctx, 4), 0, UiStyle.dp(ctx, 8), 0);
        open.setBackground(pressedBackground(p));
        open.setContentDescription("Open " + name);
        NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, NoticasIcons.resolveCategoryIcon(cat), 20f, p.muted);
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
        ilp.rightMargin = UiStyle.dp(ctx, 8);
        open.addView(ic, ilp);
        TextView label = new TextView(ctx);
        label.setText(name);
        label.setTypeface(fonts.regular);
        label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        label.setTextColor(p.foreground);
        open.addView(label, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        open.setOnClickListener(v -> {
            try {
                host.dispatch(new JSONObject().put("type", "category.select").put("id", id));
            } catch (JSONException ignored) {}
            closeParent.run();
        });
        LinearLayout.LayoutParams olp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        olp.rightMargin = UiStyle.dp(ctx, 8);
        row.addView(open, olp);

        NoticasIcons.IconView unarchive = new NoticasIcons.IconView(ctx, "unarchive", 20f, p.muted);
        unarchive.setContentDescription("Unarchive " + name);
        unarchive.setBackground(pressedBackground(p));
        unarchive.setOnClickListener(v -> {
            try {
                host.dispatch(new JSONObject().put("type", "category.unarchive").put("id", id));
                refreshSelf.run();
            } catch (JSONException ignored) {}
        });
        row.addView(unarchive, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));

        NoticasIcons.IconView del = new NoticasIcons.IconView(ctx, "trash", 20f, p.muted);
        del.setContentDescription("Delete " + name);
        del.setOnTouchListener((v, ev) -> {
            int a = ev.getActionMasked();
            if (a == MotionEvent.ACTION_DOWN) del.setTint(p.danger);
            else if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) del.setTint(p.muted);
            return false;
        });
        del.setOnClickListener(v -> host.confirmDeleteCategory(cat, refreshSelf));
        row.addView(del, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));
    }

    private static void bindArchivedListRow(
            Context ctx, Host host, LinearLayout row, JSONObject cat, JSONObject list,
            boolean first, Runnable closeParent, Runnable refreshSelf) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        String listId = list.optString("id");
        String name = list.optString("name");
        String catName = cat.optString("name");
        row.removeAllViews();
        if (!first) {
            android.graphics.drawable.LayerDrawable bg = new android.graphics.drawable.LayerDrawable(
                    new android.graphics.drawable.Drawable[]{new ColorDrawable(p.line)});
            bg.setLayerGravity(0, Gravity.TOP);
            bg.setLayerHeight(0, UiStyle.dp(ctx, 1));
            row.setBackground(bg);
        } else {
            row.setBackground(null);
        }

        LinearLayout info = new LinearLayout(ctx);
        info.setOrientation(LinearLayout.HORIZONTAL);
        info.setGravity(Gravity.CENTER_VERTICAL);
        info.setMinimumHeight(UiStyle.dp(ctx, 44));
        info.setPadding(UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 4));
        NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, NoticasIcons.resolveCategoryIcon(cat), 20f, p.muted);
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
        ilp.rightMargin = UiStyle.dp(ctx, 8);
        info.addView(ic, ilp);

        LinearLayout labels = new LinearLayout(ctx);
        labels.setOrientation(LinearLayout.VERTICAL);
        TextView label = new TextView(ctx);
        label.setText(name);
        label.setTypeface(fonts.regular);
        label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        label.setTextColor(p.foreground);
        labels.addView(label);
        TextView sub = new TextView(ctx);
        sub.setText(catName);
        sub.setTypeface(fonts.regular);
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        sub.setTextColor(p.muted);
        labels.addView(sub);
        info.addView(labels, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        LinearLayout.LayoutParams olp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        olp.rightMargin = UiStyle.dp(ctx, 8);
        row.addView(info, olp);

        NoticasIcons.IconView unarchive = new NoticasIcons.IconView(ctx, "unarchive", 20f, p.muted);
        unarchive.setContentDescription("Unarchive " + name);
        unarchive.setBackground(pressedBackground(p));
        unarchive.setOnClickListener(v -> {
            try {
                host.dispatch(new JSONObject().put("type", "list.unarchive").put("id", listId));
                refreshSelf.run();
            } catch (JSONException ignored) {}
        });
        row.addView(unarchive, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));

        String sharedId = list.optString("sharedId", "");
        JSONObject sh = list.optJSONObject("shared");
        boolean inSharedCat = sh != null && !sh.optString("category").isEmpty();
        boolean sharedOwn = !sharedId.isEmpty() && !inSharedCat;
        if (!sharedOwn) {
            NoticasIcons.IconView del = new NoticasIcons.IconView(ctx, "trash", 20f, p.muted);
            del.setContentDescription("Delete " + name);
            del.setOnTouchListener((v, ev) -> {
                int a = ev.getActionMasked();
                if (a == MotionEvent.ACTION_DOWN) del.setTint(p.danger);
                else if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) del.setTint(p.muted);
                return false;
            });
            del.setOnClickListener(v -> host.confirmDeleteList(list, cat, refreshSelf));
            row.addView(del, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));
        }
    }

    // The rows of Manage categories: the categories in use, which reorder, then, when there are any archived ones, a
    // row that leads to them (app.js renderCategoryManager).
    private static final int ROW_CATEGORY = 0, ROW_ARCHIVED_LINK = 1;

    static View buildCategoryManagerBody(
            Context ctx, Host host, Runnable closeParent, Runnable refreshSelf) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();

        LinearLayout wrap = new LinearLayout(ctx);
        wrap.setOrientation(LinearLayout.VERTICAL);

        final List<JSONObject> items = new ArrayList<>();
        final List<JSONObject> archived = new ArrayList<>();
        JSONArray cats = host.currentBoard() != null ? host.currentBoard().optJSONArray("categories") : null;
        if (cats != null) {
            for (int i = 0; i < cats.length(); i++) {
                JSONObject c = cats.optJSONObject(i);
                if (c == null) continue;
                if (ArchivedCategories.isArchived(c)) archived.add(c);
                else items.add(c);
            }
        }

        RecyclerView rv = new RecyclerView(ctx);
        rv.setLayoutManager(new LinearLayoutManager(ctx));
        final ItemTouchHelper[] helperRef = new ItemTouchHelper[1];

        RecyclerView.Adapter<RecyclerView.ViewHolder> adapter = new RecyclerView.Adapter<RecyclerView.ViewHolder>() {
            @Override
            public int getItemViewType(int position) {
                return position < items.size() ? ROW_CATEGORY : ROW_ARCHIVED_LINK;
            }

            @NonNull
            @Override
            public RecyclerView.ViewHolder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
                if (viewType == ROW_ARCHIVED_LINK) {
                    // .archived-categories-link: a quiet row under a line, leading to the archived categories.
                    LinearLayout link = new LinearLayout(ctx);
                    link.setOrientation(LinearLayout.HORIZONTAL);
                    link.setGravity(Gravity.CENTER_VERTICAL);
                    link.setMinimumHeight(UiStyle.dp(ctx, 52));
                    link.setPadding(UiStyle.dp(ctx, 4), 0, UiStyle.dp(ctx, 4), 0);
                    android.graphics.drawable.LayerDrawable bg = new android.graphics.drawable.LayerDrawable(
                            new android.graphics.drawable.Drawable[]{pressedBackground(p), new ColorDrawable(p.line)});
                    bg.setLayerGravity(1, Gravity.TOP);
                    bg.setLayerHeight(1, UiStyle.dp(ctx, 1));
                    link.setBackground(bg);
                    NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, "archive", 18f, p.muted);
                    LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
                    ilp.rightMargin = UiStyle.dp(ctx, 10);
                    link.addView(ic, ilp);
                    TextView label = new TextView(ctx);
                    label.setText("Archived");
                    label.setTypeface(fonts.regular);
                    label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
                    label.setTextColor(p.muted);
                    link.addView(label, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                    link.addView(new NoticasIcons.IconView(ctx, "chevron-right", 18f, p.muted),
                            new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20)));
                    link.setOnClickListener(v -> showArchivedCategories(ctx, host, closeParent));
                    RecyclerView.LayoutParams llp = new RecyclerView.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    llp.topMargin = UiStyle.dp(ctx, 12);
                    link.setLayoutParams(llp);
                    return new RecyclerView.ViewHolder(link) {};
                }
                // .managed-categories li: 52px min, 6px padding, 8px gaps, a 1px --line above all but the first.
                LinearLayout row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setMinimumHeight(UiStyle.dp(ctx, 52));
                row.setPadding(0, UiStyle.dp(ctx, 6), 0, UiStyle.dp(ctx, 6));
                row.setLayoutParams(new RecyclerView.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                return new RecyclerView.ViewHolder(row) {};
            }

            @Override
            public void onBindViewHolder(@NonNull RecyclerView.ViewHolder holder, int position) {
                if (getItemViewType(position) == ROW_ARCHIVED_LINK) return;
                JSONObject cat = items.get(position);
                LinearLayout row = (LinearLayout) holder.itemView;
                row.removeAllViews();
                if (position == 0) row.setBackgroundColor(p.background);
                else {
                    android.graphics.drawable.LayerDrawable bg = new android.graphics.drawable.LayerDrawable(
                            new android.graphics.drawable.Drawable[]{new ColorDrawable(p.background), new ColorDrawable(p.line)});
                    bg.setLayerGravity(1, Gravity.TOP);
                    bg.setLayerHeight(1, UiStyle.dp(ctx, 1));
                    row.setBackground(bg);
                }

                NoticasIcons.IconView grip = new NoticasIcons.IconView(ctx, "grip", 20f, p.muted);
                grip.setContentDescription("Drag " + cat.optString("name") + " to reorder");
                grip.setOnTouchListener((v, ev) -> {
                    if (ev.getActionMasked() == MotionEvent.ACTION_DOWN && helperRef[0] != null) {
                        helperRef[0].startDrag(holder);
                    }
                    return false;
                });
                LinearLayout.LayoutParams glp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48));
                glp.rightMargin = UiStyle.dp(ctx, 8);
                row.addView(grip, glp);

                // The category itself is the button that edits it.
                LinearLayout edit = new LinearLayout(ctx);
                edit.setOrientation(LinearLayout.HORIZONTAL);
                edit.setGravity(Gravity.CENTER_VERTICAL);
                edit.setMinimumHeight(UiStyle.dp(ctx, 44));
                edit.setPadding(UiStyle.dp(ctx, 4), 0, UiStyle.dp(ctx, 8), 0);
                edit.setBackground(pressedBackground(p));
                edit.setContentDescription("Edit " + cat.optString("name"));
                NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, NoticasIcons.resolveCategoryIcon(cat), 20f, p.muted);
                LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
                ilp.rightMargin = UiStyle.dp(ctx, 8);
                edit.addView(ic, ilp);
                TextView name = new TextView(ctx);
                name.setText(cat.optString("name", "Category"));
                name.setTypeface(fonts.regular);
                name.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                name.setTextColor(p.foreground);
                edit.addView(name, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                if (!cat.optString("sharedCategoryId").isEmpty()) {
                    NoticasIcons.IconView sh = new NoticasIcons.IconView(ctx, "people", 15f, p.muted);
                    edit.addView(sh, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 24)));
                }
                edit.setOnClickListener(v -> showCategoryEditorDialog(ctx, host, cat, closeParent, refreshSelf));
                LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                elp.rightMargin = UiStyle.dp(ctx, 8);
                row.addView(edit, elp);

                // Archive sits beside Delete while another category stays in use.
                if (items.size() > 1) {
                    NoticasIcons.IconView arch = new NoticasIcons.IconView(ctx, "archive", 20f, p.muted);
                    arch.setContentDescription("Archive " + cat.optString("name"));
                    arch.setBackground(pressedBackground(p));
                    arch.setOnClickListener(v -> {
                        try {
                            host.dispatch(new JSONObject().put("type", "category.archive").put("id", cat.optString("id")));
                            refreshSelf.run();
                        } catch (JSONException ignored) {}
                    });
                    row.addView(arch, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));
                }

                // Quiet at rest; red while pressed.
                NoticasIcons.IconView del = new NoticasIcons.IconView(ctx, "trash", 20f, p.muted);
                del.setContentDescription("Delete " + cat.optString("name"));
                del.setOnTouchListener((v, ev) -> {
                    int a = ev.getActionMasked();
                    if (a == MotionEvent.ACTION_DOWN) del.setTint(p.danger);
                    else if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) del.setTint(p.muted);
                    return false;
                });
                del.setOnClickListener(v -> host.confirmDeleteCategory(cat, refreshSelf));
                row.addView(del, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));
            }

            @Override
            public int getItemCount() { return items.size() + (ArchivedCategories.totalCount(cats) == 0 ? 0 : 1); }
        };
        rv.setAdapter(adapter);

        ItemTouchHelper ith = new ItemTouchHelper(new ItemTouchHelper.SimpleCallback(
                ItemTouchHelper.UP | ItemTouchHelper.DOWN, 0) {
            private int draggedTo = -1;
            private String draggedId = null;
            private boolean cancelled;

            @Override
            public boolean isLongPressDragEnabled() { return true; }

            // Only the categories in use reorder; archived ones keep their places in between.
            @Override
            public int getDragDirs(@NonNull RecyclerView r, @NonNull RecyclerView.ViewHolder vh) {
                return vh.getItemViewType() == ROW_CATEGORY ? super.getDragDirs(r, vh) : 0;
            }

            @Override
            public void onSelectedChanged(RecyclerView.ViewHolder vh, int state) {
                super.onSelectedChanged(vh, state);
                if (state != ItemTouchHelper.ACTION_STATE_DRAG) return;
                cancelled = false;
                cancelManagerDrag = () -> {
                    cancelled = true;
                    long t = android.os.SystemClock.uptimeMillis();
                    android.view.MotionEvent cancel = android.view.MotionEvent.obtain(t, t,
                            android.view.MotionEvent.ACTION_CANCEL, 0, 0, 0);
                    rv.dispatchTouchEvent(cancel);
                    cancel.recycle();
                };
            }

            @Override
            public boolean onMove(@NonNull RecyclerView r, @NonNull RecyclerView.ViewHolder vh, @NonNull RecyclerView.ViewHolder target) {
                int from = vh.getAdapterPosition();
                int to = target.getAdapterPosition();
                if (from < 0 || to < 0 || to >= items.size() || from >= items.size()) return false;
                if (draggedId == null) draggedId = items.get(from).optString("id");
                Collections.swap(items, from, to);
                adapter.notifyItemMoved(from, to);
                draggedTo = to;
                return true;
            }

            @Override
            public void onSwiped(@NonNull RecyclerView.ViewHolder vh, int dir) {}

            @Override
            public void clearView(@NonNull RecyclerView r, @NonNull RecyclerView.ViewHolder vh) {
                super.clearView(r, vh);
                cancelManagerDrag = null;
                if (cancelled) {
                    // Put the rows back in the board's order.
                    cancelled = false;
                    draggedId = null;
                    draggedTo = -1;
                    items.clear();
                    JSONArray now = host.currentBoard() != null ? host.currentBoard().optJSONArray("categories") : null;
                    for (int i = 0; now != null && i < now.length(); i++) {
                        JSONObject c = now.optJSONObject(i);
                        if (c != null && !ArchivedCategories.isArchived(c)) items.add(c);
                    }
                    adapter.notifyDataSetChanged();
                    return;
                }
                if (draggedId != null && draggedTo >= 0) {
                    // Placed beside its new neighbour among the categories in use, so archived ones in between
                    // keep their places.
                    try {
                        JSONObject move = new JSONObject().put("type", "category.move").put("id", draggedId);
                        if (draggedTo + 1 < items.size()) move.put("before", items.get(draggedTo + 1).optString("id"));
                        else if (draggedTo > 0) move.put("after", items.get(draggedTo - 1).optString("id"));
                        else move.put("first", true);
                        host.dispatch(move);
                    } catch (JSONException ignored) {}
                }
                draggedId = null;
                draggedTo = -1;
            }
        });
        ith.attachToRecyclerView(rv);
        helperRef[0] = ith;

        rv.setPadding(UiStyle.dp(ctx, 20), 0, UiStyle.dp(ctx, 20), 0);
        rv.setClipToPadding(false);
        wrap.addView(rv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // New category follows the last category, and floats at the bottom only when the list overflows.
        LinearLayout footer = new LinearLayout(ctx);
        footer.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 15), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
        wrap.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            LinearLayout.LayoutParams rlp = (LinearLayout.LayoutParams) rv.getLayoutParams();
            boolean overflow = rv.computeVerticalScrollRange() + footer.getHeight() > wrap.getHeight();
            boolean weighted = rlp.weight > 0;
            if (overflow != weighted) {
                rlp.height = overflow ? 0 : ViewGroup.LayoutParams.WRAP_CONTENT;
                rlp.weight = overflow ? 1f : 0f;
                rv.post(() -> rv.setLayoutParams(rlp));
            }
        });
        Button newCat = new Button(ctx);
        newCat.setText("+  New category");
        UiStyle.styleFilledCtaButton(newCat, ctx, p, fonts);
        newCat.setOnClickListener(v -> showCategoryEditorDialog(ctx, host, null, closeParent, refreshSelf));
        footer.addView(newCat, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 44)));
        wrap.addView(footer);

        return wrap;
    }

    private static View buildListManagerBody(
            Context ctx, Host host, String categoryId, Runnable closeParent, Runnable refreshSelf) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();

        LinearLayout wrap = new LinearLayout(ctx);
        wrap.setOrientation(LinearLayout.VERTICAL);

        JSONObject activeCat = null;
        JSONArray cats = host.currentBoard() != null ? host.currentBoard().optJSONArray("categories") : null;
        if (cats != null) {
            for (int i = 0; i < cats.length(); i++) {
                JSONObject c = cats.optJSONObject(i);
                if (c != null && categoryId.equals(c.optString("id"))) { activeCat = c; break; }
            }
        }
        final JSONObject catObj = activeCat;
        final List<JSONObject> items = new ArrayList<>();
        if (catObj != null) {
            JSONArray listsArr = catObj.optJSONArray("lists");
            for (int i = 0; listsArr != null && i < listsArr.length(); i++) {
                JSONObject l = listsArr.optJSONObject(i);
                if (l != null && !ArchivedCategories.isArchivedList(l)) items.add(l);
            }
        }
        final boolean hasArchived = ArchivedCategories.totalCount(cats) > 0;

        RecyclerView rv = new RecyclerView(ctx);
        rv.setLayoutManager(new LinearLayoutManager(ctx));
        final ItemTouchHelper[] helperRef = new ItemTouchHelper[1];

        RecyclerView.Adapter<RecyclerView.ViewHolder> adapter = new RecyclerView.Adapter<RecyclerView.ViewHolder>() {
            @Override
            public int getItemViewType(int position) {
                return position < items.size() ? ROW_CATEGORY : ROW_ARCHIVED_LINK;
            }

            @NonNull
            @Override
            public RecyclerView.ViewHolder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
                if (viewType == ROW_ARCHIVED_LINK) {
                    LinearLayout link = new LinearLayout(ctx);
                    link.setOrientation(LinearLayout.HORIZONTAL);
                    link.setGravity(Gravity.CENTER_VERTICAL);
                    link.setMinimumHeight(UiStyle.dp(ctx, 52));
                    link.setPadding(UiStyle.dp(ctx, 4), 0, UiStyle.dp(ctx, 4), 0);
                    android.graphics.drawable.LayerDrawable bg = new android.graphics.drawable.LayerDrawable(
                            new android.graphics.drawable.Drawable[]{pressedBackground(p), new ColorDrawable(p.line)});
                    bg.setLayerGravity(1, Gravity.TOP);
                    bg.setLayerHeight(1, UiStyle.dp(ctx, 1));
                    link.setBackground(bg);
                    NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, "archive", 18f, p.muted);
                    LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
                    ilp.rightMargin = UiStyle.dp(ctx, 10);
                    link.addView(ic, ilp);
                    TextView label = new TextView(ctx);
                    label.setText("Archived");
                    label.setTypeface(fonts.regular);
                    label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
                    label.setTextColor(p.muted);
                    link.addView(label, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                    link.addView(new NoticasIcons.IconView(ctx, "chevron-right", 18f, p.muted),
                            new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20)));
                    link.setOnClickListener(v -> showArchivedCategories(ctx, host, closeParent));
                    RecyclerView.LayoutParams llp = new RecyclerView.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    llp.topMargin = UiStyle.dp(ctx, 12);
                    link.setLayoutParams(llp);
                    return new RecyclerView.ViewHolder(link) {};
                }
                LinearLayout row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setMinimumHeight(UiStyle.dp(ctx, 52));
                row.setPadding(0, UiStyle.dp(ctx, 6), 0, UiStyle.dp(ctx, 6));
                row.setLayoutParams(new RecyclerView.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                return new RecyclerView.ViewHolder(row) {};
            }

            @Override
            public void onBindViewHolder(@NonNull RecyclerView.ViewHolder holder, int position) {
                if (getItemViewType(position) == ROW_ARCHIVED_LINK) return;
                JSONObject list = items.get(position);
                String listId = list.optString("id");
                String listName = list.optString("name", "List");
                JSONObject sh = list.optJSONObject("shared");
                boolean inSharedCat = sh != null && !sh.optString("category").isEmpty();
                boolean sharedStandalone = !list.optString("sharedId").isEmpty() && !inSharedCat;

                LinearLayout row = (LinearLayout) holder.itemView;
                row.removeAllViews();
                if (position == 0) row.setBackgroundColor(p.background);
                else {
                    android.graphics.drawable.LayerDrawable bg = new android.graphics.drawable.LayerDrawable(
                            new android.graphics.drawable.Drawable[]{new ColorDrawable(p.background), new ColorDrawable(p.line)});
                    bg.setLayerGravity(1, Gravity.TOP);
                    bg.setLayerHeight(1, UiStyle.dp(ctx, 1));
                    row.setBackground(bg);
                }

                NoticasIcons.IconView grip = new NoticasIcons.IconView(ctx, "grip", 20f, p.muted);
                grip.setContentDescription("Drag " + listName + " to reorder");
                grip.setAlpha(items.size() <= 1 ? 0.35f : 1f);
                if (items.size() > 1) {
                    grip.setOnTouchListener((v, ev) -> {
                        if (ev.getActionMasked() == MotionEvent.ACTION_DOWN && helperRef[0] != null) {
                            helperRef[0].startDrag(holder);
                        }
                        return false;
                    });
                }
                LinearLayout.LayoutParams glp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48));
                glp.rightMargin = UiStyle.dp(ctx, 8);
                row.addView(grip, glp);

                LinearLayout edit = new LinearLayout(ctx);
                edit.setOrientation(LinearLayout.HORIZONTAL);
                edit.setGravity(Gravity.CENTER_VERTICAL);
                edit.setMinimumHeight(UiStyle.dp(ctx, 44));
                edit.setPadding(UiStyle.dp(ctx, 4), 0, UiStyle.dp(ctx, 8), 0);
                edit.setBackground(pressedBackground(p));
                edit.setContentDescription("Rename " + listName);
                TextView name = new TextView(ctx);
                name.setText(listName);
                name.setTypeface(fonts.regular);
                name.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                name.setTextColor(p.foreground);
                name.setSingleLine(true);
                name.setEllipsize(TextUtils.TruncateAt.END);
                edit.addView(name, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                if (sharedStandalone) {
                    NoticasIcons.IconView shIcon = new NoticasIcons.IconView(ctx, "people", 15f, p.muted);
                    edit.addView(shIcon, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 24)));
                }
                edit.setOnClickListener(v -> showRenameListDialog(ctx, host, categoryId, listId, listName, refreshSelf));
                LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                elp.rightMargin = UiStyle.dp(ctx, 8);
                row.addView(edit, elp);

                if (!sharedStandalone) {
                    NoticasIcons.IconView arch = new NoticasIcons.IconView(ctx, "archive", 20f, p.muted);
                    arch.setContentDescription("Archive " + listName);
                    arch.setBackground(pressedBackground(p));
                    arch.setOnClickListener(v -> {
                        try {
                            host.dispatch(new JSONObject()
                                    .put("type", "list.archive")
                                    .put("categoryId", categoryId)
                                    .put("listId", listId));
                            refreshSelf.run();
                        } catch (JSONException ignored) {}
                    });
                    row.addView(arch, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));
                }

                NoticasIcons.IconView del = new NoticasIcons.IconView(ctx, "trash", 20f, p.muted);
                del.setContentDescription("Delete " + listName);
                del.setOnTouchListener((v, ev) -> {
                    int a = ev.getActionMasked();
                    if (a == MotionEvent.ACTION_DOWN) del.setTint(p.danger);
                    else if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) del.setTint(p.muted);
                    return false;
                });
                del.setOnClickListener(v -> {
                    if (catObj != null) host.confirmDeleteList(list, catObj, refreshSelf);
                });
                row.addView(del, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));
            }

            @Override
            public int getItemCount() { return items.size() + (hasArchived ? 1 : 0); }
        };
        rv.setAdapter(adapter);

        ItemTouchHelper ith = new ItemTouchHelper(new ItemTouchHelper.SimpleCallback(
                ItemTouchHelper.UP | ItemTouchHelper.DOWN, 0) {
            private int draggedTo = -1;
            private String draggedId = null;
            private boolean cancelled;

            @Override
            public boolean isLongPressDragEnabled() { return items.size() > 1; }

            @Override
            public int getDragDirs(@NonNull RecyclerView r, @NonNull RecyclerView.ViewHolder vh) {
                return vh.getItemViewType() == ROW_CATEGORY && items.size() > 1 ? super.getDragDirs(r, vh) : 0;
            }

            @Override
            public void onSelectedChanged(RecyclerView.ViewHolder vh, int state) {
                super.onSelectedChanged(vh, state);
                if (state != ItemTouchHelper.ACTION_STATE_DRAG) return;
                cancelled = false;
                cancelManagerDrag = () -> {
                    cancelled = true;
                    long t = android.os.SystemClock.uptimeMillis();
                    android.view.MotionEvent cancel = android.view.MotionEvent.obtain(t, t,
                            android.view.MotionEvent.ACTION_CANCEL, 0, 0, 0);
                    rv.dispatchTouchEvent(cancel);
                    cancel.recycle();
                };
            }

            @Override
            public boolean onMove(@NonNull RecyclerView r, @NonNull RecyclerView.ViewHolder vh, @NonNull RecyclerView.ViewHolder target) {
                int from = vh.getAdapterPosition();
                int to = target.getAdapterPosition();
                if (from < 0 || to < 0 || to >= items.size() || from >= items.size()) return false;
                if (draggedId == null) draggedId = items.get(from).optString("id");
                Collections.swap(items, from, to);
                adapter.notifyItemMoved(from, to);
                draggedTo = to;
                return true;
            }

            @Override
            public void onSwiped(@NonNull RecyclerView.ViewHolder vh, int dir) {}

            @Override
            public void clearView(@NonNull RecyclerView r, @NonNull RecyclerView.ViewHolder vh) {
                super.clearView(r, vh);
                cancelManagerDrag = null;
                if (cancelled) {
                    cancelled = false;
                    draggedId = null;
                    draggedTo = -1;
                    refreshSelf.run();
                    return;
                }
                if (draggedId != null && draggedTo >= 0) {
                    try {
                        JSONObject move = new JSONObject()
                                .put("type", "list.move")
                                .put("id", draggedId)
                                .put("categoryId", categoryId);
                        if (draggedTo == 0) move.put("first", true);
                        else move.put("after", items.get(draggedTo - 1).optString("id"));
                        host.dispatch(move);
                    } catch (JSONException ignored) {}
                }
                draggedId = null;
                draggedTo = -1;
            }
        });
        ith.attachToRecyclerView(rv);
        helperRef[0] = ith;

        rv.setPadding(UiStyle.dp(ctx, 20), 0, UiStyle.dp(ctx, 20), 0);
        rv.setClipToPadding(false);
        wrap.addView(rv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout footer = new LinearLayout(ctx);
        footer.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 15), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
        wrap.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            LinearLayout.LayoutParams rlp = (LinearLayout.LayoutParams) rv.getLayoutParams();
            boolean overflow = rv.computeVerticalScrollRange() + footer.getHeight() > wrap.getHeight();
            boolean weighted = rlp.weight > 0;
            if (overflow != weighted) {
                rlp.height = overflow ? 0 : ViewGroup.LayoutParams.WRAP_CONTENT;
                rlp.weight = overflow ? 1f : 0f;
                rv.post(() -> rv.setLayoutParams(rlp));
            }
        });
        Button newListBtn = new Button(ctx);
        newListBtn.setText("+  New list");
        UiStyle.styleFilledCtaButton(newListBtn, ctx, p, fonts);
        newListBtn.setOnClickListener(v -> showNewListScreen(ctx, host, categoryId, refreshSelf));
        footer.addView(newListBtn, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 44)));
        wrap.addView(footer);

        return wrap;
    }

    private static void showRenameListDialog(
            Context ctx, Host host, String categoryId, String listId, String currentName, Runnable refreshSelf) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        Dialog dlg = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar);
        LinearLayout box = new LinearLayout(ctx);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setBackground(UiStyle.sharpBox(p.background, p.accent, UiStyle.dp(ctx, 2)));
        box.setPadding(UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 16));

        TextView title = new TextView(ctx);
        title.setText("Rename list");
        title.setTypeface(fonts.bold);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        title.setTextColor(p.foreground);
        title.setPadding(0, 0, 0, UiStyle.dp(ctx, 14));
        box.addView(title);

        EditText input = UiStyle.styledInput(ctx, p, fonts, "List name", currentName,
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.setFilters(new InputFilter[]{new InputFilter.LengthFilter(40)});
        input.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        input.setBackground(UiStyle.sharpBox(p.background, p.fieldLine, UiStyle.dp(ctx, 1)));
        input.setImeOptions(EditorInfo.IME_ACTION_DONE);
        box.addView(input, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 48)));

        LinearLayout actions = new LinearLayout(ctx);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setGravity(Gravity.END);
        actions.setPadding(0, UiStyle.dp(ctx, 20), 0, 0);

        Button cancel = new Button(ctx);
        cancel.setText("Cancel");
        UiStyle.styleSecondaryButton(cancel, ctx, p, fonts);
        cancel.setOnClickListener(v -> dlg.dismiss());
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.rightMargin = UiStyle.dp(ctx, 8);
        actions.addView(cancel, clp);

        Runnable save = () -> {
            String next = input.getText().toString().trim();
            if (next.isEmpty()) return;
            if (!next.equals(currentName)) {
                try {
                    host.dispatch(new JSONObject()
                            .put("type", "list.rename")
                            .put("categoryId", categoryId)
                            .put("listId", listId)
                            .put("name", next));
                    refreshSelf.run();
                } catch (JSONException ignored) {}
            }
            dlg.dismiss();
        };

        Button saveBtn = new Button(ctx);
        saveBtn.setText("Save");
        UiStyle.stylePrimaryButton(saveBtn, ctx, p, fonts);
        saveBtn.setOnClickListener(v -> save.run());
        input.setOnEditorActionListener((v, actionId, ev) -> { save.run(); return true; });
        actions.addView(saveBtn);
        box.addView(actions);

        UiStyle.applyExactText(box);
        dlg.setContentView(box);
        Window w = dlg.getWindow();
        if (w != null) {
            w.setBackgroundDrawable(new ColorDrawable(0x00000000));
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE);
            int width = Math.min(ctx.getResources().getDisplayMetrics().widthPixels - UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 400));
            w.setLayout(width, ViewGroup.LayoutParams.WRAP_CONTENT);
        }
        UiStyle.show(dlg);
        input.requestFocus();
        input.setSelection(input.getText().length());
    }

    /** 350dp centered modal for creating or editing a category with live-auto-suggesting 50-icon grid. */
    static void showCategoryEditorDialog(
            Context ctx, Host host, JSONObject existing, Runnable closeParent, Runnable onSaved) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        boolean isEdit = existing != null;

        final String[] selectedIcon = {
                isEdit ? NoticasIcons.resolveCategoryIcon(existing) : NoticasIcons.DEFAULT_CATEGORY_ICON
        };
        final boolean[] userPickedIcon = {isEdit && !existing.optString("icon", "").isEmpty()};

        final String originalName = isEdit ? existing.optString("name", "") : "";
        final Runnable[] closeRef = new Runnable[1];
        Dialog d = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar) {
            // A new category with a name typed asks before it's thrown away (dialogDirty, confirmDiscard).
            @Override
            public void onBackPressed() { if (closeRef[0] != null) closeRef[0].run(); else super.onBackPressed(); }
        };
        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackground(UiStyle.sharpBox(p.background, p.accent, UiStyle.dp(ctx, 2)));

        // .compact-dialog: heading 16/16/12, a body that scrolls (3/16/16), a line, then the actions (12/16).
        TextView title = new TextView(ctx);
        title.setText(isEdit ? "Edit category" : "New category");
        title.setTypeface(fonts.bold);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        title.setTextColor(p.foreground);
        title.setPadding(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 12));
        root.addView(title);

        final int bodyMax = UiStyle.dp(ctx, 390);
        ScrollView bodyScroll = new ScrollView(ctx) {
            @Override
            protected void onMeasure(int widthSpec, int heightSpec) {
                int avail = MeasureSpec.getSize(heightSpec);
                int cap = MeasureSpec.getMode(heightSpec) == MeasureSpec.UNSPECIFIED ? bodyMax : Math.min(bodyMax, avail);
                super.onMeasure(widthSpec, MeasureSpec.makeMeasureSpec(cap, MeasureSpec.AT_MOST));
            }
        };
        bodyScroll.setVerticalScrollBarEnabled(true);
        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 3), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16));
        bodyScroll.addView(body);

        EditText nameInput = new EditText(ctx);
        nameInput.setHint("Category name");
        nameInput.setHintTextColor(p.subtle);
        nameInput.setText(originalName);
        nameInput.setSelectAllOnFocus(true);
        nameInput.setTextColor(p.foreground);
        nameInput.setTypeface(fonts.regular);
        nameInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        nameInput.setSingleLine(true);
        nameInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        nameInput.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_DONE);
        nameInput.setFilters(new InputFilter[]{new InputFilter.LengthFilter(40)});
        nameInput.setBackground(UiStyle.sharpBox(p.background, p.fieldLine, UiStyle.dp(ctx, 1)));
        nameInput.setPadding(UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 12), 0);
        body.addView(nameInput, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 42)));

        TextView iconLabel = new TextView(ctx);
        iconLabel.setText("Icon");
        iconLabel.setTypeface(fonts.regular);
        iconLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        iconLabel.setTextColor(p.muted);
        iconLabel.setPadding(0, UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 6));
        body.addView(iconLabel);

        // .category-icon-grid: as many 40px-or-wider columns as fit, 4px apart, 40px tall, 20px icons.
        GridLayout iconGrid = new GridLayout(ctx);
        int dialogW = Math.min(ctx.getResources().getDisplayMetrics().widthPixels - UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 350));
        int gridW = dialogW - UiStyle.dp(ctx, 32);
        int gap = UiStyle.dp(ctx, 4);
        int cols = Math.max(1, (gridW + gap) / (UiStyle.dp(ctx, 40) + gap));
        int cellW = (gridW - gap * (cols - 1)) / cols;
        iconGrid.setColumnCount(cols);

        final List<FrameLayout> iconCells = new ArrayList<>();
        final Runnable refreshIconGrid = () -> {
            for (int i = 0; i < NoticasIcons.CATEGORY_ICONS.length; i++) {
                String icName = NoticasIcons.CATEGORY_ICONS[i];
                boolean sel = icName.equals(selectedIcon[0]);
                FrameLayout cell = iconCells.get(i);
                cell.setBackground(UiStyle.sharpBox(sel ? p.selection : 0x00000000, sel ? p.accent : 0x00000000, UiStyle.dp(ctx, 1)));
                ((NoticasIcons.IconView) cell.getChildAt(0)).setTint(sel ? p.foreground : p.muted);
            }
        };

        for (int i = 0; i < NoticasIcons.CATEGORY_ICONS.length; i++) {
            String icName = NoticasIcons.CATEGORY_ICONS[i];
            FrameLayout cell = new FrameLayout(ctx);
            NoticasIcons.IconView iv = new NoticasIcons.IconView(ctx, icName, 20f, p.muted);
            cell.addView(iv, new FrameLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), Gravity.CENTER));
            cell.setContentDescription(icName);
            cell.setOnClickListener(v -> {
                if (host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                selectedIcon[0] = icName;
                userPickedIcon[0] = true;
                refreshIconGrid.run();
            });
            GridLayout.LayoutParams glp = new GridLayout.LayoutParams();
            glp.width = cellW;
            glp.height = UiStyle.dp(ctx, 40);
            glp.setMargins(0, i < cols ? 0 : gap, (i % cols) == cols - 1 ? 0 : gap, 0);
            iconGrid.addView(cell, glp);
            iconCells.add(cell);
        }
        refreshIconGrid.run();
        body.addView(iconGrid);

        if (isEdit && BuildConfig.AUTHENTICATED && host.isSignedIn()) {
            boolean isSharedCat = !existing.optString("sharedCategoryId").isEmpty();
            LinearLayout shareRow = new LinearLayout(ctx);
            shareRow.setOrientation(LinearLayout.HORIZONTAL);
            shareRow.setPadding(0, UiStyle.dp(ctx, 14), 0, 0);

            Button shareBtn = new Button(ctx);
            shareBtn.setText(isSharedCat ? "Shared category…" : "Share category…");
            UiStyle.styleSecondaryButton(shareBtn, ctx, p, fonts);
            shareBtn.setOnClickListener(v -> {
                d.dismiss();
                host.openCategorySharing(existing);
            });
            shareRow.addView(shareBtn);

            if (isSharedCat) {
                Button deletedBtn = new Button(ctx);
                deletedBtn.setText("Deleted lists…");
                UiStyle.styleSecondaryButton(deletedBtn, ctx, p, fonts);
                deletedBtn.setOnClickListener(v -> {
                    d.dismiss();
                    host.openCategoryDeletedLists(existing);
                });
                LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                dlp.leftMargin = UiStyle.dp(ctx, 8);
                shareRow.addView(deletedBtn, dlp);
            }
            body.addView(shareRow);
        }

        nameInput.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override
            public void afterTextChanged(Editable s) {
                if (!userPickedIcon[0]) {
                    selectedIcon[0] = NoticasIcons.suggestCategoryIcon(s.toString());
                    refreshIconGrid.run();
                }
            }
        });

        // The body alone gives way when the room is short, so the heading and the actions always show in full.
        root.addView(bodyScroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        root.addView(UiStyle.lineView(ctx, p.selection), new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 1)));

        LinearLayout actions = new LinearLayout(ctx);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        actions.setPadding(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 12));

        Button cancel = new Button(ctx);
        cancel.setText("Cancel");
        UiStyle.styleTextButton(cancel, ctx, p.foreground, fonts);
        cancel.setTypeface(fonts.regular);
        cancel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        cancel.setOnClickListener(v -> d.cancel());
        actions.addView(cancel, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 88), UiStyle.dp(ctx, 44)));

        // .primary-button in a compact dialog: 8% accent, a 1px accent border, bold ink.
        Button save = new Button(ctx);
        save.setText(isEdit ? "Save changes" : "Create");
        save.setAllCaps(false);
        save.setStateListAnimator(null);
        save.setTypeface(fonts.bold);
        save.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        save.setTextColor(p.foreground);
        save.setPadding(UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 12), 0);
        save.setMinWidth(UiStyle.dp(ctx, 88));
        save.setMinimumWidth(UiStyle.dp(ctx, 88));
        save.setBackground(UiStyle.sharpBox(p.accentTint, p.accent, UiStyle.dp(ctx, 1)));
        LinearLayout.LayoutParams svlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 44));
        svlp.leftMargin = UiStyle.dp(ctx, 8);
        save.setOnClickListener(v -> {
            String name = nameInput.getText().toString().trim();
            if (name.isEmpty()) {
                nameInput.setError("Please enter a name.");
                nameInput.requestFocus();
                return;
            }
            try {
                if (isEdit) {
                    String id = existing.optString("id");
                    JSONObject rename = new JSONObject().put("type", "category.rename").put("id", id).put("icon", selectedIcon[0]);
                    if (!name.equals(existing.optString("name"))) rename.put("name", name);
                    host.dispatch(rename);
                } else {
                    host.dispatch(new JSONObject()
                            .put("type", "category.add")
                            .put("name", name)
                            .put("icon", selectedIcon[0]));
                }
            } catch (JSONException ignored) {}
            d.dismiss();
            if (onSaved != null) onSaved.run();
        });
        actions.addView(save, svlp);
        root.addView(actions);
        nameInput.setOnEditorActionListener((v, actionId, ev) -> {
            save.performClick();
            return true;
        });

        // The window fills the screen and the box sits at its top, within the room the status bar and the keyboard
        // leave (applied as padding below), so Cancel and Create stay in view whatever the keyboard's height.
        FrameLayout frame = new FrameLayout(ctx);
        root.setClickable(true);
        frame.addView(root, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP));
        final int edgeGap = UiStyle.dp(ctx, 13);
        frame.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets bars = insets.getInsets(android.view.WindowInsets.Type.systemBars()
                    | android.view.WindowInsets.Type.displayCutout());
            android.graphics.Insets ime = insets.getInsets(android.view.WindowInsets.Type.ime());
            v.setPadding(0, bars.top + edgeGap, 0, Math.max(bars.bottom, ime.bottom) + edgeGap);
            return android.view.WindowInsets.CONSUMED;
        });
        d.setContentView(frame);
        d.setCanceledOnTouchOutside(false);
        Window w = d.getWindow();
        if (w != null) {
            // It sits near the top so the keyboard never covers it (--category-dialog-top).
            w.setLayout(dialogW, ViewGroup.LayoutParams.MATCH_PARENT);
            w.setGravity(Gravity.TOP | Gravity.CENTER_HORIZONTAL);
            w.setDecorFitsSystemWindows(false);
            w.setBackgroundDrawable(new ColorDrawable(0x00000000));
            w.setDimAmount(0.45f);
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE
                    | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
        // Cancel, Back or a tap outside closes it, asking first when a new category's name was typed.
        final boolean[] confirming = {false};
        Runnable tryClose = () -> {
            boolean dirty = !isEdit && !nameInput.getText().toString().equals(originalName);
            if (!dirty) { d.dismiss(); return; }
            if (confirming[0]) return;
            confirming[0] = true;
            Dialog c = UiStyle.showDiscardDialog(ctx, p, fonts, "Discard these changes?",
                    "Your unsaved edits will be lost.", "Keep editing", "Discard", d::dismiss);
            c.setOnDismissListener(x -> confirming[0] = false);
        };
        closeRef[0] = tryClose;
        d.setOnKeyListener((dd, keyCode, ev) -> {
            if (keyCode != android.view.KeyEvent.KEYCODE_BACK) return false;
            if (ev.getAction() == android.view.KeyEvent.ACTION_UP) tryClose.run();
            return true;
        });
        cancel.setOnClickListener(v -> tryClose.run());
        // The window is the screen's height: a tap in it but off the box is a tap outside.
        frame.setOnClickListener(v -> tryClose.run());
        if (w != null) {
            w.getDecorView().setOnTouchListener((v, ev) -> {
                if (ev.getAction() == android.view.MotionEvent.ACTION_OUTSIDE
                        || (ev.getAction() == android.view.MotionEvent.ACTION_DOWN
                        && (ev.getY() < 0 || ev.getY() > v.getHeight() || ev.getX() < 0 || ev.getX() > v.getWidth()))) {
                    tryClose.run();
                    return true;
                }
                return false;
            });
            w.addFlags(WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH);
            w.clearFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL);
        }
        UiStyle.dialogIn(d, root);
        UiStyle.show(d);
        nameInput.requestFocus();
    }

}
