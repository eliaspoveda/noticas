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
import static com.grupico.noticas.CategoryAndListManagerScreens.*;

final class SearchScreen {
    private SearchScreen() {}

    static void showSearchScreen(Context ctx, Host host) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        Dialog dlg = UiStyle.createTranslucentFullScreenDialog(ctx, p.page, WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        Window w = dlg.getWindow();
        if (w != null) w.setWindowAnimations(0);

        // #task-search-screen: 12px gutter, 8px above, a 44×52 back arrow, 4px gap, and a borderless 52px field led by the search icon.
        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(p.page);
        int topGap = UiStyle.dp(ctx, 8);
        root.setPadding(0, topGap, 0, 0);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets bars = insets.getInsets(
                    android.view.WindowInsets.Type.systemBars() | android.view.WindowInsets.Type.displayCutout());
            android.graphics.Insets ime = insets.getInsets(android.view.WindowInsets.Type.ime());
            v.setPadding(bars.left, bars.top + topGap, bars.right, Math.max(bars.bottom, ime.bottom));
            return android.view.WindowInsets.CONSUMED;
        });

        LinearLayout header = new LinearLayout(ctx);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(UiStyle.dp(ctx, 4), 0, UiStyle.dp(ctx, 12), 0);

        final Runnable[] close = new Runnable[1];

        NoticasIcons.IconView backBtn = new NoticasIcons.IconView(ctx, "back", 22f, p.muted);
        backBtn.setContentDescription("Back");
        backBtn.setBackground(UiStyle.pressedToolbarSquare(ctx, p));
        backBtn.setOnClickListener(v -> {
            if (host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            close[0].run();
        });
        header.addView(backBtn, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 52)));

        FrameLayout inputWrap = new FrameLayout(ctx);
        inputWrap.setBackground(UiStyle.controlBox(ctx, p, p.surface, 0, 0f));
        EditText queryInput = new EditText(ctx);
        queryInput.setHint("Search tasks and notes");
        queryInput.setHintTextColor(p.subtle);
        queryInput.setTextColor(p.foreground);
        queryInput.setTypeface(fonts.regular);
        queryInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        queryInput.setBackground(null);
        queryInput.setSingleLine(true);
        queryInput.setFilters(new InputFilter[]{new InputFilter.LengthFilter(10000)});
        queryInput.setImeOptions(EditorInfo.IME_ACTION_GO);
        queryInput.setPadding(UiStyle.dp(ctx, 48), 0, UiStyle.dp(ctx, 48), 0);
        inputWrap.addView(queryInput, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 52)));

        NoticasIcons.IconView fieldIcon = new NoticasIcons.IconView(ctx, "search", 20f, p.quietIcon);
        fieldIcon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        inputWrap.addView(fieldIcon, new FrameLayout.LayoutParams(
                UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 52), Gravity.START | Gravity.CENTER_VERTICAL));

        NoticasIcons.IconView clearBtn = new NoticasIcons.IconView(ctx, "close", 20f, p.muted);
        clearBtn.setContentDescription("Clear");
        clearBtn.setBackground(UiStyle.pressedToolbarSquare(ctx, p));
        clearBtn.setVisibility(View.GONE);
        clearBtn.setOnClickListener(v -> queryInput.setText(""));
        inputWrap.addView(clearBtn, new FrameLayout.LayoutParams(
                UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 52), Gravity.END | Gravity.CENTER_VERTICAL));

        LinearLayout.LayoutParams iwlp = new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 52), 1f);
        iwlp.leftMargin = UiStyle.dp(ctx, 4);
        header.addView(inputWrap, iwlp);
        root.addView(header);

        JSONObject initialBoard = host.currentBoard();
        JSONArray initialCats = initialBoard != null ? initialBoard.optJSONArray("categories") : null;
        String selectedCatId = initialBoard != null ? initialBoard.optString("selectedId", "") : "";
        JSONObject currentCat = null;
        if (initialCats != null && initialCats.length() > 1 && !selectedCatId.isEmpty()) {
            for (int i = 0; i < initialCats.length(); i++) {
                JSONObject c = initialCats.optJSONObject(i);
                if (c != null && selectedCatId.equals(c.optString("id"))) {
                    currentCat = c;
                    break;
                }
            }
        }
        final String currentCategoryId = currentCat != null ? currentCat.optString("id", "") : "";
        final boolean[] scopedToCategory = {false};

        final Runnable[] renderRef = new Runnable[1];
        final android.os.Handler searchHandler = new android.os.Handler(android.os.Looper.getMainLooper());
        final Runnable debouncedSearch = () -> renderRef[0].run();

        if (currentCat != null) {
            LinearLayout scopeSection = new LinearLayout(ctx);
            scopeSection.setOrientation(LinearLayout.VERTICAL);
            scopeSection.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12));

            WrapRow scopeBar = new WrapRow(ctx, UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 8));

            TextView allBtn = new TextView(ctx);
            allBtn.setText("All categories");
            allBtn.setTypeface(fonts.medium);
            allBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            allBtn.setSingleLine(true);
            allBtn.setGravity(Gravity.CENTER);
            allBtn.setMinHeight(UiStyle.dp(ctx, 40));
            allBtn.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 4));

            LinearLayout catBtn = new LinearLayout(ctx);
            catBtn.setOrientation(LinearLayout.HORIZONTAL);
            catBtn.setGravity(Gravity.CENTER_VERTICAL);
            catBtn.setMinimumHeight(UiStyle.dp(ctx, 40));
            catBtn.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 4));

            NoticasIcons.IconView catIcon = new NoticasIcons.IconView(
                    ctx, NoticasIcons.resolveCategoryIcon(currentCat), 15f, p.muted);
            LinearLayout.LayoutParams cilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 15), UiStyle.dp(ctx, 15));
            cilp.rightMargin = UiStyle.dp(ctx, 6);
            catBtn.addView(catIcon, cilp);

            TextView catLabel = new TextView(ctx);
            catLabel.setText(currentCat.optString("name", ""));
            catLabel.setTypeface(fonts.medium);
            catLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            catLabel.setSingleLine(true);
            catLabel.setEllipsize(TextUtils.TruncateAt.END);
            catBtn.addView(catLabel, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

            Runnable updateScopeUi = () -> {
                boolean scoped = scopedToCategory[0];
                int strokePx = Math.max(1, UiStyle.dp(ctx, 1));
                float chipR = UiStyle.dp(ctx, p.surfaceStyle.radiusControlDp);
                allBtn.setBackground(UiStyle.surfaceBox(
                        scoped ? 0x00000000 : p.selection, 0, scoped ? p.selection : p.line, strokePx, chipR));
                allBtn.setTextColor(scoped ? p.muted : p.foreground);
                allBtn.setSelected(!scoped);

                catBtn.setBackground(UiStyle.surfaceBox(
                        scoped ? p.selection : 0x00000000, 0, scoped ? p.line : p.selection, strokePx, chipR));
                catLabel.setTextColor(scoped ? p.foreground : p.muted);
                catIcon.setTint(scoped ? p.foreground : p.muted);
                catBtn.setSelected(scoped);
            };
            updateScopeUi.run();

            allBtn.setOnClickListener(v -> {
                if (!scopedToCategory[0]) return;
                scopedToCategory[0] = false;
                updateScopeUi.run();
                searchHandler.removeCallbacks(debouncedSearch);
                renderRef[0].run();
            });
            catBtn.setOnClickListener(v -> {
                if (scopedToCategory[0]) return;
                scopedToCategory[0] = true;
                updateScopeUi.run();
                searchHandler.removeCallbacks(debouncedSearch);
                renderRef[0].run();
            });

            scopeBar.addView(allBtn, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            scopeBar.addView(catBtn, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            scopeSection.addView(scopeBar);
            root.addView(scopeSection);
            root.addView(divider(ctx, p.selection));
        }

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout content = new LinearLayout(ctx);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(0, 0, 0, UiStyle.dp(ctx, 8));
        scroll.addView(content);
        root.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // The query kept on close, as the web keeps it: only one that found something.
        final String[] matchedQuery = {null};
        final JSONObject[] firstResult = {null};
        final int[] searchGen = {0};
        final java.util.concurrent.ExecutorService searchPool = java.util.concurrent.Executors.newSingleThreadExecutor(r -> {
            Thread t = new Thread(r, "noticas-search");
            t.setDaemon(true);
            return t;
        });
        final boolean[] closing = {false};
        java.util.function.Consumer<JSONObject> open = r -> {
            if (closing[0]) return;
            closing[0] = true;
            android.view.inputmethod.InputMethodManager imm =
                    (android.view.inputmethod.InputMethodManager) ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.hideSoftInputFromWindow(queryInput.getWindowToken(), 0);
            queryInput.clearFocus();
            dlg.dismiss();
            host.jumpToItem(r.optString("categoryId"), r.optString("listId"), r.optString("taskId"), r.optBoolean("isNote"));
        };
        renderRef[0] = () -> {
            String q = queryInput.getText().toString().trim();
            clearBtn.setVisibility(q.isEmpty() ? View.GONE : View.VISIBLE);
            matchedQuery[0] = null;
            firstResult[0] = null;

            if (q.isEmpty()) {
                content.removeAllViews();
                List<String> recents = host.recentSearches();
                if (recents.isEmpty()) return;
                // .search-history-head: what the rows are, with Clear all beside it.
                LinearLayout head = new LinearLayout(ctx);
                head.setOrientation(LinearLayout.HORIZONTAL);
                head.setGravity(Gravity.CENTER_VERTICAL);
                head.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 8), 0);
                TextView headLabel = new TextView(ctx);
                headLabel.setText("Recent searches");
                headLabel.setTypeface(fonts.semiBold);
                headLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                headLabel.setTextColor(p.muted);
                head.addView(headLabel, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                TextView clearAll = new TextView(ctx);
                clearAll.setText("Clear all");
                clearAll.setContentDescription("Clear all recent searches");
                clearAll.setTypeface(fonts.medium);
                clearAll.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                clearAll.setTextColor(p.muted);
                clearAll.setGravity(Gravity.CENTER);
                clearAll.setMinHeight(UiStyle.dp(ctx, 40));
                clearAll.setPadding(UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8), 0);
                clearAll.setBackground(pressedBackground(ctx, p));
                clearAll.setOnClickListener(v -> {
                    host.clearRecentSearches();
                    renderRef[0].run();
                });
                head.addView(clearAll);
                content.addView(head);
                // .search-history-row: a clock and the query, and a 44px remove button.
                for (int i = 0; i < recents.size(); i++) {
                    String rec = recents.get(i);
                    LinearLayout row = new LinearLayout(ctx);
                    row.setOrientation(LinearLayout.HORIZONTAL);
                    row.setGravity(Gravity.CENTER_VERTICAL);
                    row.setPadding(0, 0, UiStyle.dp(ctx, 4), 0);
                    LinearLayout use = new LinearLayout(ctx);
                    use.setOrientation(LinearLayout.HORIZONTAL);
                    use.setGravity(Gravity.CENTER_VERTICAL);
                    use.setMinimumHeight(UiStyle.dp(ctx, 44));
                    use.setPadding(UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 6), 0);
                    use.setBackground(pressedBackground(ctx, p));
                    NoticasIcons.IconView clock = new NoticasIcons.IconView(ctx, "clock", 16f, p.quietIcon);
                    clock.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
                    LinearLayout.LayoutParams cklp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16));
                    cklp.rightMargin = UiStyle.dp(ctx, 16);
                    use.addView(clock, cklp);
                    TextView tv = new TextView(ctx);
                    tv.setText(rec);
                    tv.setTypeface(fonts.regular);
                    tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                    tv.setTextColor(p.foreground);
                    tv.setSingleLine(true);
                    tv.setEllipsize(TextUtils.TruncateAt.END);
                    use.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                    use.setOnClickListener(v -> {
                        queryInput.setText(rec);
                        queryInput.setSelection(rec.length());
                    });
                    LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                    tlp.rightMargin = UiStyle.dp(ctx, 4);
                    row.addView(use, tlp);
                    NoticasIcons.IconView rm = new NoticasIcons.IconView(ctx, "close", 16f, p.muted);
                    rm.setContentDescription("Remove recent search");
                    rm.setBackground(pressedBackground(ctx, p));
                    rm.setOnClickListener(v -> {
                        host.removeRecentSearch(rec);
                        renderRef[0].run();
                    });
                    row.addView(rm, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));
                    content.addView(row);
                }
                return;
            }

            if (q.codePointCount(0, q.length()) < 2) {
                searchGen[0]++;
                content.removeAllViews();
                return;
            }

            if (closing[0] || !dlg.isShowing() || searchPool.isShutdown()) return;
            final int gen = ++searchGen[0];
            final boolean restrictToCategory = scopedToCategory[0] && !currentCategoryId.isEmpty();
            try {
            searchPool.execute(() -> {
                JSONArray rawResults = host.searchSync(q);
                JSONArray results;
                if (restrictToCategory && rawResults != null) {
                    results = new JSONArray();
                    for (int i = 0; i < rawResults.length(); i++) {
                        JSONObject r = rawResults.optJSONObject(i);
                        if (r != null && currentCategoryId.equals(r.optString("categoryId"))) {
                            results.put(r);
                        }
                    }
                } else {
                    results = rawResults;
                }
                searchHandler.post(() -> {
                    if (gen != searchGen[0] || !dlg.isShowing()) return;
                    content.removeAllViews();
                    if (results == null || results.length() == 0) {
                        TextView empty = new TextView(ctx);
                        empty.setText("Nothing matches.");
                        empty.setTypeface(fonts.regular);
                        empty.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                        UiStyle.cssLines(empty, 13 * 1.45f);
                        empty.setTextColor(p.muted);
                        empty.setPadding(UiStyle.dp(ctx, 12), empty.getPaddingTop() + UiStyle.dp(ctx, 20),
                                UiStyle.dp(ctx, 12), empty.getPaddingBottom() + UiStyle.dp(ctx, 20));
                        content.addView(empty);
                        return;
                    }
                    matchedQuery[0] = q;
                    firstResult[0] = results.optJSONObject(0);

                    // Results from an archived category or archived list say so, as the web's do (view.js searchResultsHTML).
                    java.util.Set<String> archivedIds = new java.util.HashSet<>();
                    java.util.Set<String> archivedListIds = new java.util.HashSet<>();
                    java.util.Map<String, JSONObject> categoriesById = new java.util.HashMap<>();
                    JSONObject board = host.currentBoard();
                    JSONArray cats = board != null ? board.optJSONArray("categories") : null;
                    for (int c = 0; cats != null && c < cats.length(); c++) {
                        JSONObject cat = cats.optJSONObject(c);
                        if (cat != null) categoriesById.put(cat.optString("id"), cat);
                        if (ArchivedCategories.isArchived(cat)) archivedIds.add(cat.optString("id"));
                        JSONArray ls = cat != null ? cat.optJSONArray("lists") : null;
                        for (int j = 0; ls != null && j < ls.length(); j++) {
                            JSONObject l = ls.optJSONObject(j);
                            if (ArchivedCategories.isArchivedList(l)) archivedListIds.add(l.optString("id"));
                        }
                    }

                    int n = results.length();
                    for (int i = 0; i < n; i++) {
                        JSONObject r = results.optJSONObject(i);
                        if (r == null) continue;
                        String title = r.optString("title", "");
                        String excerpt = r.optString("excerpt", "");
                        boolean done = r.optBoolean("done");
                        String displayTitle = !title.isEmpty() ? title : (r.optBoolean("isNote") ? "Note" : "Task");

                        // .search-result: full-width rows, 1px --panel-line between, 3px gaps, 12px in from the edges.
                        LinearLayout item = new LinearLayout(ctx);
                        item.setOrientation(LinearLayout.VERTICAL);
                        item.setMinimumHeight(UiStyle.dp(ctx, 44));
                        item.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12),
                                UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12));
                        item.setBackground(pressedBackground(ctx, p));

                        TextView tv = new TextView(ctx);
                        JSONArray titleMatches = r.optJSONArray("titleMatches");
                        tv.setText(!title.isEmpty() ? highlightMatches(title, titleMatches, q, p.yellow, p.yellowInk) : displayTitle);
                        tv.setTypeface(fonts.semiBold);
                        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                        UiStyle.cssLines(tv, 13 * 1.4f);
                        tv.setTextColor(p.foreground);
                        item.addView(tv);

                        if (!excerpt.isEmpty()) {
                            TextView nv = new TextView(ctx);
                            JSONArray excerptMatches = r.optJSONArray("excerptMatches");
                            nv.setText(highlightMatches(excerpt.replace('\n', ' '), excerptMatches, q, p.yellow, p.yellowInk));
                            nv.setTypeface(fonts.regular);
                            nv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                            UiStyle.cssLines(nv, 12 * 1.4f);
                            nv.setTextColor(p.muted);
                            nv.setMaxLines(2);
                            nv.setEllipsize(TextUtils.TruncateAt.END);
                            nv.setPadding(0, nv.getPaddingTop() + UiStyle.dp(ctx, 3), 0, nv.getPaddingBottom());
                            item.addView(nv);
                        }

                        TextView cv = new TextView(ctx);
                        String place = restrictToCategory
                                ? r.optString("listName", "")
                                : r.optString("categoryName", "") + " › " + r.optString("listName", "");
                        cv.setText(place + (done ? " · Completed" : ""));
                        cv.setTypeface(fonts.regular);
                        cv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                        UiStyle.cssLines(cv, 12 * 1.4f);
                        cv.setTextColor(p.muted);
                        boolean archived = archivedIds.contains(r.optString("categoryId")) || archivedListIds.contains(r.optString("listId"));
                        JSONObject resultCat = restrictToCategory ? null : categoriesById.get(r.optString("categoryId"));
                        if (archived || resultCat != null) {
                            // Archived results lead with the archive icon; unscoped results show the category icon before its name.
                            LinearLayout meta = new LinearLayout(ctx);
                            meta.setOrientation(LinearLayout.HORIZONTAL);
                            // Level with the first line when the category's name wraps, as the web's inline icon is.
                            meta.setGravity(Gravity.TOP);
                            meta.setPadding(0, UiStyle.dp(ctx, 3), 0, 0);
                            int iconTopMargin = Math.max(0, Math.round((cv.getLineHeight() - UiStyle.dp(ctx, 14)) / 2f));
                            if (archived) {
                                NoticasIcons.IconView mark = new NoticasIcons.IconView(ctx, "archive", 14f, p.muted);
                                mark.setContentDescription("Archived");
                                LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 14));
                                mlp.rightMargin = UiStyle.dp(ctx, 4);
                                mlp.topMargin = iconTopMargin;
                                meta.addView(mark, mlp);
                            }
                            if (resultCat != null) {
                                NoticasIcons.IconView catIcon = new NoticasIcons.IconView(
                                        ctx, NoticasIcons.resolveCategoryIcon(resultCat), 14f, p.muted);
                                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 14));
                                clp.rightMargin = UiStyle.dp(ctx, 4);
                                clp.topMargin = iconTopMargin;
                                meta.addView(catIcon, clp);
                            }
                            meta.addView(cv);
                            item.addView(meta);
                        } else {
                            cv.setPadding(0, UiStyle.dp(ctx, 3), 0, 0);
                            item.addView(cv);
                        }

                        item.setOnClickListener(v -> open.accept(r));
                        if (i > 0) content.addView(divider(ctx, p.selection));
                        content.addView(item, new LinearLayout.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                    }
                    UiStyle.applyExactText(content);
                });
            });
            } catch (java.util.concurrent.RejectedExecutionException ignored) {}
        };

        queryInput.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable s) {
                searchHandler.removeCallbacks(debouncedSearch);
                searchGen[0]++;
                firstResult[0] = null;
                if (s == null || s.toString().trim().isEmpty()) {
                    renderRef[0].run();
                } else {
                    searchHandler.postDelayed(debouncedSearch, 90);
                }
            }
        });
        // Enter opens the first result.
        queryInput.setOnEditorActionListener((v, actionId, ev) -> {
            if (ev != null && ev.getAction() != android.view.KeyEvent.ACTION_UP) return true;
            if (firstResult[0] != null) open.accept(firstResult[0]);
            return true;
        });

        renderRef[0].run();
        dlg.setContentView(root);

        // Slides in from the right edge over the live board (260ms, --ease) and back out to the right on close or Back
        // (200ms, --ease-exit), matching the Settings panel.
        android.view.animation.Interpolator ease = new android.view.animation.PathInterpolator(.2f, .8f, .2f, 1f);
        android.view.animation.Interpolator exit = new android.view.animation.PathInterpolator(.4f, 0f, 1f, 1f);
        close[0] = () -> {
            if (closing[0]) return;
            closing[0] = true;
            android.view.inputmethod.InputMethodManager imm =
                    (android.view.inputmethod.InputMethodManager) ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.hideSoftInputFromWindow(queryInput.getWindowToken(), 0);
            queryInput.clearFocus();
            if (SettingsAndScreens.isActivityEnding(ctx)) {
                try { if (dlg.isShowing()) dlg.dismiss(); } catch (IllegalArgumentException ignored) {}
                return;
            }
            float width = root.getWidth() > 0 ? root.getWidth()
                    : ctx.getResources().getDisplayMetrics().widthPixels;
            root.animate().cancel();
            root.animate().translationX(width).setDuration(200).setInterpolator(exit)
                    .setListener(new android.animation.AnimatorListenerAdapter() {
                        @Override public void onAnimationEnd(android.animation.Animator animation) {
                            try { if (dlg.isShowing()) dlg.dismiss(); } catch (IllegalArgumentException ignored) {}
                        }
                    }).start();
        };
        if (dlg instanceof UiStyle.PageDialog) {
            ((UiStyle.PageDialog) dlg).onBack = () -> close[0].run();
        }
        dlg.setOnKeyListener((d, keyCode, ev) -> {
            if (keyCode == android.view.KeyEvent.KEYCODE_BACK && ev.getAction() == android.view.KeyEvent.ACTION_UP) {
                close[0].run();
                return true;
            }
            return keyCode == android.view.KeyEvent.KEYCODE_BACK;
        });
        Sounds.play("searchOpen");
        dlg.setOnDismissListener(d -> {
            searchHandler.removeCallbacksAndMessages(null);
            searchPool.shutdownNow();
            if (matchedQuery[0] != null) host.saveRecentSearch(matchedQuery[0]);
            Sounds.play("searchClose");
        });
        UiStyle.show(dlg);
        root.setTranslationX(ctx.getResources().getDisplayMetrics().widthPixels);
        root.animate().translationX(0f).setDuration(260).setInterpolator(ease).start();
        queryInput.requestFocus();
    }

    // Highlights precomputed UTF-16 ranges from Rust `search_tasks` (matching the web's exact-word
    // and accent-folding highlights), with a fallback if ranges are absent.
    private static CharSequence highlightMatches(String text, JSONArray ranges, String query, int bg, int fg) {
        if (text == null) return "";
        String normText = java.text.Normalizer.normalize(text, java.text.Normalizer.Form.NFC);
        SpannableString ss = new SpannableString(normText);
        if (ranges != null) {
            int len = normText.length();
            for (int i = 0; i < ranges.length(); i++) {
                JSONArray pair = ranges.optJSONArray(i);
                if (pair == null || pair.length() < 2) continue;
                int start = Math.max(0, Math.min(len, pair.optInt(0, 0)));
                int end = Math.max(start, Math.min(len, pair.optInt(1, 0)));
                if (start < end) {
                    ss.setSpan(new BackgroundColorSpan(bg), start, end, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
                    ss.setSpan(new ForegroundColorSpan(fg), start, end, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
                }
            }
            return ss;
        }
        if (query == null || query.trim().isEmpty()) return normText;
        String normQuery = java.text.Normalizer.normalize(query.trim(), java.text.Normalizer.Form.NFC);
        String lowerText = normText.toLowerCase(Locale.ROOT);
        for (String word : normQuery.toLowerCase(Locale.ROOT).split("\\s+")) {
            if (word.isEmpty()) continue;
            int idx = 0;
            while ((idx = lowerText.indexOf(word, idx)) >= 0) {
                int end = Math.min(normText.length(), idx + word.length());
                if (idx < end) {
                    ss.setSpan(new BackgroundColorSpan(bg), idx, end, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
                    ss.setSpan(new ForegroundColorSpan(fg), idx, end, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
                }
                idx = end;
            }
        }
        return ss;
    }

}
