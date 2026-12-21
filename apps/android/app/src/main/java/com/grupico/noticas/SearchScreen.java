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
        Dialog dlg = UiStyle.createTranslucentFullScreenDialog(ctx, p.background, WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        Window w = dlg.getWindow();
        if (w != null) w.setWindowAnimations(0);

        // #task-search-screen: 12px gutter, 8px above, a 48px back button, 8px gap, a borderless 48px field.
        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(p.background);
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
        header.setPadding(UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 12), 0);

        NoticasIcons.IconView back = new NoticasIcons.IconView(ctx, "chevron-left", 28f, p.muted);
        back.setContentDescription("Back");
        back.setBackground(pressedBackground(p));
        final Runnable[] close = new Runnable[1];
        back.setOnClickListener(v -> close[0].run());
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 48));
        blp.rightMargin = UiStyle.dp(ctx, 8);
        header.addView(back, blp);

        FrameLayout inputWrap = new FrameLayout(ctx);
        inputWrap.setBackgroundColor(p.surface);
        EditText queryInput = new EditText(ctx);
        queryInput.setHint("Search");
        queryInput.setHintTextColor(p.subtle);
        queryInput.setTextColor(p.foreground);
        queryInput.setTypeface(fonts.regular);
        queryInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        queryInput.setBackground(null);
        queryInput.setSingleLine(true);
        queryInput.setFilters(new InputFilter[]{new InputFilter.LengthFilter(10000)});
        queryInput.setImeOptions(EditorInfo.IME_ACTION_GO);
        queryInput.setPadding(UiStyle.dp(ctx, 10), 0, UiStyle.dp(ctx, 44), 0);
        inputWrap.addView(queryInput, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 48)));

        NoticasIcons.IconView clearBtn = new NoticasIcons.IconView(ctx, "close", 16f, p.muted);
        clearBtn.setContentDescription("Clear");
        clearBtn.setVisibility(View.GONE);
        clearBtn.setOnClickListener(v -> queryInput.setText(""));
        inputWrap.addView(clearBtn, new FrameLayout.LayoutParams(
                UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 48), Gravity.END | Gravity.CENTER_VERTICAL));

        header.addView(inputWrap, new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 48), 1f));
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

        LinearLayout scopeSection = null;
        if (currentCat != null) {
            scopeSection = new LinearLayout(ctx);
            scopeSection.setOrientation(LinearLayout.VERTICAL);
            scopeSection.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 8));

            TextView scopeLabel = new TextView(ctx);
            scopeLabel.setText("Search in");
            scopeLabel.setTypeface(fonts.semiBold);
            scopeLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            scopeLabel.setTextColor(p.muted);
            LinearLayout.LayoutParams sllp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            sllp.bottomMargin = UiStyle.dp(ctx, 6);
            scopeSection.addView(scopeLabel, sllp);

            LinearLayout scopeBar = new LinearLayout(ctx);
            scopeBar.setOrientation(LinearLayout.HORIZONTAL);
            scopeBar.setGravity(Gravity.CENTER_VERTICAL);

            TextView allBtn = new TextView(ctx);
            allBtn.setText("All categories");
            allBtn.setTypeface(fonts.medium);
            allBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            allBtn.setSingleLine(true);
            allBtn.setGravity(Gravity.CENTER);
            allBtn.setMinHeight(UiStyle.dp(ctx, 36));
            allBtn.setPadding(UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 6));

            LinearLayout catBtn = new LinearLayout(ctx);
            catBtn.setOrientation(LinearLayout.HORIZONTAL);
            catBtn.setGravity(Gravity.CENTER_VERTICAL);
            catBtn.setMinimumHeight(UiStyle.dp(ctx, 36));
            catBtn.setPadding(UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 6));

            NoticasIcons.IconView catIcon = new NoticasIcons.IconView(
                    ctx, NoticasIcons.resolveCategoryIcon(currentCat), 14f, p.muted);
            LinearLayout.LayoutParams cilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 14));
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
                android.graphics.drawable.GradientDrawable activeBg = new android.graphics.drawable.GradientDrawable();
                activeBg.setColor(p.selection);
                activeBg.setStroke(Math.max(1, UiStyle.dp(ctx, 1)), p.line);
                android.graphics.drawable.GradientDrawable idleBg = new android.graphics.drawable.GradientDrawable();
                idleBg.setColor(0x00000000);
                idleBg.setStroke(Math.max(1, UiStyle.dp(ctx, 1)), p.selection);
                allBtn.setBackground(scoped ? idleBg : activeBg);
                allBtn.setTextColor(scoped ? p.muted : p.foreground);
                allBtn.setSelected(!scoped);

                android.graphics.drawable.GradientDrawable activeCatBg = new android.graphics.drawable.GradientDrawable();
                activeCatBg.setColor(p.selection);
                activeCatBg.setStroke(Math.max(1, UiStyle.dp(ctx, 1)), p.line);
                android.graphics.drawable.GradientDrawable idleCatBg = new android.graphics.drawable.GradientDrawable();
                idleCatBg.setColor(0x00000000);
                idleCatBg.setStroke(Math.max(1, UiStyle.dp(ctx, 1)), p.selection);
                catBtn.setBackground(scoped ? activeCatBg : idleCatBg);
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

            LinearLayout.LayoutParams allLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            allLp.rightMargin = UiStyle.dp(ctx, 8);
            scopeBar.addView(allBtn, allLp);
            scopeBar.addView(catBtn, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            scopeSection.addView(scopeBar);
            root.addView(scopeSection);
        }

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout content = new LinearLayout(ctx);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8));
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
        java.util.function.Consumer<JSONObject> open = r -> {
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
                // .search-history-row: the query as a result row, a 48px remove button; Clear all under a line.
                for (int i = 0; i < recents.size(); i++) {
                    String rec = recents.get(i);
                    LinearLayout row = new LinearLayout(ctx);
                    row.setOrientation(LinearLayout.HORIZONTAL);
                    row.setGravity(Gravity.CENTER_VERTICAL);
                    row.setPadding(0, UiStyle.dp(ctx, i == 0 ? 0 : 4), UiStyle.dp(ctx, 12),
                            UiStyle.dp(ctx, i == recents.size() - 1 ? 0 : 4));
                    TextView tv = new TextView(ctx);
                    tv.setText(rec);
                    tv.setTypeface(fonts.regular);
                    tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                    tv.setTextColor(p.foreground);
                    tv.setSingleLine(true);
                    tv.setEllipsize(TextUtils.TruncateAt.END);
                    tv.setGravity(Gravity.CENTER_VERTICAL);
                    tv.setMinHeight(UiStyle.dp(ctx, 44));
                    tv.setPadding(UiStyle.dp(ctx, 18), 0, UiStyle.dp(ctx, 6), 0);
                    tv.setBackground(pressedBackground(p));
                    tv.setOnClickListener(v -> {
                        queryInput.setText(rec);
                        queryInput.setSelection(rec.length());
                    });
                    LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                    tlp.rightMargin = UiStyle.dp(ctx, 4);
                    row.addView(tv, tlp);
                    NoticasIcons.IconView rm = new NoticasIcons.IconView(ctx, "close", 16f, p.muted);
                    rm.setContentDescription("Remove recent search");
                    rm.setBackground(pressedBackground(p));
                    rm.setOnClickListener(v -> {
                        host.removeRecentSearch(rec);
                        renderRef[0].run();
                    });
                    row.addView(rm, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));
                    content.addView(row);
                }
                LinearLayout footer = new LinearLayout(ctx);
                footer.setOrientation(LinearLayout.VERTICAL);
                footer.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 12), 0);
                footer.addView(divider(ctx, p.selection));
                TextView clearAll = new TextView(ctx);
                clearAll.setText("Clear all");
                clearAll.setContentDescription("Clear all recent searches");
                clearAll.setTypeface(fonts.regular);
                clearAll.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                clearAll.setTextColor(p.muted);
                clearAll.setGravity(Gravity.CENTER);
                clearAll.setMinHeight(UiStyle.dp(ctx, 44));
                clearAll.setPadding(UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8), 0);
                clearAll.setBackground(pressedBackground(p));
                clearAll.setOnClickListener(v -> {
                    host.clearRecentSearches();
                    renderRef[0].run();
                });
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                clp.gravity = Gravity.END;
                footer.addView(clearAll, clp);
                content.addView(footer);
                return;
            }

            if (q.codePointCount(0, q.length()) < 2) {
                content.removeAllViews();
                return;
            }

            final int gen = ++searchGen[0];
            final boolean restrictToCategory = scopedToCategory[0] && !currentCategoryId.isEmpty();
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
                        empty.setTextColor(p.muted);
                        empty.setPadding(UiStyle.dp(ctx, 22), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 22), UiStyle.dp(ctx, 8));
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

                        // .search-result: full-width rows, 1px --panel-line between, 3px gaps, 18px in from the edges.
                        LinearLayout item = new LinearLayout(ctx);
                        item.setOrientation(LinearLayout.VERTICAL);
                        item.setMinimumHeight(UiStyle.dp(ctx, 44));
                        item.setPadding(UiStyle.dp(ctx, 18), UiStyle.dp(ctx, i == 0 ? 10 : 14),
                                UiStyle.dp(ctx, 18), UiStyle.dp(ctx, i == n - 1 ? 10 : 14));
                        item.setBackground(pressedBackground(p));

                        TextView tv = new TextView(ctx);
                        tv.setText(!title.isEmpty() ? highlightMatches(title, q, p.yellow, p.yellowInk) : displayTitle);
                        tv.setTypeface(fonts.semiBold);
                        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                        tv.setLineSpacing(0, 1.15f);
                        tv.setTextColor(p.foreground);
                        item.addView(tv);

                        if (!excerpt.isEmpty()) {
                            TextView nv = new TextView(ctx);
                            nv.setText(highlightMatches(excerpt.replace('\n', ' '), q, p.yellow, p.yellowInk));
                            nv.setTypeface(fonts.regular);
                            nv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                            nv.setLineSpacing(0, 1.15f);
                            nv.setTextColor(p.muted);
                            nv.setMaxLines(2);
                            nv.setEllipsize(TextUtils.TruncateAt.END);
                            nv.setPadding(0, UiStyle.dp(ctx, 3), 0, 0);
                            item.addView(nv);
                        }

                        TextView cv = new TextView(ctx);
                        String place = restrictToCategory
                                ? r.optString("listName", "")
                                : r.optString("categoryName", "") + " › " + r.optString("listName", "");
                        cv.setText(place + (done ? " · Completed" : ""));
                        cv.setTypeface(fonts.regular);
                        cv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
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
        };

        queryInput.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable s) {
                searchHandler.removeCallbacks(debouncedSearch);
                if (s == null || s.toString().trim().isEmpty()) {
                    searchGen[0]++;
                    renderRef[0].run();
                } else {
                    searchHandler.postDelayed(debouncedSearch, 90);
                }
            }
        });
        // Enter opens the first result.
        queryInput.setOnEditorActionListener((v, actionId, ev) -> {
            if (firstResult[0] != null) open.accept(firstResult[0]);
            return true;
        });

        renderRef[0].run();
        dlg.setContentView(root);

        // Translucent full-screen crossfade over the live board: the page fades in smoothly while the search header
        // settles from above and the scope + results rise softly behind it; closing reverses cleanly and retracts IME.
        android.view.animation.Interpolator ease = new android.view.animation.PathInterpolator(.2f, .8f, .2f, 1f);
        android.view.animation.Interpolator exit = new android.view.animation.PathInterpolator(.4f, 0f, 1f, 1f);
        final LinearLayout scopeView = scopeSection;
        float headerInY = -UiStyle.dp(ctx, 10);
        float headerOutY = -UiStyle.dp(ctx, 8);
        float bodyInY = UiStyle.dp(ctx, 10);
        float bodyOutY = UiStyle.dp(ctx, 8);
        root.setAlpha(0f);
        header.setAlpha(0f);
        header.setTranslationY(headerInY);
        scroll.setAlpha(0f);
        scroll.setTranslationY(bodyInY);
        if (scopeView != null) {
            scopeView.setAlpha(0f);
            scopeView.setTranslationY(bodyInY);
        }
        root.animate().alpha(1f).setDuration(180).setInterpolator(ease).start();
        header.animate().alpha(1f).translationY(0f).setDuration(200).setInterpolator(ease).start();
        scroll.animate().alpha(1f).translationY(0f).setStartDelay(30).setDuration(200).setInterpolator(ease).start();
        if (scopeView != null) {
            scopeView.animate().alpha(1f).translationY(0f).setStartDelay(30).setDuration(200).setInterpolator(ease).start();
        }
        final boolean[] closing = {false};
        close[0] = () -> {
            if (closing[0]) return;
            closing[0] = true;
            android.view.inputmethod.InputMethodManager imm =
                    (android.view.inputmethod.InputMethodManager) ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.hideSoftInputFromWindow(queryInput.getWindowToken(), 0);
            queryInput.clearFocus();
            root.animate().cancel();
            header.animate().cancel();
            scroll.animate().cancel();
            if (scopeView != null) scopeView.animate().cancel();
            header.animate().alpha(0f).translationY(headerOutY).setDuration(150).setInterpolator(exit).start();
            scroll.animate().alpha(0f).translationY(bodyOutY).setDuration(120).setInterpolator(exit).start();
            if (scopeView != null) {
                scopeView.animate().alpha(0f).translationY(bodyOutY).setDuration(120).setInterpolator(exit).start();
            }
            root.animate().alpha(0f).setDuration(160).setInterpolator(exit)
                    .withEndAction(() -> { if (dlg.isShowing()) dlg.dismiss(); }).start();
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
        queryInput.requestFocus();
    }

    // Each word of the query is marked wherever it appears, as searchMatchRanges does.
    private static CharSequence highlightMatches(String text, String query, int bg, int fg) {
        if (text == null || query == null || query.trim().isEmpty()) return text == null ? "" : text;
        String normText = java.text.Normalizer.normalize(text, java.text.Normalizer.Form.NFC);
        String normQuery = java.text.Normalizer.normalize(query.trim(), java.text.Normalizer.Form.NFC);
        SpannableString ss = new SpannableString(normText);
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
