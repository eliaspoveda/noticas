package com.grupico.noticas;

import android.app.Dialog;
import android.content.Context;
import android.graphics.drawable.ColorDrawable;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.PopupWindow;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.recyclerview.widget.ItemTouchHelper;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

/**
 * Anchored Omarchy `.popover-menu` PopupWindows (2dp solid `--accent` border, 0dp corners, 0 elevation,
 * 44dp touch rows) and bottom sheets (`dialog.list-picker` and `.list-reorder`) matching `packages/board/src/`.
 */
final class PopoverMenus {
    private PopoverMenus() {}

    private static boolean isInListTabBar(View view) {
        for (android.view.ViewParent p = view.getParent(); p != null; p = p.getParent()) {
            if (p instanceof ListTabBarView) return true;
        }
        return false;
    }

    private static PopupWindow showAnchored(
            View anchor, View content, int minWidthDp, ThemePalette palette, boolean alignRight) {
        return showAnchored(anchor, content, minWidthDp, palette, alignRight, false, false);
    }

    private static PopupWindow showAnchored(
            View anchor, View content, int minWidthDp, ThemePalette palette, boolean alignRight, boolean keepKeyboard) {
        return showAnchored(anchor, content, minWidthDp, palette, alignRight, keepKeyboard, false);
    }

    /**
     * With {@code keepKeyboard}, the menu leaves the phone's keyboard to the field being typed in: it still takes
     * taps and Back, but does not become the keyboard's target, so a keyboard that is up stays up under it, as the
     * web's menu leaves the focus in the field (image-views.js chooseImageSource).
     */
    private static PopupWindow showAnchored(
            View anchor, View content, int minWidthDp, ThemePalette palette,
            boolean alignRight, boolean keepKeyboard, boolean centerHorizontal) {
        Context ctx = anchor.getContext();
        int screenW = ctx.getResources().getDisplayMetrics().widthPixels;
        int screenH = ctx.getResources().getDisplayMetrics().heightPixels;
        int edgeMargin = UiStyle.dp(ctx, 8);
        int gap = UiStyle.dp(ctx, 6);

        content.setBackground(UiStyle.sharpBox(palette.background, palette.accent, UiStyle.dp(ctx, 2)));
        content.setMinimumWidth(UiStyle.dp(ctx, minWidthDp));

        int maxW = screenW - 2 * edgeMargin;
        // .popover-menu is as wide as its longest row (width:max-content), within the screen less 8px each side.
        // Rows ask to fill their menu, so the natural width comes from measuring without a width limit.
        content.measure(
                View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
                View.MeasureSpec.makeMeasureSpec(screenH - 4 * edgeMargin, View.MeasureSpec.AT_MOST));
        int menuW = Math.max(UiStyle.dp(ctx, minWidthDp), Math.min(content.getMeasuredWidth(), maxW));
        content.measure(
                View.MeasureSpec.makeMeasureSpec(menuW, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(screenH - 4 * edgeMargin, View.MeasureSpec.AT_MOST));
        int menuH = Math.min(content.getMeasuredHeight(), screenH - 4 * edgeMargin);

        int[] loc = new int[2];
        anchor.getLocationInWindow(loc);
        int spaceBelow = screenH - (loc[1] + anchor.getHeight()) - edgeMargin;
        int spaceAbove = loc[1] - edgeMargin;
        boolean flipUp = menuH > spaceBelow && spaceAbove > spaceBelow;

        boolean inTabBar = isInListTabBar(anchor);
        int x = centerHorizontal ? (loc[0] + (anchor.getWidth() - menuW) / 2)
                : alignRight ? (loc[0] + anchor.getWidth() - menuW) : loc[0];
        x = Math.max(edgeMargin, Math.min(x, screenW - menuW - edgeMargin));
        int y = flipUp ? Math.max(edgeMargin, loc[1] - menuH - gap) : (loc[1] + anchor.getHeight() + gap);

        // [aria-expanded="true"]: the button that opened the menu stays lit, its 36px toolbar highlight in --hover,
        // for as long as the menu is open. Wide composite triggers (list tabs, category title + kebab, tablet category
        // tabs) stay full width so the highlight wraps the label and its kebab icon rather than shrinking to a 36dp
        // square. Preserve the anchor's padding so InsetDrawable never widens WRAP_CONTENT tabs.
        final android.graphics.drawable.Drawable anchorBackground = anchor.getBackground();
        final int padL = anchor.getPaddingLeft(), padT = anchor.getPaddingTop(),
                padR = anchor.getPaddingRight(), padB = anchor.getPaddingBottom();
        int lit = UiStyle.dp(ctx, 36);
        boolean fullWidthHighlight = inTabBar || anchor instanceof ViewGroup;
        int insetX = fullWidthHighlight ? 0 : Math.max(0, (anchor.getWidth() - lit) / 2);
        int insetY = Math.max(0, (anchor.getHeight() - lit) / 2);
        anchor.setBackground(new android.graphics.drawable.InsetDrawable(
                new ColorDrawable(palette.card), insetX, insetY, insetX, insetY));
        anchor.setPadding(padL, padT, padR, padB);
        final Runnable unlight = () -> {
            anchor.setBackground(anchorBackground);
            anchor.setPadding(padL, padT, padR, padB);
            // It was let go of mid-press: settle it at rest rather than where its fade stopped.
            if (anchorBackground != null) {
                anchorBackground.setState(anchor.getDrawableState());
                anchorBackground.jumpToCurrentState();
            }
        };
        final float collapsedY = UiStyle.dp(ctx, flipUp ? 4 : -4);
        // Closing folds the menu back toward where it came from, 105ms ease-in (app.js closeMenu).
        PopupWindow pw = new PopupWindow(content, menuW, menuH, true) {
            private boolean closing;

            @Override
            public void dismiss() {
                unlight.run();
                if (closing || !content.isAttachedToWindow()) {
                    super.dismiss();
                    return;
                }
                closing = true;
                content.animate().cancel();
                content.animate().alpha(0f).scaleX(.97f).scaleY(.97f).translationY(collapsedY)
                        .setDuration(105L).setInterpolator(new android.view.animation.PathInterpolator(.42f, 0f, 1f, 1f))
                        .withEndAction(super::dismiss).start();
            }
        };
        pw.setBackgroundDrawable(new ColorDrawable(0x00000000));
        pw.setElevation(0f);
        pw.setOutsideTouchable(true);
        if (keepKeyboard) pw.setInputMethodMode(PopupWindow.INPUT_METHOD_NOT_NEEDED);
        pw.showAtLocation(anchor, Gravity.NO_GRAVITY, x, y);

        // The menu grows out of its trigger's side and edge (transform-origin at the anchor), 165ms --ease.
        float pivotX = centerHorizontal
                ? Math.max(0f, Math.min(menuW, (loc[0] + anchor.getWidth() / 2f) - x))
                : (alignRight ? menuW : 0);
        content.setPivotX(pivotX);
        content.setPivotY(flipUp ? menuH : 0);
        content.setAlpha(0f);
        content.setScaleX(0.97f);
        content.setScaleY(0.97f);
        content.setTranslationY(collapsedY);
        content.animate().alpha(1f).scaleX(1f).scaleY(1f).translationY(0f).setDuration(165L)
                .setInterpolator(new android.view.animation.PathInterpolator(.2f, .8f, .2f, 1f)).start();
        return pw;
    }

    private static LinearLayout menuRow(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts,
            String iconName, float iconSizeDp, String label, int textColor,
            boolean enabled, boolean bold, boolean indentStart, View.OnClickListener onClick) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(UiStyle.dp(ctx, 44));
        int startPad = UiStyle.dp(ctx, indentStart ? 24 : 16);
        row.setPadding(startPad, UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 32), UiStyle.dp(ctx, 8));
        row.setEnabled(enabled);
        row.setAlpha(enabled ? 1f : 0.4f);

        if (iconName != null) {
            NoticasIcons.IconView iv = new NoticasIcons.IconView(ctx, iconName, iconSizeDp, textColor);
            LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(
                    UiStyle.dp(ctx, Math.max(18, iconSizeDp)), UiStyle.dp(ctx, Math.max(18, iconSizeDp)));
            ilp.rightMargin = UiStyle.dp(ctx, 12);
            row.addView(iv, ilp);
        }

        TextView tv = new TextView(ctx);
        tv.setText(label);
        tv.setTypeface(bold ? fonts.semiBold : fonts.regular);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTextColor(textColor);
        tv.setSingleLine(true);
        tv.setEllipsize(TextUtils.TruncateAt.END);
        row.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        if (enabled && onClick != null) {
            row.setOnClickListener(onClick);
        }
        return row;
    }

    private static View menuDivider(Context ctx, ThemePalette p) {
        View d = new View(ctx);
        d.setBackgroundColor(p.selection);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, UiStyle.dp(ctx, 1)));
        lp.setMargins(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 4));
        d.setLayoutParams(lp);
        return d;
    }

    private static TextView menuSectionLabel(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTypeface(fonts.bold);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tv.setTextColor(p.subtle);
        tv.setPadding(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 2));
        return tv;
    }

    private static LinearLayout sortRadioRow(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts,
            String label, boolean selected, View.OnClickListener onClick) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(UiStyle.dp(ctx, 44));
        row.setPadding(UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 28), UiStyle.dp(ctx, 8));

        NoticasIcons.IconView check = new NoticasIcons.IconView(ctx, "check", 16f, p.foreground);
        check.setBaseStrokeWidth(2.2f);
        check.setVisibility(selected ? View.VISIBLE : View.INVISIBLE);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16));
        clp.rightMargin = UiStyle.dp(ctx, 10);
        row.addView(check, clp);

        TextView tv = new TextView(ctx);
        tv.setText(label);
        // .list-sort-menu marks the chosen order with its tick alone, in the same weight as the others.
        tv.setTypeface(fonts.regular);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTextColor(p.foreground);
        row.addView(tv);
        row.setOnClickListener(onClick);
        return row;
    }

    /** Exact List Options Menu (`.list-sort-menu`, Section 1.2a). */
    static void showListOptionsMenu(
            View anchor, JSONObject list, JSONObject board, String currentCategoryId,
            boolean authenticated, String accountId, ThemePalette p, UiStyle.Fonts fonts,
            Runnable onRename, Runnable onShare, Consumer<String> onMoveToCategory,
            Consumer<String> onSort, Runnable onDeleteCompleted,
            Runnable onDeleteList, Runnable onLeaveSharedList, Runnable onArchiveToggle) {
        if (list == null) return;
        Context ctx = anchor.getContext();
        boolean unavailable = !list.optString("unavailable").isEmpty();
        String sharedId = list.optString("sharedId", "");
        boolean isShared = !sharedId.isEmpty();
        JSONObject sh = list.optJSONObject("shared");
        boolean inSharedCategory = sh != null && !sh.optString("category").isEmpty();
        boolean isViewer = sh != null && sh.optBoolean("viewer", false);
        boolean isOwner = !isShared || (sh != null && accountId != null && accountId.equals(sh.optString("owner")));
        String sortOrder = list.optString("sortOrder", "manual");
        if (sortOrder.isEmpty()) sortOrder = "manual";

        int completedCount = 0;
        JSONArray tasks = list.optJSONArray("tasks");
        if (tasks != null) {
            for (int i = 0; i < tasks.length(); i++) {
                JSONObject t = tasks.optJSONObject(i);
                if (t != null && t.optBoolean("done") && !TaskOrder.isNote(t)) completedCount++;
            }
        }

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout col = new LinearLayout(ctx);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8));
        scroll.addView(col);

        final PopupWindow[] holder = new PopupWindow[1];
        Runnable dismiss = () -> { if (holder[0] != null) holder[0].dismiss(); };

        if (!unavailable) {
            col.addView(menuRow(ctx, p, fonts, "edit", 18f, "Rename list", p.foreground, true, false, false, v -> {
                dismiss.run();
                onRename.run();
            }));
        }

        if (onArchiveToggle != null) {
            boolean archivedList = ArchivedCategories.isArchivedList(list);
            col.addView(menuRow(ctx, p, fonts, archivedList ? "unarchive" : "archive", 18f,
                    archivedList ? "Unarchive" : "Archive list",
                    p.foreground, true, false, false, v -> {
                        dismiss.run();
                        onArchiveToggle.run();
                    }));
        }

        if (authenticated && !unavailable) {
            if (inSharedCategory) {
                String catName = "Shared category";
                JSONArray allCats = board != null ? board.optJSONArray("categories") : null;
                if (allCats != null) {
                    for (int i = 0; i < allCats.length(); i++) {
                        JSONObject c = allCats.optJSONObject(i);
                        if (c != null && currentCategoryId.equals(c.optString("id"))) {
                            catName = c.optString("name", catName);
                            break;
                        }
                    }
                }
                col.addView(menuRow(ctx, p, fonts, "people", 18f, "Shared with “" + catName + "”…",
                        p.foreground, true, false, false, v -> {
                            dismiss.run();
                            onShare.run();
                        }));
            } else {
                col.addView(menuRow(ctx, p, fonts, "people", 18f, isShared ? "Sharing…" : "Share list…",
                        p.foreground, true, false, false, v -> {
                            dismiss.run();
                            onShare.run();
                        }));
            }
        }

        JSONArray cats = board != null
                ? ArchivedCategories.destinations(board.optJSONArray("categories"), currentCategoryId) : null;
        if (cats != null && cats.length() > 1) {
            col.addView(menuRow(ctx, p, fonts, "move", 18f, "Move to category",
                    p.foreground, true, false, false, v -> {
                        dismiss.run();
                        showMoveToCategoryPopover(anchor, cats, currentCategoryId, p, fonts, onMoveToCategory);
                    }));
        }

        col.addView(menuDivider(ctx, p));
        col.addView(menuSectionLabel(ctx, p, fonts, "Sort by"));
        col.addView(sortRadioRow(ctx, p, fonts, "My order", "manual".equals(sortOrder), v -> {
            dismiss.run();
            onSort.accept("manual");
        }));
        col.addView(sortRadioRow(ctx, p, fonts, "By name", "name".equals(sortOrder), v -> {
            dismiss.run();
            onSort.accept("name");
        }));
        col.addView(sortRadioRow(ctx, p, fonts, "By reminder", "reminder".equals(sortOrder), v -> {
            dismiss.run();
            onSort.accept("reminder");
        }));

        col.addView(menuDivider(ctx, p));

        if (!unavailable && isOwner) {
            col.addView(menuRow(ctx, p, fonts, "trash", 18f, "Delete completed tasks",
                    p.danger, completedCount > 0, false, false, v -> {
                        dismiss.run();
                        onDeleteCompleted.run();
                    }));
        }

        if (isShared && !inSharedCategory) {
            col.addView(menuRow(ctx, p, fonts, "trash", 18f, isOwner ? "Delete list…" : "Leave list…", p.danger, true, false, false, v -> {
                dismiss.run();
                onLeaveSharedList.run();
            }));
        } else {
            col.addView(menuRow(ctx, p, fonts, "trash", 18f, "Delete list", p.danger, true, false, false, v -> {
                dismiss.run();
                onDeleteList.run();
            }));
        }

        holder[0] = showAnchored(anchor, scroll, 200, p, true, false, true);
    }

    /** Category options menu (`.category-options-menu`), matching web's category dropdown. */
    static void showCategoryOptionsMenu(
            View anchor, JSONObject category, boolean canArchive, boolean authenticated, String accountId,
            String listWidth, ThemePalette p, UiStyle.Fonts fonts,
            Runnable onRename, Runnable onArchiveToggle, Runnable onShare,
            Runnable onDeletedLists, Consumer<String> onListWidth, Runnable onDelete) {
        if (category == null) return;
        Context ctx = anchor.getContext();
        boolean archived = ArchivedCategories.isArchived(category);
        boolean isShared = !category.optString("sharedCategoryId").isEmpty();
        JSONObject sc = category.optJSONObject("sharedCategory");
        boolean isOwner = !isShared || (sc != null && accountId != null && accountId.equals(sc.optString("owner")));

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout col = new LinearLayout(ctx);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8));
        scroll.addView(col);

        final PopupWindow[] holder = new PopupWindow[1];
        Runnable dismiss = () -> { if (holder[0] != null) holder[0].dismiss(); };

        col.addView(menuRow(ctx, p, fonts, "edit", 18f, "Edit category", p.foreground, true, false, false, v -> {
            dismiss.run();
            onRename.run();
        }));

        if (archived || canArchive) {
            col.addView(menuRow(ctx, p, fonts, archived ? "unarchive" : "archive", 18f,
                    archived ? "Unarchive" : "Archive category", p.foreground, true, false, false, v -> {
                        dismiss.run();
                        onArchiveToggle.run();
                    }));
        }

        if (authenticated) {
            col.addView(menuRow(ctx, p, fonts, "people", 18f, isShared ? "Sharing…" : "Share category…",
                    p.foreground, true, false, false, v -> {
                        dismiss.run();
                        onShare.run();
                    }));
            if (isShared) {
                col.addView(menuRow(ctx, p, fonts, "trash", 18f, "Recently deleted lists…",
                        p.foreground, true, false, false, v -> {
                            dismiss.run();
                            onDeletedLists.run();
                        }));
            }
        }

        if (onListWidth != null) {
            col.addView(menuDivider(ctx, p));
            col.addView(menuSectionLabel(ctx, p, fonts, "List width"));
            boolean wide = "wide".equals(listWidth);
            col.addView(sortRadioRow(ctx, p, fonts, "Standard", !wide, v -> {
                dismiss.run();
                onListWidth.accept("standard");
            }));
            col.addView(sortRadioRow(ctx, p, fonts, "Wide", wide, v -> {
                dismiss.run();
                onListWidth.accept("wide");
            }));
        }

        col.addView(menuDivider(ctx, p));
        col.addView(menuRow(ctx, p, fonts, "trash", 18f, isShared && !isOwner ? "Leave category…" : "Delete category", p.danger, true, false, false, v -> {
            dismiss.run();
            onDelete.run();
        }));

        holder[0] = showAnchored(anchor, scroll, 220, p, false);
    }

    private static void showMoveToCategoryPopover(
            View anchor, JSONArray cats, String currentCatId,
            ThemePalette p, UiStyle.Fonts fonts, Consumer<String> onMoveToCategory) {
        Context ctx = anchor.getContext();
        ScrollView scroll = new ScrollView(ctx);
        LinearLayout col = new LinearLayout(ctx);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8));
        scroll.addView(col);

        final PopupWindow[] holder = new PopupWindow[1];
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            if (c == null) continue;
            String cid = c.optString("id");
            if (cid.equals(currentCatId)) continue;
            col.addView(menuRow(ctx, p, fonts, NoticasIcons.resolveCategoryIcon(c), 18f,
                    c.optString("name", "Category"), p.foreground, true, true, false, v -> {
                        if (holder[0] != null) holder[0].dismiss();
                        onMoveToCategory.accept(cid);
                    }));
        }
        holder[0] = showAnchored(anchor, scroll, 180, p, true);
    }

    /** The web's share-accept menu: "Add to category" over every category, the open one ticked. */
    static void showAcceptToMenu(
            View anchor, JSONArray cats, String currentCatId,
            ThemePalette p, UiStyle.Fonts fonts, Consumer<String> onPick) {
        Context ctx = anchor.getContext();
        ScrollView scroll = new ScrollView(ctx);
        LinearLayout col = new LinearLayout(ctx);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8));
        scroll.addView(col);
        col.addView(menuSectionLabel(ctx, p, fonts, "Add to category"));
        final PopupWindow[] holder = new PopupWindow[1];
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            if (c == null) continue;
            String cid = c.optString("id");
            boolean full = c.optJSONArray("lists") != null && c.optJSONArray("lists").length() >= 30;
            LinearLayout row = menuRow(ctx, p, fonts, NoticasIcons.resolveCategoryIcon(c), 18f,
                    c.optString("name", "Category"), cid.equals(currentCatId) ? p.accentText : p.foreground, true, true, false, v -> {
                        if (holder[0] != null) holder[0].dismiss();
                        onPick.accept(cid);
                    });
            if (full) { row.setEnabled(false); row.setAlpha(.5f); row.setOnClickListener(null); }
            col.addView(row);
        }
        holder[0] = showAnchored(anchor, scroll, 200, p, true, false, true);
    }

    /** Category `⋯` overflow menu anchored above `#category-bar-more` (Section 1.2c). */
    static void showCategoryOverflowMenu(
            View anchor, List<JSONObject> hiddenCategories, ThemePalette p, UiStyle.Fonts fonts,
            long nowMs, Consumer<String> onSelectCategory, Runnable onManageCategories,
            int archivedCount, Runnable onArchived) {
        Context ctx = anchor.getContext();
        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);

        final PopupWindow[] holder = new PopupWindow[1];
        boolean hasHidden = hiddenCategories != null && !hiddenCategories.isEmpty();
        LinearLayout header = new LinearLayout(ctx);
        header.setOrientation(LinearLayout.VERTICAL);
        header.setPadding(0, UiStyle.dp(ctx, 8), 0, hasHidden ? 0 : UiStyle.dp(ctx, 8));
        header.addView(menuRow(ctx, p, fonts, "edit", 17f, "Manage categories",
                p.foreground, true, false, false, v -> {
                    if (holder[0] != null) holder[0].dismiss();
                    onManageCategories.run();
                }));
        // Archived categories are a tap away from the bar's More menu, as from the web's sidebar.
        if (archivedCount > 0) {
            header.addView(menuRow(ctx, p, fonts, "archive", 17f, "Archived",
                    p.foreground, true, false, false, v -> {
                        if (holder[0] != null) holder[0].dismiss();
                        onArchived.run();
                    }));
        }
        root.addView(header);

        if (hasHidden) {
            root.addView(menuDivider(ctx, p));
            ScrollView scroll = new ScrollView(ctx);
            LinearLayout listCol = new LinearLayout(ctx);
            listCol.setOrientation(LinearLayout.VERTICAL);
            listCol.setPadding(0, 0, 0, UiStyle.dp(ctx, 8));
            scroll.addView(listCol);

            for (JSONObject c : hiddenCategories) {
                String cid = c.optString("id");
                String label = c.optString("name", "Category");
                boolean overdue = ReminderFormatter.categoryHasOverdue(c, nowMs);
                LinearLayout row = menuRow(ctx, p, fonts, NoticasIcons.resolveCategoryIcon(c), 18f,
                        label, p.foreground, true, true, false, v -> {
                            if (holder[0] != null) holder[0].dismiss();
                            onSelectCategory.accept(cid);
                        });
                if (overdue) {
                    View dot = new View(ctx);
                    dot.setBackgroundColor(p.danger);
                    LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 6));
                    dlp.leftMargin = UiStyle.dp(ctx, 8);
                    row.addView(dot, dlp);
                }
                listCol.addView(row);
            }
            root.addView(scroll, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        }

        holder[0] = showAnchored(anchor, root, 180, p, true);
    }

    /** Add-image source popover menu (`.image-source-menu`, Section 1.2d): Take photo / Choose images. */
    static void showImageSourceMenu(
            View anchor, ThemePalette p, UiStyle.Fonts fonts,
            Runnable onTakePhoto, Runnable onChooseImages) {
        Context ctx = anchor.getContext();
        LinearLayout col = new LinearLayout(ctx);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8));

        final PopupWindow[] holder = new PopupWindow[1];
        col.addView(menuRow(ctx, p, fonts, "camera", 20f, "Take photo", p.foreground, true, false, false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            onTakePhoto.run();
        }));
        col.addView(menuRow(ctx, p, fonts, "image", 20f, "Choose images", p.foreground, true, false, false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            onChooseImages.run();
        }));
        // Opened while a task or note is typed, it keeps the keyboard up for the typing to go on.
        holder[0] = showAnchored(anchor, col, 180, p, true, true);
    }

    /** 1-item `⋮` delete menu inside `#task-screen` and `#note-screen` (Section 1.2b). */
    /** A task's or a note's menu: add or remove its checkbox, or delete it. {@code onReminderDone}, null for none, marks a note's due reminder done. */
    static void showItemMenu(
            View anchor, boolean note, Runnable onReminderDone, ThemePalette p, UiStyle.Fonts fonts, Runnable onTurn, Runnable onDelete) {
        Context ctx = anchor.getContext();
        LinearLayout col = new LinearLayout(ctx);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8));

        final PopupWindow[] holder = new PopupWindow[1];
        if (onReminderDone != null) {
            col.addView(menuRow(ctx, p, fonts, "check", 20f, "Reminder done", p.foreground, true, false, false, v -> {
                if (holder[0] != null) holder[0].dismiss();
                onReminderDone.run();
            }));
        }
        col.addView(menuRow(ctx, p, fonts, "checkbox", 20f,
                note ? "Add checkbox" : "Remove checkbox", p.foreground, true, false, false, v -> {
                    if (holder[0] != null) holder[0].dismiss();
                    onTurn.run();
                }));
        col.addView(menuRow(ctx, p, fonts, "trash", 20f, note ? "Delete note" : "Delete task", p.danger, true, false, false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            onDelete.run();
        }));
        holder[0] = showAnchored(anchor, col, 190, p, true);
    }

    /** Bottom destination list picker sheet (`dialog.list-picker`, Section 6.3): `"Add to"` or `"Move to"`. */
    static void showListPickerSheet(
            Context ctx, String title, JSONObject board, String currentListId,
            ThemePalette p, UiStyle.Fonts fonts, BiConsumer<String, JSONObject> onPicked) {
        if (board == null) return;
        JSONArray all = board.optJSONArray("categories");
        if (all == null) return;
        // An archived category isn't offered, unless the item is already in it.
        String keepId = null;
        for (int i = 0; keepId == null && currentListId != null && i < all.length(); i++) {
            JSONObject c = all.optJSONObject(i);
            JSONArray ls = c != null ? c.optJSONArray("lists") : null;
            for (int j = 0; ls != null && j < ls.length(); j++) {
                if (currentListId.equals(ls.optJSONObject(j).optString("id"))) { keepId = c.optString("id"); break; }
            }
        }
        JSONArray cats = ArchivedCategories.destinations(all, keepId);

        Dialog d = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar);
        LinearLayout sheet = new LinearLayout(ctx);
        sheet.setOrientation(LinearLayout.VERTICAL);
        sheet.setBackgroundColor(p.background);
        sheet.setPadding(0, 0, 0, UiStyle.dp(ctx, 20));

        TextView hdr = new TextView(ctx);
        hdr.setText(title);
        hdr.setTypeface(fonts.bold);
        hdr.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        hdr.setTextColor(p.foreground);
        // .list-picker h2: 28/24/12 padding, 17px.
        hdr.setPadding(UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 28), UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 12));
        sheet.addView(hdr);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(UiStyle.dp(ctx, 10), 0, UiStyle.dp(ctx, 10), 0);
        scroll.addView(body);

        int catsWithLists = 0;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            JSONArray ls = ArchivedCategories.destinationLists(c, currentListId);
            if (ls.length() > 0) catsWithLists++;
        }

        boolean firstGroup = true;
        View[] currentRow = new View[1];
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            JSONArray ls = ArchivedCategories.destinationLists(c, currentListId);
            if (ls.length() == 0) continue;
            final String catName = c.optString("name", "Category");

            if (catsWithLists > 1) {
                LinearLayout chRow = new LinearLayout(ctx);
                chRow.setOrientation(LinearLayout.HORIZONTAL);
                chRow.setGravity(Gravity.CENTER_VERTICAL);
                chRow.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, firstGroup ? 4 : 18), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 4));
                NoticasIcons.IconView catIcon = new NoticasIcons.IconView(
                        ctx, NoticasIcons.resolveCategoryIcon(c), 14f, p.accentText);
                LinearLayout.LayoutParams cilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 14));
                cilp.rightMargin = UiStyle.dp(ctx, 8);
                chRow.addView(catIcon, cilp);
                TextView ch = new TextView(ctx);
                ch.setText(catName);
                ch.setTypeface(fonts.bold);
                ch.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                ch.setTextColor(p.accentText);
                chRow.addView(ch);
                body.addView(chRow);
            }
            firstGroup = false;

            for (int j = 0; j < ls.length(); j++) {
                JSONObject l = ls.optJSONObject(j);
                if (l == null) continue;
                String lid = l.optString("id");
                boolean isCurrent = lid.equals(currentListId);

                LinearLayout row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setMinimumHeight(UiStyle.dp(ctx, 52));
                row.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10));

                NoticasIcons.IconView check = new NoticasIcons.IconView(ctx, "check", 20f, p.foreground);
                check.setBaseStrokeWidth(2.2f);
                check.setVisibility(isCurrent ? View.VISIBLE : View.INVISIBLE);
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
                clp.rightMargin = UiStyle.dp(ctx, 16);
                row.addView(check, clp);

                TextView lname = new TextView(ctx);
                lname.setText(l.optString("name", "List"));
                lname.setTypeface(isCurrent ? fonts.semiBold : fonts.regular);
                lname.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                lname.setTextColor(p.foreground);
                row.addView(lname, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

                row.setOnClickListener(v -> {
                    d.dismiss();
                    onPicked.accept(catName, l);
                });
                body.addView(row);
                if (isCurrent) currentRow[0] = row;
            }
        }

        int maxScrollH = (int) (ctx.getResources().getDisplayMetrics().heightPixels * 0.65f);
        sheet.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        d.setContentView(sheet);

        Window w = d.getWindow();
        if (w != null) {
            w.setGravity(Gravity.BOTTOM);
            w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            w.setBackgroundDrawable(new ColorDrawable(0x00000000));
            w.setDimAmount(0.44f);
            scroll.getLayoutParams().height = ViewGroup.LayoutParams.WRAP_CONTENT;
            sheet.post(() -> {
                if (scroll.getHeight() > maxScrollH) {
                    scroll.getLayoutParams().height = maxScrollH;
                    scroll.requestLayout();
                }
            });
            // The order stays as it is; the current list starts in the middle of the sheet where the list allows,
            // once the sheet has its final height.
            if (currentRow[0] != null) scroll.addOnLayoutChangeListener(new View.OnLayoutChangeListener() {
                @Override
                public void onLayoutChange(View v, int l, int t, int r, int b, int ol, int ot, int or, int ob) {
                    if (scroll.getHeight() > maxScrollH) return;
                    scroll.removeOnLayoutChangeListener(this);
                    View row = currentRow[0];
                    int rowCenter = body.getTop() + row.getTop() + row.getHeight() / 2;
                    scroll.post(() -> scroll.scrollTo(0, Math.max(0, rowCenter - scroll.getHeight() / 2)));
                }
            });
        }
        // It rises from the bottom edge, 200ms --ease (task-list-picker-in).
        if (w != null) w.setWindowAnimations(0);
        sheet.setTranslationY(ctx.getResources().getDisplayMetrics().heightPixels);
        UiStyle.show(d);
        sheet.post(() -> {
            sheet.setTranslationY(sheet.getHeight());
            sheet.animate().translationY(0).setDuration(200)
                    .setInterpolator(new android.view.animation.PathInterpolator(.2f, .8f, .2f, 1f)).start();
        });
    }

    /** Bottom drag-to-reorder lists sheet (`.list-reorder`, Section 6.4). */
    static void showListReorderSheet(
            Context ctx, JSONObject activeCategory, ThemePalette p, UiStyle.Fonts fonts,
            boolean haptics, Consumer<JSONObject> dispatch) {
        if (activeCategory == null) return;
        JSONArray listsArr = activeCategory.optJSONArray("lists");
        if (listsArr == null || listsArr.length() < 2) return;
        String catId = activeCategory.optString("id");

        List<JSONObject> items = new ArrayList<>();
        for (int i = 0; i < listsArr.length(); i++) {
            JSONObject l = listsArr.optJSONObject(i);
            if (l != null) items.add(l);
        }

        Dialog d = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar);
        LinearLayout sheet = new LinearLayout(ctx);
        sheet.setOrientation(LinearLayout.VERTICAL);
        sheet.setBackgroundColor(p.card);
        sheet.setPadding(0, UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 20));

        LinearLayout hdr = new LinearLayout(ctx);
        hdr.setOrientation(LinearLayout.HORIZONTAL);
        hdr.setGravity(Gravity.CENTER_VERTICAL);
        hdr.setPadding(UiStyle.dp(ctx, 24), 0, UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 8));

        TextView title = new TextView(ctx);
        title.setText("Reorder lists");
        title.setTypeface(fonts.medium);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        title.setTextColor(p.muted);
        hdr.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        NoticasIcons.IconView closeBtn = new NoticasIcons.IconView(ctx, "close", 20f, p.muted);
        closeBtn.setContentDescription("Close");
        closeBtn.setOnClickListener(v -> d.dismiss());
        hdr.addView(closeBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));
        sheet.addView(hdr);

        RecyclerView rv = new RecyclerView(ctx);
        rv.setLayoutManager(new LinearLayoutManager(ctx));
        rv.setPadding(UiStyle.dp(ctx, 16), 0, UiStyle.dp(ctx, 16), 0);

        final ItemTouchHelper[] touchHelperRef = new ItemTouchHelper[1];
        RecyclerView.Adapter<RecyclerView.ViewHolder> adapter = new RecyclerView.Adapter<RecyclerView.ViewHolder>() {
            @NonNull
            @Override
            public RecyclerView.ViewHolder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
                LinearLayout row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setMinimumHeight(UiStyle.dp(ctx, 48));
                row.setPadding(UiStyle.dp(ctx, 8), 0, 0, 0);
                row.setLayoutParams(new RecyclerView.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                TextView tv = new TextView(ctx);
                tv.setTypeface(fonts.regular);
                tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                tv.setTextColor(p.foreground);
                row.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

                NoticasIcons.IconView grip = new NoticasIcons.IconView(ctx, "grip", 20f, p.muted);
                row.addView(grip, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48)));
                return new RecyclerView.ViewHolder(row) {};
            }

            @Override
            public void onBindViewHolder(@NonNull RecyclerView.ViewHolder h, int position) {
                LinearLayout row = (LinearLayout) h.itemView;
                ((TextView) row.getChildAt(0)).setText(items.get(position).optString("name", "List"));
                row.getChildAt(1).setOnTouchListener((v, ev) -> {
                    if (ev.getActionMasked() == android.view.MotionEvent.ACTION_DOWN && touchHelperRef[0] != null) {
                        touchHelperRef[0].startDrag(h);
                        return true;
                    }
                    return false;
                });
            }

            @Override public int getItemCount() { return items.size(); }
        };
        rv.setAdapter(adapter);

        touchHelperRef[0] = new ItemTouchHelper(new ItemTouchHelper.SimpleCallback(
                ItemTouchHelper.UP | ItemTouchHelper.DOWN, 0) {
            private int dragFrom = -1, dragTo = -1;

            @Override
            public void onSelectedChanged(RecyclerView.ViewHolder vh, int state) {
                super.onSelectedChanged(vh, state);
                if (state == ItemTouchHelper.ACTION_STATE_DRAG && vh != null) {
                    if (haptics) vh.itemView.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
                    vh.itemView.setBackground(UiStyle.sharpBox(p.background, p.accent, UiStyle.dp(ctx, 2)));
                }
            }

            @Override
            public boolean onMove(@NonNull RecyclerView r, @NonNull RecyclerView.ViewHolder s, @NonNull RecyclerView.ViewHolder t) {
                int from = s.getAdapterPosition(), to = t.getAdapterPosition();
                if (from < 0 || to < 0) return false;
                if (dragFrom == -1) dragFrom = from;
                dragTo = to;
                Collections.swap(items, from, to);
                adapter.notifyItemMoved(from, to);
                return true;
            }

            @Override public void onSwiped(@NonNull RecyclerView.ViewHolder vh, int dir) {}

            @Override
            public void clearView(@NonNull RecyclerView r, @NonNull RecyclerView.ViewHolder vh) {
                super.clearView(r, vh);
                vh.itemView.setBackground(null);
                if (dragFrom != -1 && dragTo != -1 && dragFrom != dragTo) {
                    JSONObject moved = items.get(dragTo);
                    try {
                        JSONObject act = new JSONObject()
                                .put("type", "list.move")
                                .put("id", moved.optString("id"))
                                .put("categoryId", catId);
                        if (dragTo == 0) act.put("first", true);
                        else act.put("after", items.get(dragTo - 1).optString("id"));
                        dispatch.accept(act);
                    } catch (JSONException ignored) {}
                }
                dragFrom = -1;
                dragTo = -1;
            }
        });
        touchHelperRef[0].attachToRecyclerView(rv);

        sheet.addView(rv, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        d.setContentView(sheet);

        Window w = d.getWindow();
        if (w != null) {
            w.setGravity(Gravity.BOTTOM);
            w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            w.setBackgroundDrawable(new ColorDrawable(0x00000000));
            w.setDimAmount(0.44f);
        }
        UiStyle.show(d);
    }
}
