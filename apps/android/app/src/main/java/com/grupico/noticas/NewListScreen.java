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
        showListNameSheet(ctx, host, categoryId, null, null, onCreated);
    }

    static void showRenameListScreen(
            Context ctx, Host host, String categoryId, String listId, String currentName, Runnable onRenamed) {
        showListNameSheet(ctx, host, categoryId, listId, currentName, onRenamed);
    }

    private static void showListNameSheet(
            Context ctx, Host host, String categoryId, String listId, String currentName, Runnable onDone) {
        boolean isRename = listId != null;
        String initial = isRename && currentName != null ? currentName : "";
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        KeyboardBottomSheet kbs = new KeyboardBottomSheet(ctx, p);
        LinearLayout sheet = kbs.surface;

        // Look up category name & icon for context header
        String catName = "";
        String catIcon = "folder";
        JSONObject board = host.currentBoard();
        JSONArray cats = board != null ? board.optJSONArray("categories") : null;
        if (cats != null && categoryId != null) {
            for (int i = 0; i < cats.length(); i++) {
                JSONObject c = cats.optJSONObject(i);
                if (c != null && categoryId.equals(c.optString("id"))) {
                    catName = c.optString("name", "");
                    catIcon = NoticasIcons.resolveCategoryIcon(c);
                    break;
                }
            }
        }

        // Header: "New list in" / "Rename list in" + category badge
        LinearLayout header = new LinearLayout(ctx);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), 0);

        LinearLayout heading = new LinearLayout(ctx);
        heading.setOrientation(LinearLayout.HORIZONTAL);
        heading.setGravity(Gravity.CENTER_VERTICAL);

        String label = isRename ? "Rename list" : "New list";
        TextView titleView = new TextView(ctx);
        titleView.setText(catName.isEmpty() ? label : label + " in");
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

        EditText nameInput = styledInput(ctx, p, fonts, "List name", initial,
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        nameInput.setFilters(new InputFilter[]{new InputFilter.LengthFilter(40)});
        nameInput.setHintTextColor(p.quietText);
        nameInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        nameInput.setTypeface(fonts.regular);
        nameInput.setMinHeight(UiStyle.dp(ctx, 48));
        nameInput.setMinimumHeight(UiStyle.dp(ctx, 48));
        nameInput.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8));
        nameInput.setBackground(null);
        nameInput.setImeOptions(EditorInfo.IME_ACTION_DONE);
        if (!initial.isEmpty()) nameInput.setSelection(initial.length());
        body.addView(nameInput, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        sheet.addView(body);

        // Footer: Create / Save action at bottom right
        LinearLayout footer = new LinearLayout(ctx);
        footer.setOrientation(LinearLayout.HORIZONTAL);
        footer.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        footer.setClipChildren(false);
        footer.setClipToPadding(false);
        footer.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 8));

        Button submitBtn = UiStyle.addSheetPrimaryButton(footer, isRename ? "Save" : "Create", p, fonts);
        Runnable syncSubmit = () -> {
            String trimmed = nameInput.getText().toString().trim();
            boolean ok = !trimmed.isEmpty() && (!isRename || !trimmed.equals(initial));
            submitBtn.setEnabled(ok);
            submitBtn.setAlpha(ok ? 1f : .4f);
        };
        syncSubmit.run();
        nameInput.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable s) { syncSubmit.run(); }
        });

        Runnable submit = () -> {
            String name = nameInput.getText().toString().trim();
            if (name.isEmpty()) return;
            if (isRename && name.equals(initial)) {
                kbs.slideAway();
                return;
            }
            try {
                if (isRename) {
                    host.dispatch(new JSONObject()
                            .put("type", "list.rename")
                            .put("id", listId)
                            .put("name", name));
                } else {
                    String newListId = java.util.UUID.randomUUID().toString();
                    host.showListWhenAdded(newListId);
                    host.dispatch(new JSONObject()
                            .put("type", "list.add")
                            .put("categoryId", categoryId)
                            .put("id", newListId)
                            .put("name", name));
                }
                if (onDone != null) onDone.run();
            } catch (JSONException ignored) {}
            kbs.slideAway();
        };
        submitBtn.setOnClickListener(v -> submit.run());
        nameInput.setOnEditorActionListener((v, actionId, ev) -> {
            submit.run();
            return true;
        });
        sheet.addView(footer);

        kbs.setOnCloseRequest(() -> {
            String trimmed = nameInput.getText().toString().trim();
            boolean dirty = isRename ? !trimmed.equals(initial) : !trimmed.isEmpty();
            if (dirty) {
                UiStyle.showDiscardDialog(ctx, p, fonts,
                        "Discard these changes?", "Your unsaved edits will be lost.", "Keep editing", "Discard",
                        kbs::slideAway);
            } else {
                kbs.slideAway();
            }
        });
        kbs.onKeyboardOverlay(host::setKeyboardOverlay).show(nameInput);
    }

}
