package com.grupico.noticas;

import android.app.Dialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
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
final class SettingsAndScreens {

    interface Host {
        ThemePalette palette();
        UiStyle.Fonts fonts();
        JSONObject currentBoard();
        boolean isAuthenticated();
        boolean isSignedIn();
        String accountEmail();
        String accountName();
        boolean hasPendingSync();
        int pendingOffersCount();
        String themeMode();
        String lightTheme();
        String darkTheme();
        boolean hapticsEnabled();
        boolean soundsEnabled();
        boolean weekStartsMonday();
        boolean is24Hour();
        boolean isTabletMode();
        String listWidth();
        List<String> recentSearches();

        void dispatch(JSONObject action);
        void setTheme(String mode, String light, String dark);
        void setHapticsEnabled(boolean enabled);
        void setSoundsEnabled(boolean enabled);
        void setWeekStartsMonday(boolean monday);
        void setIs24Hour(boolean is24h);
        void setListWidth(String width);
        void saveRecentSearch(String query);
        void removeRecentSearch(String query);
        void clearRecentSearches();

        JSONArray searchSync(String query);
        void jumpToItem(String categoryId, String listId, String taskId, boolean isNote);
        void openSharingOffers();
        void openCategorySharing(JSONObject category);
        void requestExportBackup(String format);
        void requestImportBackup();
        void requestSignOut();
        void requestGenerateRecoveryCode(Consumer<JSONObject> onResult);
        void runShareAction(JSONObject action, Consumer<JSONObject> onResult);
    }

    private SettingsAndScreens() {}

    // =========================================================================
    // 1. SETTINGS PANEL (`#account-panel` with push/pop sub-page stack)
    // =========================================================================

    static void showSettingsPanel(Context ctx, Host host) {
        showSettingsAt(ctx, host, null);
    }

    static void showAppearanceStandalone(Context ctx, Host host) {
        showSettingsAt(ctx, host, "appearance");
    }

    private static void showSettingsAt(Context ctx, Host host, String initialSubpage) {
        final Dialog[] dlgRef = new Dialog[1];
        final List<String> pageStack = new ArrayList<>();
        if (initialSubpage != null) {
            pageStack.add(initialSubpage);
        } else {
            pageStack.add("root");
        }

        final FrameLayout container = new FrameLayout(ctx);

        Dialog dlg = new Dialog(ctx, android.R.style.Theme_NoTitleBar) {
            @Override
            public void onBackPressed() {
                if (pageStack.size() > 1) {
                    pageStack.remove(pageStack.size() - 1);
                    renderSettingsTop(ctx, host, container, pageStack, this, false);
                } else {
                    dismiss();
                }
            }
        };
        dlgRef[0] = dlg;

        Window w = dlg.getWindow();
        if (w != null) {
            ThemePalette p = host.palette();
            w.setBackgroundDrawable(new ColorDrawable(p.background));
            w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
            w.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            w.setStatusBarColor(p.background);
            w.setNavigationBarColor(p.background);
        }

        dlg.setContentView(container);
        renderSettingsTop(ctx, host, container, pageStack, dlg, false);
        dlg.show();
    }

    private static void pushPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg, String page) {
        stack.add(page);
        renderSettingsTop(ctx, host, container, stack, dlg, true);
    }

    private static void popPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        if (stack.size() > 1) {
            stack.remove(stack.size() - 1);
            renderSettingsTop(ctx, host, container, stack, dlg, false);
        } else {
            dlg.dismiss();
        }
    }

    private static void renderSettingsTop(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg, boolean animateForward) {
        ThemePalette p = host.palette();
        Window w = dlg.getWindow();
        if (w != null) {
            w.setBackgroundDrawable(new ColorDrawable(p.background));
            w.setStatusBarColor(p.background);
            w.setNavigationBarColor(p.background);
        }
        container.setBackgroundColor(p.background);

        String page = stack.get(stack.size() - 1);
        View view;
        switch (page) {
            case "account":
                view = buildAccountPage(ctx, host, container, stack, dlg);
                break;
            case "appearance":
                view = buildAppearancePage(ctx, host, container, stack, dlg);
                break;
            case "datetime":
                view = buildDateTimePage(ctx, host, container, stack, dlg);
                break;
            case "categories":
                view = buildCategoriesPage(ctx, host, container, stack, dlg);
                break;
            case "trash":
                view = buildTrashPage(ctx, host, container, stack, dlg);
                break;
            case "data":
                view = buildDataPage(ctx, host, container, stack, dlg);
                break;
            case "about":
                view = buildAboutPage(ctx, host, container, stack, dlg);
                break;
            default:
                view = buildSettingsRootPage(ctx, host, container, stack, dlg);
                break;
        }

        container.removeAllViews();
        container.addView(view, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        if (animateForward) {
            view.setAlpha(0f);
            view.setTranslationX(UiStyle.dp(ctx, 28));
            view.animate().alpha(1f).translationX(0f).setDuration(165).start();
        }
    }

    private static LinearLayout buildSettingsPageShell(
            Context ctx, Host host, String title, boolean showBack, Runnable onNav, Runnable onClose) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();

        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(p.background);

        LinearLayout header = new LinearLayout(ctx);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setMinimumHeight(UiStyle.dp(ctx, 56));
        header.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 8));

        if (showBack) {
            NoticasIcons.IconView back = new NoticasIcons.IconView(ctx, "chevron-left", 22f, p.muted);
            back.setContentDescription("Back");
            back.setOnClickListener(v -> {
                if (host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                if (onNav != null) onNav.run();
            });
            header.addView(back, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));
        }

        TextView tv = new TextView(ctx);
        tv.setText(title);
        tv.setTypeface(fonts.bold);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        tv.setTextColor(p.foreground);
        tv.setPadding(UiStyle.dp(ctx, showBack ? 4 : 12), 0, UiStyle.dp(ctx, 8), 0);
        header.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        if (onClose != null) {
            NoticasIcons.IconView close = new NoticasIcons.IconView(ctx, "close", 20f, p.muted);
            close.setContentDescription("Close");
            close.setOnClickListener(v -> onClose.run());
            header.addView(close, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));
        }

        root.addView(header);
        root.addView(divider(ctx, p.selection));
        return root;
    }

    private static View buildSettingsRootPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Settings", false, null, dlg::dismiss);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 32));
        scroll.addView(body);

        // Account card (when authenticated & signed in)
        if (host.isAuthenticated() && host.isSignedIn()) {
            String name = host.accountName();
            String email = host.accountEmail();
            String display = (name != null && !name.trim().isEmpty()) ? name.trim() : email;
            String initial = !display.isEmpty() ? display.substring(0, 1).toUpperCase(Locale.ROOT) : "N";

            LinearLayout profileRow = new LinearLayout(ctx);
            profileRow.setOrientation(LinearLayout.HORIZONTAL);
            profileRow.setGravity(Gravity.CENTER_VERTICAL);
            profileRow.setMinimumHeight(UiStyle.dp(ctx, 56));
            profileRow.setPadding(UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 10));
            profileRow.setBackground(UiStyle.sharpBox(p.surface, p.selection, UiStyle.dp(ctx, 1)));

            TextView avatar = new TextView(ctx);
            avatar.setText(initial);
            avatar.setTypeface(fonts.bold);
            avatar.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            avatar.setTextColor(p.primaryInk);
            avatar.setBackgroundColor(p.primaryFill);
            avatar.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 32), UiStyle.dp(ctx, 32));
            alp.rightMargin = UiStyle.dp(ctx, 12);
            profileRow.addView(avatar, alp);

            LinearLayout textCol = new LinearLayout(ctx);
            textCol.setOrientation(LinearLayout.VERTICAL);
            TextView primary = new TextView(ctx);
            primary.setText(display);
            primary.setTypeface(fonts.semiBold);
            primary.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            primary.setTextColor(p.foreground);
            primary.setSingleLine(true);
            primary.setEllipsize(TextUtils.TruncateAt.END);
            textCol.addView(primary);

            if (!display.equals(email) && !email.isEmpty()) {
                TextView sub = new TextView(ctx);
                sub.setText(email);
                sub.setTypeface(fonts.regular);
                sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                sub.setTextColor(p.muted);
                sub.setSingleLine(true);
                sub.setEllipsize(TextUtils.TruncateAt.END);
                textCol.addView(sub);
            }
            profileRow.addView(textCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            if (host.pendingOffersCount() > 0) {
                TextView badge = new TextView(ctx);
                badge.setText(String.valueOf(host.pendingOffersCount()));
                badge.setTypeface(fonts.bold);
                badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
                badge.setTextColor(p.primaryInk);
                badge.setBackgroundColor(p.primaryFill);
                badge.setPadding(UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 2), UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 2));
                LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                blp.rightMargin = UiStyle.dp(ctx, 10);
                profileRow.addView(badge, blp);
            }

            profileRow.addView(new UiStyle.RightChevronView(ctx, p.quietIcon));
            profileRow.setOnClickListener(v -> pushPage(ctx, host, container, stack, dlg, "account"));
            body.addView(profileRow);
        }

        // Preferences
        body.addView(sectionHeader(ctx, p, fonts, "Preferences"));

        String modeLabel = "auto".equals(host.themeMode()) ? "Auto"
                : ("dark".equals(host.themeMode()) ? "Dark" : "Light");
        body.addView(navRowWithSwatch(ctx, p, fonts, "Appearance", modeLabel + " · " + p.label,
                () -> pushPage(ctx, host, container, stack, dlg, "appearance")));

        String dtSummary = (host.weekStartsMonday() ? "Mon" : "Sun") + " · " + (host.is24Hour() ? "24h" : "12h");
        body.addView(navRow(ctx, p, fonts, "Date & time", dtSummary,
                () -> pushPage(ctx, host, container, stack, dlg, "datetime")));

        body.addView(switchRow(ctx, p, fonts, "Sound effects", host.soundsEnabled(), checked -> {
            host.setSoundsEnabled(checked);
        }));

        body.addView(switchRow(ctx, p, fonts, "Haptic feedback", host.hapticsEnabled(), checked -> {
            host.setHapticsEnabled(checked);
        }));

        // Workspace & Data
        body.addView(sectionHeader(ctx, p, fonts, "Workspace"));

        JSONArray cats = host.currentBoard() != null ? host.currentBoard().optJSONArray("categories") : null;
        int catCount = cats != null ? cats.length() : 0;
        body.addView(navRow(ctx, p, fonts, "Manage categories", String.valueOf(catCount),
                () -> pushPage(ctx, host, container, stack, dlg, "categories")));

        JSONArray trash = host.currentBoard() != null ? host.currentBoard().optJSONArray("trash") : null;
        int trashCount = trash != null ? trash.length() : 0;
        body.addView(navRow(ctx, p, fonts, "Recently deleted", trashCount > 0 ? String.valueOf(trashCount) : "",
                () -> pushPage(ctx, host, container, stack, dlg, "trash")));

        body.addView(navRow(ctx, p, fonts, "Data & backups", "",
                () -> pushPage(ctx, host, container, stack, dlg, "data")));

        // Footer
        body.addView(sectionHeader(ctx, p, fonts, "App"));
        body.addView(navRow(ctx, p, fonts, "About Noticas", "v" + BuildConfig.VERSION_NAME,
                () -> pushPage(ctx, host, container, stack, dlg, "about")));

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    // ---- Account Sub-Page ----

    private static View buildAccountPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Account", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 32));
        scroll.addView(body);

        // Display name
        body.addView(fieldLabel(ctx, p, fonts, "Display name"));
        LinearLayout nameRow = new LinearLayout(ctx);
        nameRow.setOrientation(LinearLayout.HORIZONTAL);
        nameRow.setGravity(Gravity.CENTER_VERTICAL);
        EditText nameInput = styledInput(ctx, p, fonts, "Your name", host.accountName(), InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_WORDS);
        nameRow.addView(nameInput, new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 44), 1f));

        Button saveName = new Button(ctx);
        saveName.setText("Save");
        UiStyle.stylePrimaryButton(saveName, ctx, p, fonts);
        LinearLayout.LayoutParams snlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 44));
        snlp.leftMargin = UiStyle.dp(ctx, 8);
        saveName.setOnClickListener(v -> {
            String n = nameInput.getText().toString().trim();
            saveName.setEnabled(false);
            try {
                host.runShareAction(new JSONObject().put("type", "account_set_name").put("name", n), res -> {
                    saveName.setEnabled(true);
                    if (res.optBoolean("ok")) {
                        Toast.makeText(ctx, "Name updated", Toast.LENGTH_SHORT).show();
                    } else {
                        Toast.makeText(ctx, res.optString("error", "Could not update name"), Toast.LENGTH_LONG).show();
                    }
                });
            } catch (JSONException ignored) {}
        });
        nameRow.addView(saveName, snlp);
        body.addView(nameRow);

        // Email (read-only)
        body.addView(fieldLabel(ctx, p, fonts, "Email"));
        TextView emailVal = new TextView(ctx);
        emailVal.setText(host.accountEmail());
        emailVal.setTypeface(fonts.regular);
        emailVal.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        emailVal.setTextColor(p.muted);
        emailVal.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10));
        emailVal.setBackground(UiStyle.sharpBox(p.surface, p.selection, UiStyle.dp(ctx, 1)));
        body.addView(emailVal);

        // Sharing invites
        body.addView(sectionHeader(ctx, p, fonts, "Sharing"));
        int invites = host.pendingOffersCount();
        body.addView(navRow(ctx, p, fonts, "Sharing invites", invites > 0 ? String.valueOf(invites) : "None", () -> {
            dlg.dismiss();
            host.openSharingOffers();
        }));

        // Recovery code
        body.addView(sectionHeader(ctx, p, fonts, "Recovery code"));
        TextView recoveryStatus = new TextView(ctx);
        recoveryStatus.setText("Checking recovery code status…");
        recoveryStatus.setTypeface(fonts.regular);
        recoveryStatus.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        recoveryStatus.setTextColor(p.muted);
        body.addView(recoveryStatus);

        Button genRecovery = new Button(ctx);
        genRecovery.setText("Generate recovery code");
        UiStyle.styleSecondaryButton(genRecovery, ctx, p, fonts);
        LinearLayout.LayoutParams glp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        glp.topMargin = UiStyle.dp(ctx, 10);
        body.addView(genRecovery, glp);

        try {
            host.runShareAction(new JSONObject().put("type", "account_recovery_status"), res -> {
                if (res.optBoolean("ok")) {
                    boolean has = res.optBoolean("hasRecoveryCode");
                    recoveryStatus.setText(has
                            ? "A recovery code is set for this account. Generating a new one replaces the old code."
                            : "No recovery code set yet. Generate one so you can recover your encrypted data if you forget your password.");
                    genRecovery.setText(has ? "Replace recovery code" : "Generate recovery code");
                } else {
                    recoveryStatus.setText("Could not check recovery code status while offline.");
                }
            });
        } catch (JSONException ignored) {}

        genRecovery.setOnClickListener(v -> {
            genRecovery.setEnabled(false);
            host.requestGenerateRecoveryCode(res -> {
                genRecovery.setEnabled(true);
                if (res.optBoolean("ok")) {
                    String code = res.optString("code", "");
                    recoveryStatus.setText("A recovery code is set for this account.");
                    genRecovery.setText("Replace recovery code");
                    showRecoveryCodeModal(ctx, p, fonts, code);
                } else {
                    Toast.makeText(ctx, res.optString("error", "Could not generate recovery code"), Toast.LENGTH_LONG).show();
                }
            });
        });

        // Change password
        body.addView(sectionHeader(ctx, p, fonts, "Password"));
        EditText curPw = styledInput(ctx, p, fonts, "Current password", "", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        body.addView(curPw, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 44)));

        EditText newPw = styledInput(ctx, p, fonts, "New password (min 8 chars)", "", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        LinearLayout.LayoutParams nplp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 44));
        nplp.topMargin = UiStyle.dp(ctx, 8);
        body.addView(newPw, nplp);

        Button changePwBtn = new Button(ctx);
        changePwBtn.setText("Change password");
        UiStyle.styleSecondaryButton(changePwBtn, ctx, p, fonts);
        LinearLayout.LayoutParams cplp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cplp.topMargin = UiStyle.dp(ctx, 10);
        changePwBtn.setOnClickListener(v -> {
            String cp = curPw.getText().toString();
            String np = newPw.getText().toString();
            if (cp.isEmpty() || np.length() < 8) {
                Toast.makeText(ctx, "Enter current password and a new password (8+ characters).", Toast.LENGTH_SHORT).show();
                return;
            }
            changePwBtn.setEnabled(false);
            try {
                host.runShareAction(new JSONObject()
                        .put("type", "account_change_password")
                        .put("currentPassword", cp)
                        .put("newPassword", np), res -> {
                    changePwBtn.setEnabled(true);
                    if (res.optBoolean("ok")) {
                        curPw.setText("");
                        newPw.setText("");
                        Toast.makeText(ctx, "Password updated", Toast.LENGTH_SHORT).show();
                    } else {
                        Toast.makeText(ctx, res.optString("error", "Could not change password"), Toast.LENGTH_LONG).show();
                    }
                });
            } catch (JSONException ignored) {}
        });
        body.addView(changePwBtn, cplp);

        // Sign out & Delete account
        body.addView(sectionHeader(ctx, p, fonts, "Session"));
        Button signOutBtn = new Button(ctx);
        signOutBtn.setText("Sign out");
        UiStyle.styleSecondaryButton(signOutBtn, ctx, p, fonts);
        signOutBtn.setOnClickListener(v -> {
            String msg = host.hasPendingSync()
                    ? "You have local changes that have not synced yet. Signing out will discard unsynced changes on this device."
                    : "Sign out of " + host.accountEmail() + " on this device?";
            UiStyle.showConfirmDialog(ctx, p, fonts, "Sign out", msg, "Cancel", "Sign out", host.hasPendingSync(), () -> {
                dlg.dismiss();
                host.requestSignOut();
            });
        });
        body.addView(signOutBtn, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 44)));

        Button deleteAccBtn = new Button(ctx);
        deleteAccBtn.setText("Delete account");
        UiStyle.styleDangerButton(deleteAccBtn, ctx, p, fonts);
        LinearLayout.LayoutParams dalp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 44));
        dalp.topMargin = UiStyle.dp(ctx, 12);
        deleteAccBtn.setOnClickListener(v -> UiStyle.showConfirmDialog(
                ctx, p, fonts,
                "Delete account",
                "This permanently deletes your Noticas account and all encrypted data in the cloud. This cannot be undone.",
                "Cancel", "Delete account", true, () -> {
                    try {
                        host.runShareAction(new JSONObject().put("type", "account_delete"), res -> {
                            if (res.optBoolean("ok")) {
                                dlg.dismiss();
                                Toast.makeText(ctx, "Account deleted", Toast.LENGTH_LONG).show();
                            } else {
                                Toast.makeText(ctx, res.optString("error", "Could not delete account"), Toast.LENGTH_LONG).show();
                            }
                        });
                    } catch (JSONException ignored) {}
                }));
        body.addView(deleteAccBtn, dalp);

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    private static void showRecoveryCodeModal(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String code) {
        Dialog d = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar);
        d.setCancelable(false);

        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackground(UiStyle.sharpBox(p.background, p.accent, UiStyle.dp(ctx, 2)));
        root.setPadding(UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 20));

        TextView title = new TextView(ctx);
        title.setText("Save your recovery code");
        title.setTypeface(fonts.bold);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        title.setTextColor(p.foreground);
        root.addView(title);

        TextView desc = new TextView(ctx);
        desc.setText("Store this code somewhere safe. It is only shown once and lets you recover your encrypted tasks if you forget your password.");
        desc.setTypeface(fonts.regular);
        desc.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        desc.setTextColor(p.muted);
        desc.setPadding(0, UiStyle.dp(ctx, 10), 0, UiStyle.dp(ctx, 14));
        root.addView(desc);

        TextView codeBox = new TextView(ctx);
        codeBox.setText(code);
        codeBox.setTypeface(fonts.bold);
        codeBox.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        codeBox.setTextColor(p.foreground);
        codeBox.setTextIsSelectable(true);
        codeBox.setBackground(UiStyle.sharpBox(p.surface, p.accent, UiStyle.dp(ctx, 1)));
        codeBox.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12));
        root.addView(codeBox);

        Button copyBtn = new Button(ctx);
        copyBtn.setText("Copy code");
        UiStyle.styleSecondaryButton(copyBtn, ctx, p, fonts);
        copyBtn.setOnClickListener(v -> {
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(ClipData.newPlainText("Noticas recovery code", code));
                Toast.makeText(ctx, "Recovery code copied", Toast.LENGTH_SHORT).show();
            }
        });
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.topMargin = UiStyle.dp(ctx, 10);
        root.addView(copyBtn, clp);

        CheckBox ack = new CheckBox(ctx);
        ack.setText("I have saved this recovery code");
        ack.setTypeface(fonts.regular);
        ack.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        ack.setTextColor(p.foreground);
        LinearLayout.LayoutParams klp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        klp.topMargin = UiStyle.dp(ctx, 14);
        root.addView(ack, klp);

        Button doneBtn = new Button(ctx);
        doneBtn.setText("Done");
        UiStyle.stylePrimaryButton(doneBtn, ctx, p, fonts);
        doneBtn.setEnabled(false);
        doneBtn.setAlpha(0.45f);
        ack.setOnCheckedChangeListener((b, isChecked) -> {
            doneBtn.setEnabled(isChecked);
            doneBtn.setAlpha(isChecked ? 1f : 0.45f);
        });
        doneBtn.setOnClickListener(v -> d.dismiss());
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        dlp.gravity = Gravity.END;
        dlp.topMargin = UiStyle.dp(ctx, 14);
        root.addView(doneBtn, dlp);

        d.setContentView(root);
        Window w = d.getWindow();
        if (w != null) {
            int maxW = Math.min(ctx.getResources().getDisplayMetrics().widthPixels - UiStyle.dp(ctx, 40), UiStyle.dp(ctx, 360));
            w.setLayout(maxW, ViewGroup.LayoutParams.WRAP_CONTENT);
            w.setBackgroundDrawable(new ColorDrawable(0x00000000));
            w.setDimAmount(0.5f);
        }
        d.show();
    }

    // ---- Appearance Sub-Page (Mode + 25 Mini-Board Preview Cards + Tablet List Width) ----

    private static View buildAppearancePage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        boolean standalone = stack.size() == 1;
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Appearance", !standalone,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(UiStyle.dp(ctx, 18), UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 18), UiStyle.dp(ctx, 32));
        scroll.addView(body);

        // Mode segmented buttons: Auto / Light / Dark
        body.addView(fieldLabel(ctx, p, fonts, "Mode"));
        LinearLayout modeRow = new LinearLayout(ctx);
        modeRow.setOrientation(LinearLayout.HORIZONTAL);
        String[] modeIds = {"auto", "light", "dark"};
        String[] modeLabels = {"Auto", "Light", "Dark"};
        String[] modeIcons = {"monitor", "sun", "moon"};
        for (int i = 0; i < modeIds.length; i++) {
            final String mId = modeIds[i];
            boolean selected = mId.equals(host.themeMode());
            LinearLayout cell = new LinearLayout(ctx);
            cell.setOrientation(LinearLayout.HORIZONTAL);
            cell.setGravity(Gravity.CENTER);
            cell.setMinimumHeight(UiStyle.dp(ctx, 44));
            cell.setBackground(UiStyle.sharpBox(
                    selected ? p.accentTint : p.surface,
                    selected ? p.accent : p.selection,
                    UiStyle.dp(ctx, selected ? 2 : 1)));

            NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, modeIcons[i], 16f, selected ? p.accentText : p.muted);
            LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16));
            ilp.rightMargin = UiStyle.dp(ctx, 6);
            cell.addView(ic, ilp);

            TextView lbl = new TextView(ctx);
            lbl.setText(modeLabels[i]);
            lbl.setTypeface(selected ? fonts.bold : fonts.regular);
            lbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            lbl.setTextColor(selected ? p.foreground : p.muted);
            cell.addView(lbl);

            cell.setOnClickListener(v -> {
                if (host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                host.setTheme(mId, host.lightTheme(), host.darkTheme());
                renderSettingsTop(ctx, host, container, stack, dlg, false);
            });

            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 44), 1f);
            if (i > 0) clp.leftMargin = UiStyle.dp(ctx, 8);
            modeRow.addView(cell, clp);
        }
        body.addView(modeRow);

        // Light themes (6)
        body.addView(sectionHeader(ctx, p, fonts, "Light theme"));
        body.addView(buildThemePreviewGrid(ctx, host, ThemePalette.LIGHT_IDS, host.lightTheme(), false,
                chosenId -> {
                    host.setTheme(host.themeMode(), chosenId, host.darkTheme());
                    renderSettingsTop(ctx, host, container, stack, dlg, false);
                }));

        // Dark themes (19)
        body.addView(sectionHeader(ctx, p, fonts, "Dark theme"));
        body.addView(buildThemePreviewGrid(ctx, host, ThemePalette.DARK_IDS, host.darkTheme(), true,
                chosenId -> {
                    host.setTheme(host.themeMode(), host.lightTheme(), chosenId);
                    renderSettingsTop(ctx, host, container, stack, dlg, false);
                }));

        // Tablet list width
        if (host.isTabletMode()) {
            body.addView(sectionHeader(ctx, p, fonts, "List width"));
            LinearLayout wRow = new LinearLayout(ctx);
            wRow.setOrientation(LinearLayout.HORIZONTAL);
            String[] wIds = {"standard", "wide"};
            String[] wLabels = {"Standard", "Wide"};
            for (int i = 0; i < wIds.length; i++) {
                final String wid = wIds[i];
                boolean sel = wid.equals(host.listWidth());
                TextView pill = new TextView(ctx);
                pill.setText(wLabels[i]);
                pill.setTypeface(sel ? fonts.bold : fonts.regular);
                pill.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                pill.setTextColor(sel ? p.foreground : p.muted);
                pill.setGravity(Gravity.CENTER);
                pill.setBackground(UiStyle.sharpBox(sel ? p.accentTint : p.surface, sel ? p.accent : p.selection, UiStyle.dp(ctx, sel ? 2 : 1)));
                pill.setOnClickListener(v -> {
                    host.setListWidth(wid);
                    renderSettingsTop(ctx, host, container, stack, dlg, false);
                });
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 42), 1f);
                if (i > 0) lp.leftMargin = UiStyle.dp(ctx, 8);
                wRow.addView(pill, lp);
            }
            body.addView(wRow);
        }

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    private static View buildThemePreviewGrid(
            Context ctx, Host host, String[] ids, String activeId, boolean isDarkGroup, Consumer<String> onPick) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        int cols = 3;
        LinearLayout grid = new LinearLayout(ctx);
        grid.setOrientation(LinearLayout.VERTICAL);

        for (int i = 0; i < ids.length; i += cols) {
            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(LinearLayout.HORIZONTAL);
            for (int c = 0; c < cols; c++) {
                int idx = i + c;
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                if (c > 0) clp.leftMargin = UiStyle.dp(ctx, 8);
                if (idx >= ids.length) {
                    row.addView(new View(ctx), clp);
                    continue;
                }
                ThemePalette tp = ThemePalette.byId(ids[idx]);
                boolean selected = tp.id.equals(activeId);

                LinearLayout card = new LinearLayout(ctx);
                card.setOrientation(LinearLayout.VERTICAL);
                card.setPadding(UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 6));
                card.setBackground(UiStyle.sharpBox(
                        selected ? p.accentTint : 0x00000000,
                        selected ? p.accent : p.selection,
                        UiStyle.dp(ctx, selected ? 2 : 1)));

                MiniBoardPreviewView preview = new MiniBoardPreviewView(ctx, tp);
                card.addView(preview, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 56)));

                TextView name = new TextView(ctx);
                name.setText(tp.label);
                name.setTypeface(selected ? fonts.bold : fonts.regular);
                name.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
                name.setTextColor(selected ? p.foreground : p.muted);
                name.setSingleLine(true);
                name.setEllipsize(TextUtils.TruncateAt.END);
                name.setPadding(UiStyle.dp(ctx, 2), UiStyle.dp(ctx, 5), UiStyle.dp(ctx, 2), 0);
                card.addView(name);

                card.setOnClickListener(v -> {
                    if (host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                    onPick.accept(tp.id);
                });
                row.addView(card, clp);
            }
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            if (i > 0) rlp.topMargin = UiStyle.dp(ctx, 8);
            grid.addView(row, rlp);
        }
        return grid;
    }

    /** Visual mini-board preview swatch for each of the 25 Omarchy themes. */
    private static final class MiniBoardPreviewView extends View {
        private final ThemePalette tp;
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

        MiniBoardPreviewView(Context ctx, ThemePalette tp) {
            super(ctx);
            this.tp = tp;
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float w = getWidth();
            float h = getHeight();
            if (w <= 0 || h <= 0) return;

            // Paper background
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(tp.background);
            canvas.drawRect(0, 0, w, h, paint);

            // Surface top bar
            float barH = h * 0.22f;
            paint.setColor(tp.surface);
            canvas.drawRect(0, 0, w, barH, paint);

            // Accent active tab underline
            paint.setColor(tp.accent);
            canvas.drawRect(w * 0.08f, barH - h * 0.05f, w * 0.36f, barH, paint);

            // Two mini task rows
            float pad = w * 0.08f;
            float row1Y = barH + h * 0.14f;
            float box = h * 0.14f;

            // Row 1: accent checkbox + ink line
            paint.setColor(tp.accent);
            canvas.drawRect(pad, row1Y, pad + box, row1Y + box, paint);
            paint.setColor(tp.foreground);
            canvas.drawRect(pad + box + pad * 0.6f, row1Y + box * 0.25f, w * 0.78f, row1Y + box * 0.75f, paint);

            // Row 2: muted border checkbox + subtle line
            float row2Y = row1Y + box + h * 0.14f;
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(Math.max(1f, h * 0.03f));
            paint.setColor(tp.muted);
            canvas.drawRect(pad, row2Y, pad + box, row2Y + box, paint);
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(tp.subtle);
            canvas.drawRect(pad + box + pad * 0.6f, row2Y + box * 0.25f, w * 0.62f, row2Y + box * 0.75f, paint);

            // Sharp mini FAB bottom-right
            float fab = h * 0.22f;
            paint.setColor(tp.primaryFill);
            canvas.drawRect(w - pad - fab, h - pad - fab, w - pad, h - pad, paint);
        }
    }

    // ---- Date & Time Sub-Page ----

    private static View buildDateTimePage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Date & time", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);

        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 24));

        body.addView(fieldLabel(ctx, p, fonts, "Week starts on"));
        LinearLayout weekRow = new LinearLayout(ctx);
        weekRow.setOrientation(LinearLayout.HORIZONTAL);
        weekRow.addView(choicePill(ctx, p, fonts, "Monday", host.weekStartsMonday(), () -> {
            host.setWeekStartsMonday(true);
            renderSettingsTop(ctx, host, container, stack, dlg, false);
        }), new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 44), 1f));
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 44), 1f);
        slp.leftMargin = UiStyle.dp(ctx, 8);
        weekRow.addView(choicePill(ctx, p, fonts, "Sunday", !host.weekStartsMonday(), () -> {
            host.setWeekStartsMonday(false);
            renderSettingsTop(ctx, host, container, stack, dlg, false);
        }), slp);
        body.addView(weekRow);

        body.addView(sectionHeader(ctx, p, fonts, "Time format"));
        LinearLayout timeRow = new LinearLayout(ctx);
        timeRow.setOrientation(LinearLayout.HORIZONTAL);
        timeRow.addView(choicePill(ctx, p, fonts, "12-hour (3:30 PM)", !host.is24Hour(), () -> {
            host.setIs24Hour(false);
            renderSettingsTop(ctx, host, container, stack, dlg, false);
        }), new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 44), 1f));
        LinearLayout.LayoutParams t2lp = new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 44), 1f);
        t2lp.leftMargin = UiStyle.dp(ctx, 8);
        timeRow.addView(choicePill(ctx, p, fonts, "24-hour (15:30)", host.is24Hour(), () -> {
            host.setIs24Hour(true);
            renderSettingsTop(ctx, host, container, stack, dlg, false);
        }), t2lp);
        body.addView(timeRow);

        shell.addView(body);
        return shell;
    }

    // ---- Recently Deleted Sub-Page ----

    private static View buildTrashPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Recently deleted", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 32));
        scroll.addView(body);

        TextView note = new TextView(ctx);
        note.setText("Deleted tasks, notes, lists, and categories stay here for 30 days before being permanently removed.");
        note.setTypeface(fonts.regular);
        note.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        note.setTextColor(p.muted);
        body.addView(note);

        JSONArray trash = host.currentBoard() != null ? host.currentBoard().optJSONArray("trash") : null;
        if (trash == null || trash.length() == 0) {
            TextView empty = new TextView(ctx);
            empty.setText("Recently deleted is empty.");
            empty.setTypeface(fonts.regular);
            empty.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            empty.setTextColor(p.subtle);
            empty.setPadding(0, UiStyle.dp(ctx, 32), 0, 0);
            body.addView(empty);
        } else {
            Button emptyAll = new Button(ctx);
            emptyAll.setText("Empty Recently deleted");
            UiStyle.styleDangerButton(emptyAll, ctx, p, fonts);
            LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            elp.topMargin = UiStyle.dp(ctx, 14);
            elp.bottomMargin = UiStyle.dp(ctx, 14);
            emptyAll.setOnClickListener(v -> UiStyle.showConfirmDialog(
                    ctx, p, fonts,
                    "Empty Recently deleted",
                    "Permanently delete all " + trash.length() + " items? This cannot be undone.",
                    "Cancel", "Empty", true, () -> {
                        try {
                            host.dispatch(new JSONObject().put("type", "trash.empty"));
                            body.postDelayed(() -> renderSettingsTop(ctx, host, container, stack, dlg, false), 120);
                        } catch (JSONException ignored) {}
                    }));
            body.addView(emptyAll, elp);

            for (int i = 0; i < trash.length(); i++) {
                JSONObject item = trash.optJSONObject(i);
                if (item == null) continue;
                String id = item.optString("id");
                String kind = item.optString("kind", "task");
                String title = item.optString("title", item.optString("name", "(untitled)"));
                String catName = item.optString("categoryName", "");
                String listName = item.optString("listName", "");
                String crumb = !catName.isEmpty() && !listName.isEmpty()
                        ? catName + " › " + listName
                        : (!catName.isEmpty() ? catName : listName);

                LinearLayout row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 10));
                row.setBackground(UiStyle.sharpBox(p.surface, p.selection, UiStyle.dp(ctx, 1)));

                String iconName = "category".equals(kind) ? "folder" : ("note".equals(kind) ? "notes" : "clipboard");
                NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, iconName, 16f, p.muted);
                LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 18), UiStyle.dp(ctx, 18));
                ilp.rightMargin = UiStyle.dp(ctx, 10);
                row.addView(ic, ilp);

                LinearLayout col = new LinearLayout(ctx);
                col.setOrientation(LinearLayout.VERTICAL);
                TextView tv = new TextView(ctx);
                tv.setText(title);
                tv.setTypeface(fonts.medium);
                tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
                tv.setTextColor(p.foreground);
                tv.setSingleLine(true);
                tv.setEllipsize(TextUtils.TruncateAt.END);
                col.addView(tv);
                if (!crumb.isEmpty()) {
                    TextView cv = new TextView(ctx);
                    cv.setText(crumb);
                    cv.setTypeface(fonts.regular);
                    cv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
                    cv.setTextColor(p.subtle);
                    cv.setSingleLine(true);
                    col.addView(cv);
                }
                row.addView(col, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

                Button restore = new Button(ctx);
                restore.setText("Restore");
                UiStyle.styleTextButton(restore, ctx, p.accentText, fonts);
                restore.setOnClickListener(v -> {
                    try {
                        host.dispatch(new JSONObject().put("type", "trash.restore").put("id", id));
                        body.postDelayed(() -> renderSettingsTop(ctx, host, container, stack, dlg, false), 120);
                    } catch (JSONException ignored) {}
                });
                row.addView(restore);

                NoticasIcons.IconView del = new NoticasIcons.IconView(ctx, "trash", 16f, p.danger);
                del.setContentDescription("Delete forever");
                del.setOnClickListener(v -> {
                    try {
                        host.dispatch(new JSONObject().put("type", "trash.forget").put("id", id));
                        body.postDelayed(() -> renderSettingsTop(ctx, host, container, stack, dlg, false), 120);
                    } catch (JSONException ignored) {}
                });
                row.addView(del, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 40), UiStyle.dp(ctx, 40)));

                LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                rlp.topMargin = UiStyle.dp(ctx, 8);
                body.addView(row, rlp);
            }
        }

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    // ---- Data & Backups Sub-Page (Export, Restore, Google Tasks, 3-Segment Storage Meter) ----

    private static View buildDataPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Data & backups", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 32));
        scroll.addView(body);

        body.addView(fieldLabel(ctx, p, fonts, "Export"));
        body.addView(navRow(ctx, p, fonts, "Export backup (.zip)", "Full tasks, notes & images", () -> {
            dlg.dismiss();
            host.requestExportBackup("backup");
        }));
        body.addView(navRow(ctx, p, fonts, "Export as Markdown (.md)", "Plain text summary", () -> {
            dlg.dismiss();
            host.requestExportBackup("markdown");
        }));

        body.addView(sectionHeader(ctx, p, fonts, "Import"));
        body.addView(navRow(ctx, p, fonts, "Restore from backup", "Replace workspace from .zip/.json", () ->
                UiStyle.showConfirmDialog(ctx, p, fonts,
                        "Restore from backup",
                        "Restoring a Noticas backup replaces your current workspace. Export a backup first if you want to keep your current data.",
                        "Cancel", "Choose file", false, () -> {
                            dlg.dismiss();
                            host.requestImportBackup();
                        })));
        body.addView(navRow(ctx, p, fonts, "Import from Google Tasks", "Takeout Tasks.json", () ->
                UiStyle.showConfirmDialog(ctx, p, fonts,
                        "Import from Google Tasks",
                        "Select the Tasks.json file exported from Google Takeout. Lists and tasks will be added to your workspace.",
                        "Cancel", "Choose file", false, () -> {
                            dlg.dismiss();
                            host.requestImportBackup();
                        })));

        // Storage meter (3 segments out of 512 KB cloud board budget)
        body.addView(sectionHeader(ctx, p, fonts, "Storage"));
        StorageBreakdown sb = measureBoardStorage(host.currentBoard());
        final int budgetBytes = 512 * 1024;

        TextView summary = new TextView(ctx);
        summary.setText(String.format(Locale.US, "%s used of 512 KB", formatBytes(sb.total)));
        summary.setTypeface(fonts.medium);
        summary.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        summary.setTextColor(p.foreground);
        body.addView(summary);

        StorageBarView bar = new StorageBarView(ctx, p, sb.active, sb.completed, sb.trash, budgetBytes);
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 8));
        blp.topMargin = UiStyle.dp(ctx, 10);
        blp.bottomMargin = UiStyle.dp(ctx, 10);
        body.addView(bar, blp);

        TextView legend = new TextView(ctx);
        legend.setText(String.format(Locale.US,
                "Active: %s  ·  Completed: %s  ·  Trash: %s",
                formatBytes(sb.active), formatBytes(sb.completed), formatBytes(sb.trash)));
        legend.setTypeface(fonts.regular);
        legend.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        legend.setTextColor(p.muted);
        body.addView(legend);

        LinearLayout cleanRow = new LinearLayout(ctx);
        cleanRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams crlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        crlp.topMargin = UiStyle.dp(ctx, 14);

        Button cleanCompleted = new Button(ctx);
        cleanCompleted.setText("Delete completed");
        UiStyle.styleSecondaryButton(cleanCompleted, ctx, p, fonts);
        cleanCompleted.setOnClickListener(v -> UiStyle.showConfirmDialog(
                ctx, p, fonts, "Delete all completed tasks",
                "Move all completed tasks across all personal lists to Recently deleted?",
                "Cancel", "Delete", true, () -> {
                    clearAllCompleted(host);
                    body.postDelayed(() -> renderSettingsTop(ctx, host, container, stack, dlg, false), 140);
                }));
        cleanRow.addView(cleanCompleted);

        Button emptyTrash = new Button(ctx);
        emptyTrash.setText("Empty trash");
        UiStyle.styleSecondaryButton(emptyTrash, ctx, p, fonts);
        LinearLayout.LayoutParams etlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        etlp.leftMargin = UiStyle.dp(ctx, 8);
        emptyTrash.setOnClickListener(v -> UiStyle.showConfirmDialog(
                ctx, p, fonts, "Empty Recently deleted",
                "Permanently delete all items in Recently deleted?",
                "Cancel", "Empty", true, () -> {
                    try {
                        host.dispatch(new JSONObject().put("type", "trash.empty"));
                        body.postDelayed(() -> renderSettingsTop(ctx, host, container, stack, dlg, false), 140);
                    } catch (JSONException ignored) {}
                }));
        cleanRow.addView(emptyTrash, etlp);
        body.addView(cleanRow, crlp);

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    private static void clearAllCompleted(Host host) {
        JSONObject board = host.currentBoard();
        if (board == null) return;
        JSONArray cats = board.optJSONArray("categories");
        if (cats == null) return;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            JSONArray lists = c != null ? c.optJSONArray("lists") : null;
            if (lists == null) continue;
            for (int j = 0; j < lists.length(); j++) {
                JSONObject l = lists.optJSONObject(j);
                if (l == null || "notes".equals(l.optString("kind"))) continue;
                try {
                    host.dispatch(new JSONObject().put("type", "task.clearCompleted").put("listId", l.optString("id")));
                } catch (JSONException ignored) {}
            }
        }
    }

    private static final class StorageBreakdown {
        int active, completed, trash, total;
    }

    private static StorageBreakdown measureBoardStorage(JSONObject board) {
        StorageBreakdown sb = new StorageBreakdown();
        if (board == null) return sb;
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
        if (tr != null) sb.trash = tr.toString().getBytes(StandardCharsets.UTF_8).length;
        sb.total = board.toString().getBytes(StandardCharsets.UTF_8).length;
        return sb;
    }

    private static String formatBytes(int b) {
        if (b < 1024) return b + " B";
        return String.format(Locale.US, "%.1f KB", b / 1024f);
    }

    private static final class StorageBarView extends View {
        private final ThemePalette p;
        private final int active, completed, trash, budget;
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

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
            paint.setColor(p.selection);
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
                paint.setColor(p.muted);
                canvas.drawRect(x, 0, x + cw, h, paint);
                x += cw;
            }
            float tw = Math.min(w - x, w * (trash / (float) budget));
            if (tw > 0) {
                paint.setColor(p.danger);
                canvas.drawRect(x, 0, x + tw, h, paint);
            }
        }
    }

    // ---- About Sub-Page ----

    private static View buildAboutPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "About Noticas", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);

        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setGravity(Gravity.CENTER_HORIZONTAL);
        body.setPadding(UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 40), UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 24));

        body.addView(NoticasIcons.brandMarkView(ctx, 44));

        TextView name = new TextView(ctx);
        name.setText("Noticas");
        name.setTypeface(fonts.bold);
        name.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        name.setTextColor(p.foreground);
        name.setPadding(0, UiStyle.dp(ctx, 14), 0, UiStyle.dp(ctx, 4));
        body.addView(name);

        TextView ver = new TextView(ctx);
        ver.setText("Version " + BuildConfig.VERSION_NAME + " (" + BuildConfig.VERSION_CODE + ")");
        ver.setTypeface(fonts.regular);
        ver.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        ver.setTextColor(p.muted);
        body.addView(ver);

        TextView desc = new TextView(ctx);
        desc.setText("End-to-end encrypted tasks & notes.\nNative Android + Rust core.");
        desc.setTypeface(fonts.regular);
        desc.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        desc.setTextColor(p.subtle);
        desc.setGravity(Gravity.CENTER);
        desc.setPadding(0, UiStyle.dp(ctx, 18), 0, 0);
        body.addView(desc);

        shell.addView(body);
        return shell;
    }

    // =========================================================================
    // 2. MANAGE CATEGORIES (in Settings + standalone slide-up) & 50-ICON EDITOR
    // =========================================================================

    static void showCategoryManagerSlideUp(Context ctx, Host host) {
        ThemePalette p = host.palette();
        Dialog dlg = UiStyle.createFullScreenDialog(ctx, p.background, WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Categories", false, null, dlg::dismiss);
        shell.addView(buildCategoryManagerBody(ctx, host, dlg::dismiss, () -> {
            dlg.dismiss();
            showCategoryManagerSlideUp(ctx, host);
        }), new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        dlg.setContentView(shell);
        dlg.show();
    }

    private static View buildCategoriesPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Categories", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        shell.addView(buildCategoryManagerBody(ctx, host, dlg::dismiss,
                () -> renderSettingsTop(ctx, host, container, stack, dlg, false)),
                new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    private static View buildCategoryManagerBody(
            Context ctx, Host host, Runnable closeParent, Runnable refreshSelf) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();

        LinearLayout wrap = new LinearLayout(ctx);
        wrap.setOrientation(LinearLayout.VERTICAL);

        final List<JSONObject> items = new ArrayList<>();
        JSONArray cats = host.currentBoard() != null ? host.currentBoard().optJSONArray("categories") : null;
        if (cats != null) {
            for (int i = 0; i < cats.length(); i++) {
                JSONObject c = cats.optJSONObject(i);
                if (c != null) items.add(c);
            }
        }

        RecyclerView rv = new RecyclerView(ctx);
        rv.setLayoutManager(new LinearLayoutManager(ctx));
        final ItemTouchHelper[] helperRef = new ItemTouchHelper[1];

        RecyclerView.Adapter<RecyclerView.ViewHolder> adapter = new RecyclerView.Adapter<RecyclerView.ViewHolder>() {
            @NonNull
            @Override
            public RecyclerView.ViewHolder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
                LinearLayout row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setMinimumHeight(UiStyle.dp(ctx, 52));
                row.setPadding(UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 8), 0);
                row.setLayoutParams(new RecyclerView.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                return new RecyclerView.ViewHolder(row) {};
            }

            @Override
            public void onBindViewHolder(@NonNull RecyclerView.ViewHolder holder, int position) {
                JSONObject cat = items.get(position);
                LinearLayout row = (LinearLayout) holder.itemView;
                row.removeAllViews();
                row.setBackgroundColor(p.background);

                NoticasIcons.IconView grip = new NoticasIcons.IconView(ctx, "grip", 16f, p.quietIcon);
                grip.setOnTouchListener((v, ev) -> {
                    if (ev.getActionMasked() == MotionEvent.ACTION_DOWN && helperRef[0] != null) {
                        helperRef[0].startDrag(holder);
                    }
                    return false;
                });
                row.addView(grip, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 36), UiStyle.dp(ctx, 48)));

                NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, NoticasIcons.resolveCategoryIcon(cat), 18f, p.foreground);
                LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
                ilp.rightMargin = UiStyle.dp(ctx, 12);
                row.addView(ic, ilp);

                TextView name = new TextView(ctx);
                name.setText(cat.optString("name", "Category"));
                name.setTypeface(fonts.medium);
                name.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                name.setTextColor(p.foreground);
                name.setSingleLine(true);
                name.setEllipsize(TextUtils.TruncateAt.END);
                row.addView(name, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

                if (!cat.optString("sharedId").isEmpty()) {
                    NoticasIcons.IconView sh = new NoticasIcons.IconView(ctx, "people", 15f, p.accentText);
                    LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 24));
                    slp.rightMargin = UiStyle.dp(ctx, 4);
                    row.addView(sh, slp);
                }

                row.setOnClickListener(v -> showCategoryEditorDialog(ctx, host, cat, closeParent, refreshSelf));

                if (items.size() > 1) {
                    NoticasIcons.IconView del = new NoticasIcons.IconView(ctx, "trash", 16f, p.muted);
                    del.setContentDescription("Delete category");
                    del.setOnClickListener(v -> UiStyle.showConfirmDialog(
                            ctx, p, fonts,
                            "Delete category",
                            "Move “" + cat.optString("name") + "” and its lists to Recently deleted?",
                            "Cancel", "Delete", true, () -> {
                                try {
                                    host.dispatch(new JSONObject().put("type", "category.delete").put("id", cat.optString("id")));
                                    wrap.postDelayed(refreshSelf, 140);
                                } catch (JSONException ignored) {}
                            }));
                    row.addView(del, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));
                }
            }

            @Override
            public int getItemCount() { return items.size(); }
        };
        rv.setAdapter(adapter);

        ItemTouchHelper ith = new ItemTouchHelper(new ItemTouchHelper.SimpleCallback(
                ItemTouchHelper.UP | ItemTouchHelper.DOWN, 0) {
            private int draggedTo = -1;
            private String draggedId = null;

            @Override
            public boolean isLongPressDragEnabled() { return true; }

            @Override
            public boolean onMove(@NonNull RecyclerView r, @NonNull RecyclerView.ViewHolder vh, @NonNull RecyclerView.ViewHolder target) {
                int from = vh.getAdapterPosition();
                int to = target.getAdapterPosition();
                if (from < 0 || to < 0) return false;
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
                if (draggedId != null && draggedTo >= 0) {
                    try {
                        host.dispatch(new JSONObject()
                                .put("type", "category.move")
                                .put("id", draggedId)
                                .put("toIndex", draggedTo));
                    } catch (JSONException ignored) {}
                }
                draggedId = null;
                draggedTo = -1;
            }
        });
        ith.attachToRecyclerView(rv);
        helperRef[0] = ith;

        wrap.addView(rv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // Full-width filled "+ New category" CTA
        LinearLayout footer = new LinearLayout(ctx);
        footer.setPadding(UiStyle.dp(ctx, 18), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 18), UiStyle.dp(ctx, 18));
        Button newCat = new Button(ctx);
        newCat.setText("+ New category");
        UiStyle.styleFilledCtaButton(newCat, ctx, p, fonts);
        newCat.setOnClickListener(v -> showCategoryEditorDialog(ctx, host, null, closeParent, refreshSelf));
        footer.addView(newCat, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 46)));
        wrap.addView(footer);

        return wrap;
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

        Dialog d = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar);
        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackground(UiStyle.sharpBox(p.background, p.accent, UiStyle.dp(ctx, 2)));
        root.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16));

        TextView title = new TextView(ctx);
        title.setText(isEdit ? "Edit category" : "New category");
        title.setTypeface(fonts.bold);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        title.setTextColor(p.foreground);
        root.addView(title);

        EditText nameInput = styledInput(ctx, p, fonts, "Category name",
                isEdit ? existing.optString("name", "") : "",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        nameInput.setFilters(new InputFilter[]{new InputFilter.LengthFilter(40)});
        LinearLayout.LayoutParams nilp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 44));
        nilp.topMargin = UiStyle.dp(ctx, 12);
        root.addView(nameInput, nilp);

        TextView iconLabel = new TextView(ctx);
        iconLabel.setText("Icon");
        iconLabel.setTypeface(fonts.medium);
        iconLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        iconLabel.setTextColor(p.muted);
        iconLabel.setPadding(0, UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 6));
        root.addView(iconLabel);

        ScrollView iconScroll = new ScrollView(ctx);
        GridLayout iconGrid = new GridLayout(ctx);
        iconGrid.setColumnCount(7);
        iconScroll.addView(iconGrid);

        final List<FrameLayout> iconCells = new ArrayList<>();
        final Runnable refreshIconGrid = () -> {
            for (int i = 0; i < NoticasIcons.CATEGORY_ICONS.length; i++) {
                String icName = NoticasIcons.CATEGORY_ICONS[i];
                boolean sel = icName.equals(selectedIcon[0]);
                FrameLayout cell = iconCells.get(i);
                cell.setBackground(UiStyle.sharpBox(sel ? p.accentTint : 0x00000000, sel ? p.accent : 0x00000000, UiStyle.dp(ctx, sel ? 1 : 0)));
                ((NoticasIcons.IconView) cell.getChildAt(0)).setTint(sel ? p.accentText : p.muted);
            }
        };

        for (String icName : NoticasIcons.CATEGORY_ICONS) {
            FrameLayout cell = new FrameLayout(ctx);
            NoticasIcons.IconView iv = new NoticasIcons.IconView(ctx, icName, 18f, p.muted);
            cell.addView(iv, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER));
            cell.setOnClickListener(v -> {
                if (host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                selectedIcon[0] = icName;
                userPickedIcon[0] = true;
                refreshIconGrid.run();
            });
            GridLayout.LayoutParams glp = new GridLayout.LayoutParams();
            glp.width = UiStyle.dp(ctx, 40);
            glp.height = UiStyle.dp(ctx, 40);
            glp.setMargins(UiStyle.dp(ctx, 2), UiStyle.dp(ctx, 2), UiStyle.dp(ctx, 2), UiStyle.dp(ctx, 2));
            iconGrid.addView(cell, glp);
            iconCells.add(cell);
        }
        refreshIconGrid.run();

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

        root.addView(iconScroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 176)));

        // Sharing row when editing an existing category while signed in
        if (isEdit && host.isAuthenticated() && host.isSignedIn()) {
            Button shareBtn = new Button(ctx);
            boolean isShared = !existing.optString("sharedId").isEmpty();
            shareBtn.setText(isShared ? "Sharing…" : "Share category…");
            UiStyle.styleSecondaryButton(shareBtn, ctx, p, fonts);
            shareBtn.setOnClickListener(v -> {
                d.dismiss();
                if (closeParent != null) closeParent.run();
                host.openCategorySharing(existing);
            });
            LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 40));
            slp.topMargin = UiStyle.dp(ctx, 12);
            root.addView(shareBtn, slp);
        }

        // Actions
        LinearLayout actions = new LinearLayout(ctx);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        actions.setPadding(0, UiStyle.dp(ctx, 14), 0, 0);

        Button cancel = new Button(ctx);
        cancel.setText("Cancel");
        UiStyle.styleTextButton(cancel, ctx, p.foreground, fonts);
        cancel.setOnClickListener(v -> d.dismiss());
        actions.addView(cancel);

        Button save = new Button(ctx);
        save.setText(isEdit ? "Save" : "Create");
        UiStyle.stylePrimaryButton(save, ctx, p, fonts);
        LinearLayout.LayoutParams svlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        svlp.leftMargin = UiStyle.dp(ctx, 8);
        save.setOnClickListener(v -> {
            String name = nameInput.getText().toString().trim();
            if (name.isEmpty()) return;
            try {
                if (isEdit) {
                    String id = existing.optString("id");
                    if (!name.equals(existing.optString("name"))) {
                        host.dispatch(new JSONObject().put("type", "category.rename").put("id", id).put("name", name));
                    }
                    host.dispatch(new JSONObject().put("type", "category.icon").put("id", id).put("icon", selectedIcon[0]));
                } else {
                    host.dispatch(new JSONObject()
                            .put("type", "category.add")
                            .put("name", name)
                            .put("icon", selectedIcon[0]));
                }
            } catch (JSONException ignored) {}
            d.dismiss();
            if (onSaved != null) root.postDelayed(onSaved, 140);
        });
        actions.addView(save, svlp);
        root.addView(actions);

        d.setContentView(root);
        Window w = d.getWindow();
        if (w != null) {
            int maxW = Math.min(ctx.getResources().getDisplayMetrics().widthPixels - UiStyle.dp(ctx, 32), UiStyle.dp(ctx, 350));
            w.setLayout(maxW, ViewGroup.LayoutParams.WRAP_CONTENT);
            w.setBackgroundDrawable(new ColorDrawable(0x00000000));
            w.setDimAmount(0.45f);
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE);
        }
        d.show();
    }

    // =========================================================================
    // 3. FULL-SCREEN SEARCH (`#task-search-screen`)
    // =========================================================================

    static void showSearchScreen(Context ctx, Host host) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        Dialog dlg = UiStyle.createFullScreenDialog(ctx, p.background, WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(p.background);

        // Search bar header
        LinearLayout header = new LinearLayout(ctx);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10));

        NoticasIcons.IconView back = new NoticasIcons.IconView(ctx, "chevron-left", 24f, p.muted);
        back.setContentDescription("Back");
        back.setOnClickListener(v -> dlg.dismiss());
        header.addView(back, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 48)));

        FrameLayout inputWrap = new FrameLayout(ctx);
        inputWrap.setBackground(UiStyle.sharpBox(p.surface, p.selection, UiStyle.dp(ctx, 1)));
        EditText queryInput = new EditText(ctx);
        queryInput.setHint("Search tasks and notes");
        queryInput.setHintTextColor(p.subtle);
        queryInput.setTextColor(p.foreground);
        queryInput.setTypeface(fonts.regular);
        queryInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        queryInput.setBackground(null);
        queryInput.setSingleLine(true);
        queryInput.setImeOptions(EditorInfo.IME_ACTION_SEARCH);
        queryInput.setPadding(UiStyle.dp(ctx, 14), 0, UiStyle.dp(ctx, 44), 0);
        inputWrap.addView(queryInput, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 48)));

        NoticasIcons.IconView clearBtn = new NoticasIcons.IconView(ctx, "close", 16f, p.muted);
        clearBtn.setVisibility(View.GONE);
        clearBtn.setOnClickListener(v -> queryInput.setText(""));
        inputWrap.addView(clearBtn, new FrameLayout.LayoutParams(
                UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 48), Gravity.END | Gravity.CENTER_VERTICAL));

        header.addView(inputWrap, new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 48), 1f));
        root.addView(header);
        root.addView(divider(ctx, p.selection));

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout content = new LinearLayout(ctx);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 24));
        scroll.addView(content);
        root.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        final Runnable[] renderRef = new Runnable[1];
        renderRef[0] = () -> {
            content.removeAllViews();
            String q = queryInput.getText().toString().trim();
            clearBtn.setVisibility(q.isEmpty() ? View.GONE : View.VISIBLE);

            if (q.isEmpty()) {
                List<String> recents = host.recentSearches();
                if (recents.isEmpty()) {
                    TextView hint = new TextView(ctx);
                    hint.setText("Type to search across all categories and lists.");
                    hint.setTypeface(fonts.regular);
                    hint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                    hint.setTextColor(p.subtle);
                    hint.setPadding(UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 16), 0, 0);
                    content.addView(hint);
                    return;
                }
                LinearLayout rh = new LinearLayout(ctx);
                rh.setOrientation(LinearLayout.HORIZONTAL);
                rh.setGravity(Gravity.CENTER_VERTICAL);
                TextView lbl = new TextView(ctx);
                lbl.setText("Recent searches");
                lbl.setTypeface(fonts.medium);
                lbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                lbl.setTextColor(p.subtle);
                rh.addView(lbl, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                Button clearAll = new Button(ctx);
                clearAll.setText("Clear all");
                UiStyle.styleTextButton(clearAll, ctx, p.muted, fonts);
                clearAll.setOnClickListener(v -> {
                    host.clearRecentSearches();
                    renderRef[0].run();
                });
                rh.addView(clearAll);
                content.addView(rh);

                for (String rec : recents) {
                    LinearLayout row = new LinearLayout(ctx);
                    row.setOrientation(LinearLayout.HORIZONTAL);
                    row.setGravity(Gravity.CENTER_VERTICAL);
                    row.setMinimumHeight(UiStyle.dp(ctx, 46));
                    NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, "clock", 16f, p.quietIcon);
                    LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 18), UiStyle.dp(ctx, 18));
                    ilp.rightMargin = UiStyle.dp(ctx, 12);
                    row.addView(ic, ilp);
                    TextView tv = new TextView(ctx);
                    tv.setText(rec);
                    tv.setTypeface(fonts.regular);
                    tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
                    tv.setTextColor(p.foreground);
                    row.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                    row.setOnClickListener(v -> {
                        queryInput.setText(rec);
                        queryInput.setSelection(rec.length());
                    });
                    NoticasIcons.IconView rm = new NoticasIcons.IconView(ctx, "close", 14f, p.quietIcon);
                    rm.setOnClickListener(v -> {
                        host.removeRecentSearch(rec);
                        renderRef[0].run();
                    });
                    row.addView(rm, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 40), UiStyle.dp(ctx, 40)));
                    content.addView(row);
                }
                return;
            }

            JSONArray results = host.searchSync(q);
            if (results == null || results.length() == 0) {
                TextView empty = new TextView(ctx);
                empty.setText("No matches for “" + q + "”.");
                empty.setTypeface(fonts.regular);
                empty.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
                empty.setTextColor(p.subtle);
                empty.setPadding(UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 20), 0, 0);
                content.addView(empty);
                return;
            }

            for (int i = 0; i < results.length(); i++) {
                JSONObject r = results.optJSONObject(i);
                if (r == null) continue;
                String title = r.optString("title", "(untitled)");
                String notes = r.optString("notes", "");
                String catName = r.optString("categoryName", "");
                String listName = r.optString("listName", "");
                boolean done = r.optBoolean("done");
                boolean isNote = "notes".equals(r.optString("listKind"));

                LinearLayout card = new LinearLayout(ctx);
                card.setOrientation(LinearLayout.VERTICAL);
                card.setPadding(UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 12));
                card.setBackground(UiStyle.sharpBox(p.surface, p.selection, UiStyle.dp(ctx, 1)));

                TextView tv = new TextView(ctx);
                tv.setText(highlightMatches(title, q, p.yellow, p.yellowInk));
                tv.setTypeface(fonts.semiBold);
                tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
                tv.setTextColor(done ? p.subtle : p.foreground);
                card.addView(tv);

                if (!notes.trim().isEmpty()) {
                    TextView nv = new TextView(ctx);
                    nv.setText(highlightMatches(notes.trim().replace('\n', ' '), q, p.yellow, p.yellowInk));
                    nv.setTypeface(fonts.regular);
                    nv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                    nv.setTextColor(p.detailInk);
                    nv.setMaxLines(2);
                    nv.setEllipsize(TextUtils.TruncateAt.END);
                    nv.setPadding(0, UiStyle.dp(ctx, 4), 0, 0);
                    card.addView(nv);
                }

                String crumb = catName + " › " + listName + (done ? " · Completed" : "");
                TextView cv = new TextView(ctx);
                cv.setText(crumb);
                cv.setTypeface(fonts.regular);
                cv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
                cv.setTextColor(p.subtle);
                cv.setPadding(0, UiStyle.dp(ctx, 6), 0, 0);
                card.addView(cv);

                card.setOnClickListener(v -> {
                    host.saveRecentSearch(q);
                    dlg.dismiss();
                    host.jumpToItem(r.optString("categoryId"), r.optString("listId"), r.optString("taskId"), isNote);
                });

                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                if (i > 0) clp.topMargin = UiStyle.dp(ctx, 8);
                content.addView(card, clp);
            }
        };

        queryInput.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable s) { renderRef[0].run(); }
        });
        queryInput.setOnEditorActionListener((v, actionId, ev) -> {
            String q = queryInput.getText().toString().trim();
            if (!q.isEmpty()) host.saveRecentSearch(q);
            return true;
        });

        renderRef[0].run();
        dlg.setContentView(root);
        dlg.show();
        queryInput.requestFocus();
    }

    private static CharSequence highlightMatches(String text, String query, int bg, int fg) {
        if (text == null || query == null || query.isEmpty()) return text == null ? "" : text;
        SpannableString ss = new SpannableString(text);
        String lowerText = text.toLowerCase(Locale.ROOT);
        String lowerQuery = query.toLowerCase(Locale.ROOT);
        int idx = 0;
        while ((idx = lowerText.indexOf(lowerQuery, idx)) >= 0) {
            int end = idx + lowerQuery.length();
            ss.setSpan(new BackgroundColorSpan(bg), idx, end, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
            ss.setSpan(new ForegroundColorSpan(fg), idx, end, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
            idx = end;
        }
        return ss;
    }

    // =========================================================================
    // 4. FULL-SCREEN NEW LIST PAGE (`.new-list-page`)
    // =========================================================================

    static void showNewListScreen(Context ctx, Host host, String categoryId) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        final String[] chosenKind = {"tasks"};
        final EditText[] nameRef = new EditText[1];

        Dialog dlg = new Dialog(ctx, android.R.style.Theme_NoTitleBar) {
            @Override
            public void onBackPressed() {
                if (nameRef[0] != null && !nameRef[0].getText().toString().trim().isEmpty()) {
                    UiStyle.showConfirmDialog(ctx, p, fonts,
                            "Discard new list?", "You have unsaved changes.", "Keep editing", "Discard", true, this::dismiss);
                } else {
                    dismiss();
                }
            }
        };
        Window w = dlg.getWindow();
        if (w != null) {
            w.setBackgroundDrawable(new ColorDrawable(p.background));
            w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
            w.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            w.setStatusBarColor(p.background);
            w.setNavigationBarColor(p.background);
        }

        LinearLayout shell = buildSettingsPageShell(ctx, host, "New list", true, dlg::onBackPressed, null);

        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));

        body.addView(fieldLabel(ctx, p, fonts, "List name"));
        EditText nameInput = styledInput(ctx, p, fonts, "e.g. Groceries, Ideas…", "",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        nameInput.setFilters(new InputFilter[]{new InputFilter.LengthFilter(40)});
        nameRef[0] = nameInput;
        body.addView(nameInput, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 48)));

        body.addView(sectionHeader(ctx, p, fonts, "This list holds"));
        LinearLayout kindRow = new LinearLayout(ctx);
        kindRow.setOrientation(LinearLayout.HORIZONTAL);

        final TextView[] pills = new TextView[2];
        final Runnable refreshKind = () -> {
            boolean isTasks = "tasks".equals(chosenKind[0]);
            pills[0].setBackground(UiStyle.sharpBox(isTasks ? p.accentTint : p.surface, isTasks ? p.accent : p.selection, UiStyle.dp(ctx, isTasks ? 2 : 1)));
            pills[0].setTextColor(isTasks ? p.foreground : p.muted);
            pills[0].setTypeface(isTasks ? fonts.bold : fonts.regular);
            pills[1].setBackground(UiStyle.sharpBox(!isTasks ? p.accentTint : p.surface, !isTasks ? p.accent : p.selection, UiStyle.dp(ctx, !isTasks ? 2 : 1)));
            pills[1].setTextColor(!isTasks ? p.foreground : p.muted);
            pills[1].setTypeface(!isTasks ? fonts.bold : fonts.regular);
        };

        pills[0] = choicePill(ctx, p, fonts, "Tasks", true, () -> { chosenKind[0] = "tasks"; refreshKind.run(); });
        pills[1] = choicePill(ctx, p, fonts, "Notes", false, () -> { chosenKind[0] = "notes"; refreshKind.run(); });
        kindRow.addView(pills[0], new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 46), 1f));
        LinearLayout.LayoutParams nlp = new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 46), 1f);
        nlp.leftMargin = UiStyle.dp(ctx, 10);
        kindRow.addView(pills[1], nlp);
        body.addView(kindRow);

        shell.addView(body, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // Bottom-right "Create" primary button
        LinearLayout footer = new LinearLayout(ctx);
        footer.setOrientation(LinearLayout.HORIZONTAL);
        footer.setGravity(Gravity.END);
        footer.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));

        Button createBtn = new Button(ctx);
        createBtn.setText("Create");
        UiStyle.stylePrimaryButton(createBtn, ctx, p, fonts);
        createBtn.setOnClickListener(v -> {
            String name = nameInput.getText().toString().trim();
            if (name.isEmpty()) return;
            try {
                host.dispatch(new JSONObject()
                        .put("type", "list.add")
                        .put("categoryId", categoryId)
                        .put("name", name)
                        .put("kind", chosenKind[0]));
            } catch (JSONException ignored) {}
            dlg.dismiss();
        });
        footer.addView(createBtn);
        shell.addView(footer);

        dlg.setContentView(shell);
        dlg.show();
        nameInput.requestFocus();
    }

    // =========================================================================
    // SHARED ROW / INPUT HELPERS
    // =========================================================================

    private static View divider(Context ctx, int color) {
        View v = new View(ctx);
        v.setBackgroundColor(color);
        v.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 1)));
        return v;
    }

    private static TextView sectionHeader(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text) {
        TextView tv = new TextView(ctx);
        tv.setText(text.toUpperCase(Locale.ROOT));
        tv.setTypeface(fonts.semiBold);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        tv.setLetterSpacing(0.08f);
        tv.setTextColor(p.subtle);
        tv.setPadding(0, UiStyle.dp(ctx, 22), 0, UiStyle.dp(ctx, 8));
        return tv;
    }

    private static TextView fieldLabel(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTypeface(fonts.medium);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tv.setTextColor(p.muted);
        tv.setPadding(0, UiStyle.dp(ctx, 10), 0, UiStyle.dp(ctx, 6));
        return tv;
    }

    private static EditText styledInput(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, String hint, String value, int inputType) {
        EditText et = new EditText(ctx);
        et.setHint(hint);
        et.setHintTextColor(p.subtle);
        et.setText(value != null ? value : "");
        et.setTextColor(p.foreground);
        et.setTypeface(fonts.regular);
        et.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        et.setInputType(inputType);
        et.setSingleLine(true);
        et.setBackground(UiStyle.sharpBox(p.surface, p.fieldLine, UiStyle.dp(ctx, 1)));
        et.setPadding(UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 12), 0);
        return et;
    }

    private static LinearLayout navRow(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, String label, String detail, Runnable onClick) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(UiStyle.dp(ctx, 50));
        row.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8));

        TextView tv = new TextView(ctx);
        tv.setText(label);
        tv.setTypeface(fonts.regular);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        tv.setTextColor(p.foreground);
        row.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        if (detail != null && !detail.isEmpty()) {
            TextView dv = new TextView(ctx);
            dv.setText(detail);
            dv.setTypeface(fonts.regular);
            dv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            dv.setTextColor(p.subtle);
            dv.setPadding(UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 10), 0);
            row.addView(dv);
        }

        row.addView(new UiStyle.RightChevronView(ctx, p.quietIcon));
        row.setOnClickListener(v -> onClick.run());
        return row;
    }

    private static LinearLayout navRowWithSwatch(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, String label, String detail, Runnable onClick) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(UiStyle.dp(ctx, 54));
        row.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8));

        MiniBoardPreviewView swatch = new MiniBoardPreviewView(ctx, p);
        swatch.setBackground(UiStyle.sharpBox(p.background, p.selection, UiStyle.dp(ctx, 1)));
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 32), UiStyle.dp(ctx, 32));
        slp.rightMargin = UiStyle.dp(ctx, 12);
        row.addView(swatch, slp);

        LinearLayout col = new LinearLayout(ctx);
        col.setOrientation(LinearLayout.VERTICAL);
        TextView tv = new TextView(ctx);
        tv.setText(label);
        tv.setTypeface(fonts.regular);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        tv.setTextColor(p.foreground);
        col.addView(tv);

        TextView dv = new TextView(ctx);
        dv.setText(detail);
        dv.setTypeface(fonts.regular);
        dv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        dv.setTextColor(p.subtle);
        col.addView(dv);
        row.addView(col, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        row.addView(new UiStyle.RightChevronView(ctx, p.quietIcon));
        row.setOnClickListener(v -> onClick.run());
        return row;
    }

    private static LinearLayout switchRow(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, String label, boolean initial, Consumer<Boolean> onToggle) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(UiStyle.dp(ctx, 50));
        row.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8));

        TextView tv = new TextView(ctx);
        tv.setText(label);
        tv.setTypeface(fonts.regular);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        tv.setTextColor(p.foreground);
        row.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        UiStyle.OmarchySwitchView sw = new UiStyle.OmarchySwitchView(ctx, p, initial);
        row.addView(sw);
        row.setOnClickListener(v -> {
            boolean next = !sw.isChecked();
            sw.setChecked(next);
            onToggle.accept(next);
        });
        return row;
    }

    private static TextView choicePill(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, String label, boolean selected, Runnable onClick) {
        TextView tv = new TextView(ctx);
        tv.setText(label);
        tv.setTypeface(selected ? fonts.bold : fonts.regular);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTextColor(selected ? p.foreground : p.muted);
        tv.setGravity(Gravity.CENTER);
        tv.setBackground(UiStyle.sharpBox(
                selected ? p.accentTint : p.surface,
                selected ? p.accent : p.selection,
                UiStyle.dp(ctx, selected ? 2 : 1)));
        tv.setOnClickListener(v -> onClick.run());
        return tv;
    }
}
