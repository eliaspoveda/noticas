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

final class NewListScreen {
    private NewListScreen() {}

    static void showNewListScreen(Context ctx, Host host, String categoryId) {
        showNewListScreen(ctx, host, categoryId, null);
    }

    static void showNewListScreen(Context ctx, Host host, String categoryId, Runnable onCreated) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        final EditText[] nameRef = new EditText[1];
        final Runnable[] dismissRef = new Runnable[1];
        final boolean[] closing = {false};

        Dialog dlg = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar) {
            @Override
            public void onBackPressed() {
                if (nameRef[0] != null && !nameRef[0].getText().toString().trim().isEmpty()) {
                    UiStyle.showDiscardDialog(ctx, p, fonts,
                            "Discard these changes?", "Your unsaved edits will be lost.", "Keep editing", "Discard",
                            () -> { if (dismissRef[0] != null) dismissRef[0].run(); else dismiss(); });
                } else if (dismissRef[0] != null) {
                    dismissRef[0].run();
                } else {
                    dismiss();
                }
            }
        };
        dlg.setCanceledOnTouchOutside(false);

        // Look up category name & icon for context header
        String catName = "";
        String catIcon = "folder";
        JSONObject board = host.currentBoard();
        JSONArray cats = board != null ? board.optJSONArray("categories") : null;
        if (cats != null) {
            for (int i = 0; i < cats.length(); i++) {
                JSONObject c = cats.optJSONObject(i);
                if (c != null && categoryId.equals(c.optString("id"))) {
                    catName = c.optString("name", "");
                    catIcon = NoticasIcons.resolveCategoryIcon(c);
                    break;
                }
            }
        }

        FrameLayout container = new FrameLayout(ctx);
        FrameLayout lift = new FrameLayout(ctx);

        LinearLayout sheet = new LinearLayout(ctx);
        sheet.setOrientation(LinearLayout.VERTICAL);
        sheet.setBackgroundColor(p.background);
        sheet.setClickable(true);

        // Header: "New list in" + category badge
        LinearLayout header = new LinearLayout(ctx);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), 0);

        LinearLayout heading = new LinearLayout(ctx);
        heading.setOrientation(LinearLayout.HORIZONTAL);
        heading.setGravity(Gravity.CENTER_VERTICAL);

        TextView titleView = new TextView(ctx);
        titleView.setText(catName.isEmpty() ? "New list" : "New list in");
        titleView.setTypeface(fonts.medium);
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        titleView.setTextColor(p.muted);
        heading.addView(titleView);

        if (!catName.isEmpty()) {
            NoticasIcons.IconView iconView = new NoticasIcons.IconView(ctx, catIcon, 14f, p.accentText);
            LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 14));
            ilp.leftMargin = UiStyle.dp(ctx, 6);
            heading.addView(iconView, ilp);

            TextView catView = new TextView(ctx);
            catView.setText(catName);
            catView.setTypeface(fonts.semiBold);
            catView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            catView.setTextColor(p.foreground);
            catView.setSingleLine(true);
            catView.setEllipsize(TextUtils.TruncateAt.END);
            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            clp.leftMargin = UiStyle.dp(ctx, 4);
            heading.addView(catView, clp);
        }
        header.addView(heading, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        sheet.addView(header);

        // Input body
        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 8));

        EditText nameInput = styledInput(ctx, p, fonts, "", "List name",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        nameInput.setFilters(new InputFilter[]{new InputFilter.LengthFilter(40)});
        nameInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        nameInput.setTypeface(fonts.regular);
        nameInput.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 10));
        nameInput.setBackground(null);
        nameInput.setImeOptions(EditorInfo.IME_ACTION_DONE);
        nameRef[0] = nameInput;
        body.addView(nameInput, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        sheet.addView(body);

        // Footer: Create button at bottom right
        LinearLayout footer = new LinearLayout(ctx);
        footer.setOrientation(LinearLayout.HORIZONTAL);
        footer.setGravity(Gravity.END);
        footer.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 20));

        Button createBtn = new Button(ctx);
        createBtn.setText("Create");
        UiStyle.stylePrimaryButton(createBtn, ctx, p, fonts);
        createBtn.setMinHeight(UiStyle.dp(ctx, 40));
        createBtn.setMinimumHeight(UiStyle.dp(ctx, 40));
        createBtn.setMinWidth(0);
        createBtn.setMinimumWidth(0);
        Runnable syncCreate = () -> {
            boolean ok = !nameInput.getText().toString().trim().isEmpty();
            createBtn.setEnabled(ok);
            createBtn.setAlpha(ok ? 1f : .45f);
        };
        syncCreate.run();
        nameInput.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable s) { syncCreate.run(); }
        });

        Runnable slideOut = () -> {
            if (closing[0]) return;
            closing[0] = true;
            android.view.inputmethod.InputMethodManager imm = (android.view.inputmethod.InputMethodManager)
                    ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.hideSoftInputFromWindow(nameInput.getWindowToken(), 0);
            Window win = dlg.getWindow();
            if (sheet.getHeight() == 0 || win == null) {
                if (dlg.isShowing()) dlg.dismiss();
                return;
            }
            float startDim = win.getAttributes().dimAmount;
            float from = sheet.getTranslationY();
            float to = Math.max(sheet.getHeight(), UiStyle.dp(ctx, 240));
            android.animation.ValueAnimator out = android.animation.ValueAnimator.ofFloat(0f, 1f);
            out.setDuration(200);
            out.setInterpolator(new android.view.animation.PathInterpolator(.3f, 0f, 1f, 1f));
            out.addUpdateListener(a -> {
                float f = (float) a.getAnimatedValue();
                sheet.setTranslationY(from + (to - from) * f);
                WindowManager.LayoutParams lp = win.getAttributes();
                lp.dimAmount = startDim * (1f - f);
                win.setAttributes(lp);
            });
            out.addListener(new android.animation.AnimatorListenerAdapter() {
                @Override public void onAnimationEnd(android.animation.Animator a) {
                    if (dlg.isShowing()) dlg.dismiss();
                }
            });
            out.start();
        };
        dismissRef[0] = slideOut;

        Runnable create = () -> {
            String name = nameInput.getText().toString().trim();
            if (name.isEmpty()) return;
            String listId = java.util.UUID.randomUUID().toString();
            try {
                host.showListWhenAdded(listId);
                host.dispatch(new JSONObject()
                        .put("type", "list.add")
                        .put("categoryId", categoryId)
                        .put("id", listId)
                        .put("name", name));
                if (onCreated != null) onCreated.run();
            } catch (JSONException ignored) {}
            slideOut.run();
        };
        createBtn.setOnClickListener(v -> create.run());
        nameInput.setOnEditorActionListener((v, actionId, ev) -> {
            create.run();
            return true;
        });
        footer.addView(createBtn);
        sheet.addView(footer);

        // Swipe down on the sheet to dismiss (matching sheet-swipe.js)
        final float[] downY = {0f};
        final boolean[] swiping = {false};
        final float touchSlop = UiStyle.dp(ctx, 10);
        sheet.setOnTouchListener((v, ev) -> {
            switch (ev.getActionMasked()) {
                case android.view.MotionEvent.ACTION_DOWN:
                    downY[0] = ev.getRawY();
                    swiping[0] = false;
                    return false;
                case android.view.MotionEvent.ACTION_MOVE: {
                    float dy = ev.getRawY() - downY[0];
                    if (!swiping[0] && dy > touchSlop) swiping[0] = true;
                    if (swiping[0]) {
                        float clamped = Math.max(0f, dy);
                        sheet.setTranslationY(clamped);
                        float h = Math.max(sheet.getHeight(), 1);
                        Window win = dlg.getWindow();
                        if (win != null) {
                            WindowManager.LayoutParams lp = win.getAttributes();
                            lp.dimAmount = 0.44f * (1f - Math.min(1f, clamped / h));
                            win.setAttributes(lp);
                        }
                        return true;
                    }
                    return false;
                }
                case android.view.MotionEvent.ACTION_UP:
                case android.view.MotionEvent.ACTION_CANCEL:
                    if (swiping[0]) {
                        swiping[0] = false;
                        float dy = Math.max(0f, ev.getRawY() - downY[0]);
                        if (ev.getActionMasked() == android.view.MotionEvent.ACTION_UP
                                && dy > sheet.getHeight() * 0.3f) {
                            dlg.onBackPressed();
                        } else {
                            Window win = dlg.getWindow();
                            if (win != null) {
                                WindowManager.LayoutParams lp = win.getAttributes();
                                lp.dimAmount = 0.44f;
                                win.setAttributes(lp);
                            }
                            sheet.animate().translationY(0f).setDuration(180)
                                    .setInterpolator(ListSnapHelper.EASE_OUT_CUBIC).start();
                        }
                        return true;
                    }
                    return false;
            }
            return false;
        });

        int maxW = Math.min(ctx.getResources().getDisplayMetrics().widthPixels, UiStyle.dp(ctx, 640));
        lift.addView(sheet, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        container.addView(lift, new FrameLayout.LayoutParams(
                maxW, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL));
        container.setOnTouchListener((v, ev) -> {
            if (ev.getActionMasked() == MotionEvent.ACTION_UP && ev.getY() < lift.getY()) {
                dlg.onBackPressed();
            }
            return true;
        });

        final int[] imeShown = {0};
        final boolean[] imeVisible = {false};
        final int[] navBottom = {0};
        final boolean[] imeAnimating = {false};
        final boolean[] entered = {false};
        java.util.function.IntConsumer place = ime -> lift.setTranslationY(-Math.max(0, ime - navBottom[0]));
        container.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets bars = insets.getInsets(android.view.WindowInsets.Type.systemBars());
            navBottom[0] = bars.bottom;
            v.setPadding(0, bars.top, 0, bars.bottom);
            int ime = insets.getInsets(android.view.WindowInsets.Type.ime()).bottom;
            imeShown[0] = ime;
            boolean visible = insets.isVisible(android.view.WindowInsets.Type.ime());
            boolean hidden = imeVisible[0] && !visible;
            imeVisible[0] = visible;
            if (!imeAnimating[0] && entered[0]) place.accept(ime);
            if (hidden && !closing[0] && dlg.getWindow() != null && dlg.getWindow().getDecorView().hasWindowFocus()
                    && dlg.getCurrentFocus() instanceof EditText) {
                dlg.onBackPressed();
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
                if (entered[0] && !imeAnimating[0]) entering = false;
                lift.animate().cancel();
                imeAnimating[0] = true;
                entered[0] = true;
                int ime = insets.getInsets(android.view.WindowInsets.Type.ime()).bottom;
                float f = slide.getInterpolatedFraction();
                float lifted = -Math.max(0, ime - navBottom[0]);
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

        UiStyle.applyExactText(sheet);
        dlg.setContentView(container);
        Window w = dlg.getWindow();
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
            if (entered[0] || closing[0]) return;
            entered[0] = true;
            imeAnimating[0] = false;
            lift.setTranslationY(lift.getHeight() + navBottom[0]);
            lift.animate().translationY(-Math.max(0, imeShown[0] - navBottom[0])).setDuration(200)
                    .setInterpolator(new android.view.animation.PathInterpolator(.2f, .8f, .2f, 1f)).start();
        }, 400);
        host.setKeyboardOverlay(true);
        dlg.setOnDismissListener(d -> host.setKeyboardOverlay(false));
        UiStyle.show(dlg);
        nameInput.requestFocus();
    }

    private static TextView newListLabel(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text, int topDp) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTypeface(fonts.medium);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTextColor(p.foreground);
        tv.setPadding(0, UiStyle.dp(ctx, topDp), 0, UiStyle.dp(ctx, 4));
        return tv;
    }

}
