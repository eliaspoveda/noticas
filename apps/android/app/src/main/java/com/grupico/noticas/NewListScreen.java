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

        Dialog dlg = new Dialog(ctx, android.R.style.Theme_Translucent_NoTitleBar) {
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
        Window w = dlg.getWindow();
        if (w != null) {
            w.setBackgroundDrawable(new ColorDrawable(0x00000000));
            w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
            w.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            w.setStatusBarColor(0x00000000);
            w.setNavigationBarColor(p.background);
        }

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
        container.setBackgroundColor(0x70000000);
        container.setAlpha(0f);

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
            float dy = Math.max(sheet.getHeight(), UiStyle.dp(ctx, 240));
            container.animate().alpha(0f).setDuration(190).start();
            sheet.animate().translationY(dy).setDuration(200)
                    .setInterpolator(new android.view.animation.PathInterpolator(.3f, 0f, 1f, 1f))
                    .withEndAction(() -> {
                        if (dlg.isShowing()) dlg.dismiss();
                    }).start();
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
                        container.setAlpha(Math.max(0f, 1f - clamped / h));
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
                            container.animate().alpha(1f).setDuration(180).start();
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
        container.addView(sheet, new FrameLayout.LayoutParams(
                maxW, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL));
        container.setOnClickListener(v -> dlg.onBackPressed());

        UiStyle.applyExactText(sheet);
        dlg.setContentView(container);
        UiStyle.show(dlg);
        sheet.post(() -> {
            sheet.setTranslationY(Math.max(sheet.getHeight(), UiStyle.dp(ctx, 240)));
            container.animate().alpha(1f).setDuration(240).start();
            sheet.animate().translationY(0f).setDuration(260)
                    .setInterpolator(ListSnapHelper.EASE_OUT_CUBIC).start();
            nameInput.requestFocus();
        });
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
