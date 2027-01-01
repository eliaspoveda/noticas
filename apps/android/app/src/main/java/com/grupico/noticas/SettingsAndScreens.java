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
import static com.grupico.noticas.AccountSettingsScreens.*;
import static com.grupico.noticas.TrashAndDataScreens.*;
import static com.grupico.noticas.CategoryAndListManagerScreens.*;

final class SettingsAndScreens {

    interface Host {
        ThemePalette palette();
        UiStyle.Fonts fonts();
        JSONObject currentBoard();
        /** Runs r each time the board is redrawn after a change, until unwatched. */
        void watchBoard(Runnable r);
        void unwatchBoard(Runnable r);
        boolean isAuthenticated();
        boolean isSignedIn();
        default boolean isLocalMode() { return false; }
        default void openAuthFromLocal(String view) {}
        default void requestDeleteLocalData() {}
        String accountEmail();
        String accountName();
        boolean hasPendingSync();
        String syncStatus();
        String syncError();
        boolean hasSyncConflict();
        void openSyncConflict();
        void requestSync();
        int pendingOffersCount();
        default ApkUpdateChecker.Release availableApkUpdate() { return null; }
        String themeMode();
        String lightTheme();
        String darkTheme();
        default String corners() { return "theme"; }
        default String font() { return "theme"; }
        default String launcherIcon() { return LauncherIcons.DEFAULT_ID; }
        boolean hapticsEnabled();
        boolean soundsEnabled();
        boolean weekStartsMonday();
        boolean is24Hour();
        boolean isTabletMode();
        List<String> recentSearches();

        void dispatch(JSONObject action);
        void setTheme(String mode, String light, String dark);
        default void setCorners(String corners) {}
        default void setFont(String font) {}
        default void setLauncherIcon(String id) {}
        void setHapticsEnabled(boolean enabled);
        void setSoundsEnabled(boolean enabled);
        void setWeekStartsMonday(boolean monday);
        void setIs24Hour(boolean is24h);
        void saveRecentSearch(String query);
        void removeRecentSearch(String query);
        void clearRecentSearches();

        JSONArray searchSync(String query);
        void jumpToItem(String categoryId, String listId, String taskId, boolean isNote);
        void showListWhenAdded(String listId);
        default void setKeyboardOverlay(boolean on) {}
        long lastExportMillis();
        void openSharingOffers();
        void openCategorySharing(JSONObject category);
        void openCategoryDeletedLists(JSONObject category);
        void confirmDeleteCategory(JSONObject category, Runnable onDone);
        void confirmDeleteList(JSONObject list, JSONObject category, Runnable onDone);
        void requestExportBackup(String format);
        JSONArray recoveryCopies();
        /** Runs recovery.add or recovery.remove in the core; the result has ok and error. */
        void recoveryAction(JSONObject action, Consumer<JSONObject> onResult);
        void requestImportBackup();
        void requestImportGoogleTasks();
        void requestImportGoogleKeep();
        void requestSignOut();
        default void requestAccountDeleted() { requestSignOut(); }
        void requestGenerateRecoveryCode(Consumer<JSONObject> onResult);
        void runShareAction(JSONObject action, Consumer<JSONObject> onResult);
        /** The account's image bytes on the server as this device last learned them, or -1 when not yet known. */
        long lastImageUsage();
        /** Asks the server for the account's image bytes; onUsage gets them on the main thread when they arrive. */
        void refreshImageUsage(java.util.function.LongConsumer onUsage);
    }

    private SettingsAndScreens() {}

    // =========================================================================
    // 1. SETTINGS PANEL (`#account-panel` with push/pop sub-page stack)
    // =========================================================================

    static void showSettingsPanel(Context ctx, Host host) {
        showSettingsAt(ctx, host, null);
    }

    /** Before signing in: About as the web's #signin-about, a bordered dialog over the landing page. */
    static void showAboutModal(Context ctx, Host host) {
        showSettingsAt(ctx, host, "about", true);
    }

    /** Before signing in: Appearance as the web's #signin-appearance, a bordered dialog over the landing page. */
    static void showAppearanceModal(Context ctx, Host host) {
        showSettingsAt(ctx, host, "appearance", true);
    }

    // The pages shown in a modal (the landing page's Appearance) take .compact-dialog's heading and body spacing.
    static final java.util.Set<Dialog> modalDialogs =
            java.util.Collections.newSetFromMap(new java.util.WeakHashMap<>());
    static boolean buildingModal;

    /** .compact-dialog: 2px accent ring, 12px from the screen's edges, over a 44% black backdrop. */
    static final class ModalFrame extends FrameLayout {
        ModalFrame(Context ctx) { super(ctx); }
    }

    static final android.view.animation.Interpolator EASE =
            new android.view.animation.PathInterpolator(0.2f, 0.8f, 0.2f, 1f);
    static final android.view.animation.Interpolator EASE_EXIT =
            new android.view.animation.PathInterpolator(0.4f, 0f, 1f, 1f);
    static final android.view.animation.Interpolator PAGE_EASE =
            new android.view.animation.PathInterpolator(0.2f, 0.75f, 0.25f, 1f);

    // app.js noticasBack: Back while a category is being dragged in the manager cancels the drag first.
    static Runnable cancelManagerDrag;

    static boolean cancelManagerDrag() {
        Runnable c = cancelManagerDrag;
        if (c == null) return false;
        cancelManagerDrag = null;
        c.run();
        return true;
    }

    static boolean isActivityEnding(Context ctx) {
        if (!(ctx instanceof android.app.Activity)) return false;
        android.app.Activity a = (android.app.Activity) ctx;
        return a.isFinishing() || a.isDestroyed();
    }

    /** Settings open on Recovery code, as the board's recovery reminder opens it. */
    static void showRecoveryCodeSettings(Context ctx, Host host) {
        showSettingsAt(ctx, host, "account.recovery");
    }

    /** Settings open on Recently deleted, where a replaced text waits (the web's shared.show-replaced). */
    static void showRecentlyDeleted(Context ctx, Host host) {
        showSettingsAt(ctx, host, "trash");
    }

    /** Settings open on Recovery copies, as a shared list's notice opens it (the web's shared.show-copies). */
    static void showRecoveryCopies(Context ctx, Host host) {
        showSettingsAt(ctx, host, "data.recovery");
    }

    static void showSettingsAt(Context ctx, Host host, String initialSubpage) {
        showSettingsAt(ctx, host, initialSubpage, false);
    }

    // Optional leave guard for the active settings page (e.g. unsaved recovery code).
    static final java.util.WeakHashMap<Dialog, java.util.function.Consumer<Runnable>> leaveGuards = new java.util.WeakHashMap<>();
    // Settings dialogs currently running an AccountForm async request; blocks hardware/gesture Back until settled.
    static final java.util.Set<Dialog> busyDialogs = java.util.Collections.newSetFromMap(new java.util.WeakHashMap<>());

    static void showSettingsAt(Context ctx, Host host, String initialSubpage, boolean modal) {
        final List<String> pageStack = new ArrayList<>();
        pageStack.add(initialSubpage != null ? initialSubpage : "root");

        final FrameLayout container = new FrameLayout(ctx);
        final View[] panelRef = new View[]{container};
        final boolean[] closing = new boolean[1];

        // The panel slides in from the screen's right edge over the board (260ms, --ease) and back out to it when closed
        // (200ms, --ease-exit), with the Settings blade's brush of air each way.
        Dialog dlg = new Dialog(ctx, android.R.style.Theme_NoTitleBar) {
            @Override
            public void onBackPressed() {
                if (cancelManagerDrag()) return;
                if (busyDialogs.contains(this)) return;
                java.util.function.Consumer<Runnable> guard = leaveGuards.get(this);
                if (guard != null) {
                    guard.accept(() -> {
                        leaveGuards.remove(this);
                        onBackPressed();
                    });
                    return;
                }
                popPage(ctx, host, container, pageStack, this);
            }

            @Override
            public void dismiss() {
                if (closing[0]) return;
                closing[0] = true;
                busyDialogs.remove(this);
                leaveGuards.remove(this);
                endRunningReveal();
                Runnable finishDismiss = () -> {
                    try {
                        if (isShowing()) super.dismiss();
                    } catch (IllegalArgumentException ignored) { /* Window already detached. */ }
                };
                if (isActivityEnding(ctx)) {
                    finishDismiss.run();
                    return;
                }
                android.animation.AnimatorListenerAdapter end = new android.animation.AnimatorListenerAdapter() {
                    @Override public void onAnimationEnd(android.animation.Animator animation) { finishDismiss.run(); }
                };
                if (modal) {
                    // dialog-out: a quick fade, a little down.
                    View frame = (View) container.getParent();
                    frame.animate().cancel();
                    frame.animate().alpha(0f).translationY(UiStyle.dp(ctx, 8)).setDuration(105)
                            .setInterpolator(EASE_EXIT).setListener(end).start();
                    return;
                }
                Sounds.play("bladeClose");
                View panel = panelRef[0] != null ? panelRef[0] : container;
                float width = panel.getWidth() > 0 ? panel.getWidth()
                        : ctx.getResources().getDisplayMetrics().widthPixels;
                panel.animate().cancel();
                panel.animate().translationX(width).setDuration(200).setInterpolator(EASE_EXIT)
                        .setListener(end).start();
            }
        };

        if (modal) {
            modalDialogs.add(dlg);
            Window mw = dlg.getWindow();
            if (mw != null) {
                mw.setBackgroundDrawable(new ColorDrawable(0));
                mw.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
                mw.setWindowAnimations(0);
                mw.setDecorFitsSystemWindows(false);
                mw.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
                mw.setDimAmount(0.44f);
            }
            FrameLayout scrim = new FrameLayout(ctx);
            ModalFrame frame = new ModalFrame(ctx);
            frame.addView(container, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            // As tall as its page, up to the screen less the 12px edges; About is a 350px dialog, Appearance a wide one.
            boolean wide = "appearance".equals(initialSubpage);
            int width = wide ? ViewGroup.LayoutParams.MATCH_PARENT
                    : Math.min(ctx.getResources().getDisplayMetrics().widthPixels - UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 350));
            scrim.addView(frame, new FrameLayout.LayoutParams(width, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
            int edge = UiStyle.dp(ctx, 12);
            scrim.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets bars = insets.getInsets(android.view.WindowInsets.Type.systemBars()
                        | android.view.WindowInsets.Type.displayCutout());
                v.setPadding(bars.left + edge, bars.top + edge, bars.right + edge, bars.bottom + edge);
                return android.view.WindowInsets.CONSUMED;
            });
            // A tap on the backdrop closes it, as bindModalDialog's does.
            scrim.setOnClickListener(v -> dlg.dismiss());
            frame.setClickable(true);
            dlg.setContentView(scrim);
            renderSettingsTop(ctx, host, container, pageStack, dlg, 0);
            UiStyle.show(dlg);
            UiStyle.dialogIn(dlg, frame);
            return;
        }

        Window w = dlg.getWindow();
        if (w != null) {
            ThemePalette p = host.palette();
            w.setBackgroundDrawable(new ColorDrawable(0));
            w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
            w.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            w.setWindowAnimations(0);
            w.setDimAmount(0f);
        }

        UiStyle.fitSystemBars(dlg, host.palette().background);
        // The panel's colour reaches under the bars, so it slides in as one piece.
        View content = w != null ? w.getDecorView().findViewById(android.R.id.content) : null;
        if (host.isTabletMode()) {
            FrameLayout shell = new FrameLayout(ctx);
            shell.setBackgroundColor(host.palette().background);
            int maxW = Math.min(ctx.getResources().getDisplayMetrics().widthPixels, UiStyle.dp(ctx, 600));
            shell.addView(container, new FrameLayout.LayoutParams(
                    maxW, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER_HORIZONTAL));
            dlg.setContentView(shell);
        } else {
            dlg.setContentView(container);
        }
        renderSettingsTop(ctx, host, container, pageStack, dlg, 0);
        UiStyle.show(dlg);
        View slider = content != null ? content : container;
        if (content != null) content.setBackgroundColor(host.palette().background);
        final View panel = slider;
        panel.setTranslationX(ctx.getResources().getDisplayMetrics().widthPixels);
        panel.animate().translationX(0f).setDuration(260).setInterpolator(EASE).start();
        Sounds.play("bladeOpen");
        // dismiss() slides the same view. Kept in panelRef rather than container.getTag() so ToastStack can use the tag.
        panelRef[0] = panel;
    }

    static void pushPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg, String page) {
        stack.add(page);
        renderSettingsTop(ctx, host, container, stack, dlg, 1);
    }

    static void popPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        endRunningReveal();
        if (stack.size() > 1) {
            if ("appearance".equals(stack.remove(stack.size() - 1))) omarchyThemesOpen.remove(dlg);
            renderSettingsTop(ctx, host, container, stack, dlg, -1);
        } else {
            dlg.dismiss();
        }
    }

    // direction: 1 forward, -1 back, 0 none. As the web panel moves between pages (animateAccountPanelNavigation):
    // the old page slides 30px away and fades over the first 35% of 260ms, then the new one slides in from 30px.
    static void renderSettingsTop(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg, int direction) {
        ThemePalette p = host.palette();
        boolean modal = modalDialogs.contains(dlg);
        if (modal && container.getParent() instanceof ModalFrame) {
            View frame = (View) container.getParent();
            UiStyle.stylePanel(ctx, frame, p, true);
            container.setBackgroundColor(0);
        } else {
            container.setBackgroundColor(p.background);
            if (container.getParent() instanceof View) ((View) container.getParent()).setBackgroundColor(p.background);
            UiStyle.fitSystemBars(dlg, p.background);
        }

        String page = stack.get(stack.size() - 1);
        leaveGuards.remove(dlg);
        Window dlgWindow = dlg.getWindow();
        if (dlgWindow != null) {
            if ("account.recovery".equals(page)) {
                dlgWindow.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            } else {
                dlgWindow.clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            }
        }
        View view;
        buildingModal = modal;
        try {
        switch (page) {
            case "local":
                view = buildLocalAccountPage(ctx, host, container, stack, dlg);
                break;
            case "account":
                view = buildAccountPage(ctx, host, container, stack, dlg);
                break;
            case "account.name":
                view = buildAccountNamePage(ctx, host, container, stack, dlg);
                break;
            case "account.email":
                view = buildChangeEmailPage(ctx, host, container, stack, dlg);
                break;
            case "account.emailCodes":
                view = buildEmailCodesPage(ctx, host, container, stack, dlg);
                break;
            case "account.finishEmail":
                view = buildFinishEmailPage(ctx, host, container, stack, dlg);
                break;
            case "account.password":
                view = buildChangePasswordPage(ctx, host, container, stack, dlg);
                break;
            case "account.reset":
                view = buildResetPasswordPage(ctx, host, container, stack, dlg);
                break;
            case "account.recovery":
                view = buildRecoveryCodePage(ctx, host, container, stack, dlg);
                break;
            case "account.blocked":
                view = buildBlockedPeoplePage(ctx, host, container, stack, dlg);
                break;
            case "account.delete":
                view = buildDeleteAccountPage(ctx, host, container, stack, dlg);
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
            case "data.storage":
                view = buildStoragePage(ctx, host, container, stack, dlg);
                break;
            case "data.recovery":
                view = buildRecoveryCopiesPage(ctx, host, container, stack, dlg);
                break;
            case "data.recovery.remove":
                view = buildRemoveRecoveryPage(ctx, host, container, stack, dlg);
                break;
            case "data.recovery.restore":
                view = buildRestoreRecoveryPage(ctx, host, container, stack, dlg);
                break;
            case "about":
                view = buildAboutPage(ctx, host, container, stack, dlg);
                break;
            default:
                view = buildSettingsRootPage(ctx, host, container, stack, dlg);
                break;
        }
        } finally {
            buildingModal = false;
        }

        View outgoing = direction != 0 && container.getChildCount() > 0
                ? container.getChildAt(container.getChildCount() - 1) : null;
        for (int i = container.getChildCount() - 1; i >= 0; i--) {
            View child = container.getChildAt(i);
            if (child != outgoing) container.removeViewAt(i);
        }
        UiStyle.applyExactText(view);
        container.addView(view, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        if (direction != 0) {
            float slide = UiStyle.dp(ctx, 30) * direction;
            long exitMs = Math.round(260 * 0.38);
            long enterDelay = Math.round(260 * 0.26);
            if (outgoing != null) {
                outgoing.setEnabled(false);
                outgoing.animate().cancel();
                outgoing.animate().alpha(0f).translationX(-slide).setDuration(exitMs).setInterpolator(EASE_EXIT)
                        .withEndAction(() -> container.removeView(outgoing)).start();
            }
            view.setAlpha(0f);
            view.setTranslationX(slide);
            view.animate().alpha(1f).translationX(0f).setStartDelay(outgoing != null ? enterDelay : 0)
                    .setDuration(outgoing != null ? 260 - enterDelay : 260).setInterpolator(PAGE_EASE).start();
        }
    }

    static LinearLayout buildSettingsPageShell(
            Context ctx, Host host, String title, boolean showBack, Runnable onNav, Runnable onClose) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();

        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        if (!buildingModal) root.setBackgroundColor(p.background);

        LinearLayout header = new LinearLayout(ctx);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(UiStyle.dp(ctx, showBack ? 8 : buildingModal ? 16 : 20), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 6));

        if (showBack) {
            NoticasIcons.IconView back = new NoticasIcons.IconView(ctx, "chevron-left", 24f, p.muted);
            back.setContentDescription("Back");
            back.setBackground(pressedBackground(ctx, p));
            back.setOnClickListener(v -> {
                if (host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                if (onNav != null) onNav.run();
            });
            // .compact-dialog-heading's icon buttons: 44 wide, 48 tall.
            LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 48));
            blp.rightMargin = UiStyle.dp(ctx, 8);
            header.addView(back, blp);
        }

        TextView tv = new TextView(ctx);
        tv.setText(title);
        tv.setTypeface(fonts.bold);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        tv.setTextColor(p.foreground);
        tv.setSingleLine(true);
        tv.setEllipsize(TextUtils.TruncateAt.END);
        header.addView(tv, new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 44), 1f));
        tv.setGravity(Gravity.CENTER_VERTICAL);

        if (!showBack && onClose != null) {
            NoticasIcons.IconView close = new NoticasIcons.IconView(ctx, "close", 20f, p.muted);
            close.setContentDescription("Close");
            close.setBackground(pressedBackground(ctx, p));
            close.setOnClickListener(v -> {
                if (host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                onClose.run();
            });
            header.addView(close, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 48)));
        }

        root.addView(header);
        return root;
    }

    // The press highlight every button shares (the 10% ink layer of :where(button)::after).
    static android.graphics.drawable.Drawable pressedBackground(Context ctx, ThemePalette p) {
        return UiStyle.pressedControl(ctx, p);
    }

    // The settings page's body (.settings-page): 8/20/24 padding, groups of rows split by a 1px line.
    static LinearLayout settingsBody(Context ctx) {
        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        // .compact-dialog-body in a modal: 3/16/16.
        if (buildingModal) body.setPadding(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 3), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16));
        else body.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 24));
        body.setClipToPadding(false);
        return body;
    }

    // Between two groups: an 8px gap, a 1px --panel-line and 8px more (.settings-page>*+* on touch screens).
    static void settingsBreak(Context ctx, ThemePalette p, LinearLayout body) {
        View line = new View(ctx);
        line.setBackgroundColor(p.selection);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 1));
        lp.topMargin = UiStyle.dp(ctx, 8);
        lp.bottomMargin = UiStyle.dp(ctx, 8);
        body.addView(line, lp);
    }

    // A row that opens a page: the label, its value on the right in --muted, then a small chevron. 56px tall on touch
    // screens, the press highlight reaching the panel's edges.
    static LinearLayout settingsRow(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String label, View value,
                                            boolean chevron, Runnable onClick) {
        return settingsRow(ctx, p, fonts, null, label, value, chevron, onClick);
    }

    // The same row led by an icon (.settings-icon-row): 18px in --muted, 12px before the label.
    static LinearLayout settingsRow(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String icon, String label,
                                            View value, boolean chevron, Runnable onClick) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(UiStyle.dp(ctx, 56));
        row.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 12));
        row.setBackground(pressedBackground(ctx, p));
        if (icon != null) {
            LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 18), UiStyle.dp(ctx, 18));
            ilp.rightMargin = UiStyle.dp(ctx, 12);
            row.addView(new NoticasIcons.IconView(ctx, icon, 18f, p.muted), ilp);
        }
        TextView tv = new TextView(ctx);
        tv.setText(label);
        tv.setTypeface(fonts.regular);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        tv.setTextColor(p.foreground);
        row.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        if (value != null) {
            LinearLayout.LayoutParams vlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            vlp.leftMargin = UiStyle.dp(ctx, 12);
            row.addView(value, vlp);
        }
        if (chevron) {
            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 9), UiStyle.dp(ctx, 12));
            clp.leftMargin = UiStyle.dp(ctx, 12);
            row.addView(new SettingsChevronView(ctx, p.muted), clp);
        }
        if (onClick != null) row.setOnClickListener(v -> onClick.run());
        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rlp.leftMargin = -UiStyle.dp(ctx, 20);
        rlp.rightMargin = -UiStyle.dp(ctx, 20);
        row.setLayoutParams(rlp);
        return row;
    }

    static TextView settingsValue(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text) {
        TextView v = new TextView(ctx);
        v.setText(text);
        v.setTypeface(fonts.regular);
        v.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        v.setTextColor(p.muted);
        v.setGravity(Gravity.END);
        return v;
    }

    // The chevron after a row that opens a page: a 6px corner turned 45deg, in --muted, 1px.
    static final class SettingsChevronView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();

        SettingsChevronView(Context ctx, int color) {
            super(ctx);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(ctx.getResources().getDisplayMetrics().density);
            paint.setColor(color);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float d = getResources().getDisplayMetrics().density;
            float arm = 6f * d * 0.7071f;
            float cx = getWidth() - 3f * d - arm;
            float cy = getHeight() / 2f;
            path.reset();
            path.moveTo(cx - arm * 0.0f, cy - arm);
            path.lineTo(cx + arm, cy);
            path.lineTo(cx, cy + arm);
            canvas.drawPath(path, paint);
        }
    }

    // A tiny theme card: the theme's background with its highlight and text colours as two lines (.theme-swatch).
    private static View themeSwatch(Context ctx, ThemePalette theme, ThemePalette shown) {
        float chipR = UiStyle.dp(ctx, shown.surfaceStyle.radiusChipDp);
        View v = new View(ctx) {
            final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
            final android.graphics.Path clip = new android.graphics.Path();
            @Override
            protected void onDraw(Canvas c) {
                float d = getResources().getDisplayMetrics().density;
                float w = getWidth(), h = getHeight();
                if (chipR > 0f) {
                    c.save();
                    clip.reset();
                    clip.addRoundRect(d, d, w - d, h - d, Math.max(0f, chipR - d), Math.max(0f, chipR - d),
                            android.graphics.Path.Direction.CW);
                    c.clipPath(clip);
                }
                fill.setColor(theme.background);
                c.drawRect(d, d, w - d, h - d, fill);
                float barW = w - 2 * d - 14 * d;
                float top = h / 2f - (3 * d + 2.5f * d);
                fill.setColor(theme.accentText);
                c.drawRect(d + 7 * d, top, d + 7 * d + barW, top + 3 * d, fill);
                fill.setColor(theme.foreground);
                c.drawRect(d + 7 * d, top + 8 * d, d + 7 * d + barW * 0.7f, top + 11 * d, fill);
                if (chipR > 0f) c.restore();
            }
        };
        v.setBackground(UiStyle.surfaceBox(0, 0, shown.line, UiStyle.dp(ctx, 1), chipR));
        return v;
    }

    private static View buildSettingsRootPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Settings", false, null, dlg::dismiss);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = settingsBody(ctx);
        scroll.addView(body);

        // The account, showing its name (or email) on the right, when signed in; or "Not signed in" in local mode.
        if (host.isAuthenticated() && host.isSignedIn()) {
            String name = host.accountName();
            String email = host.accountEmail();
            String display = (name != null && !name.trim().isEmpty()) ? name.trim() : email;
            TextView accountValue = null;
            if (display != null && !display.isEmpty()) {
                accountValue = settingsValue(ctx, p, fonts, display);
                accountValue.setSingleLine(true);
                accountValue.setEllipsize(TextUtils.TruncateAt.END);
            }
            body.addView(settingsRow(ctx, p, fonts, "Account", accountValue, true,
                    () -> pushPage(ctx, host, container, stack, dlg, "account")));
            settingsBreak(ctx, p, body);
        } else if (host.isAuthenticated() && host.isLocalMode()) {
            TextView notSignedIn = settingsValue(ctx, p, fonts, "Not signed in");
            body.addView(settingsRow(ctx, p, fonts, "Account", notSignedIn, true,
                    () -> pushPage(ctx, host, container, stack, dlg, "local")));
            settingsBreak(ctx, p, body);
        }

        // Appearance shows the theme in use (or Auto) with a swatch of each theme the mode uses.
        boolean auto = "auto".equals(host.themeMode());
        boolean darkMode = "dark".equals(host.themeMode());
        LinearLayout appearanceValue = new LinearLayout(ctx);
        appearanceValue.setOrientation(LinearLayout.HORIZONTAL);
        appearanceValue.setGravity(Gravity.CENTER_VERTICAL);
        ThemePalette lightTheme = ThemePalette.byId(host.lightTheme());
        ThemePalette darkTheme = ThemePalette.byId(host.darkTheme());
        appearanceValue.addView(settingsValue(ctx, p, fonts,
                auto ? "Auto" : (darkMode ? darkTheme.label : lightTheme.label)));
        List<ThemePalette> inUse = new ArrayList<>();
        if (auto || !darkMode) inUse.add(lightTheme);
        if (auto || darkMode) inUse.add(darkTheme);
        for (int i = 0; i < inUse.size(); i++) {
            LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 32), UiStyle.dp(ctx, 32));
            slp.leftMargin = UiStyle.dp(ctx, i == 0 ? 12 : 8);
            appearanceValue.addView(themeSwatch(ctx, inUse.get(i), p), slp);
        }
        body.addView(settingsRow(ctx, p, fonts, "Appearance", appearanceValue, true,
                () -> pushPage(ctx, host, container, stack, dlg, "appearance")));

        String dtSummary = (host.weekStartsMonday() ? "Mon" : "Sun") + " · " + (host.is24Hour() ? "24h" : "12h");
        body.addView(settingsRow(ctx, p, fonts, "Date & time", settingsValue(ctx, p, fonts, dtSummary), true,
                () -> pushPage(ctx, host, container, stack, dlg, "datetime")));

        body.addView(switchRow(ctx, p, fonts, "Sound effects", host.soundsEnabled(), host::setSoundsEnabled));
        body.addView(switchRow(ctx, p, fonts, "Haptic feedback", host.hapticsEnabled(), host::setHapticsEnabled));

        settingsBreak(ctx, p, body);
        body.addView(settingsRow(ctx, p, fonts, "Manage categories", null, true,
                () -> pushPage(ctx, host, container, stack, dlg, "categories")));
        JSONArray boardCats = host.currentBoard() != null ? host.currentBoard().optJSONArray("categories") : null;
        int archivedCount = ArchivedCategories.count(boardCats) + ArchivedCategories.archivedLists(boardCats).size();
        if (archivedCount > 0) {
            body.addView(settingsRow(ctx, p, fonts, "Archived",
                    settingsValue(ctx, p, fonts, String.valueOf(archivedCount)), true,
                    () -> showArchivedCategories(ctx, host, dlg::dismiss)));
        }
        int trashCount = shownTrash(host.currentBoard(), ownedSharedLists(host)).length();
        body.addView(settingsRow(ctx, p, fonts, "Recently deleted",
                trashCount > 0 ? settingsValue(ctx, p, fonts, String.valueOf(trashCount)) : null, true,
                () -> pushPage(ctx, host, container, stack, dlg, "trash")));
        double wsShare = measureBoardStorage(host.currentBoard()).total / (double) (1024 * 1024);
        long imgBytes = (BuildConfig.AUTHENTICATED && (host.isSignedIn() || host.isLocalMode())) ? host.lastImageUsage() : -1;
        double imgShare = imgBytes >= 0 ? imgBytes / (double) IMAGE_QUOTA_BYTES : 0;
        double maxShare = Math.max(wsShare, imgShare);
        TextView dataBadge = null;
        if (maxShare >= 0.9) {
            dataBadge = settingsValue(ctx, p, fonts, spaceUsage(maxShare));
            dataBadge.setTextColor(p.danger);
        }
        body.addView(settingsRow(ctx, p, fonts, "Storage & backups", dataBadge, true,
                () -> pushPage(ctx, host, container, stack, dlg, "data")));

        settingsBreak(ctx, p, body);
        ApkUpdateChecker.Release apkUpdate = BuildConfig.ALLOW_APK_UPDATES ? host.availableApkUpdate() : null;
        TextView aboutBadge = null;
        if (apkUpdate != null) {
            aboutBadge = settingsValue(ctx, p, fonts, "Update");
            aboutBadge.setTextColor(p.accentText);
        }
        body.addView(settingsRow(ctx, p, fonts, "About", aboutBadge, true,
                () -> pushPage(ctx, host, container, stack, dlg, "about")));

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    // ---- Account (settings.js accountMenuHTML, credential-settings.js, recovery-code-settings.js) ----

    // ---- Appearance Sub-Page (Mode + 25 Mini-Board Preview Cards + Tablet List Width) ----

    // A choice in Settings (.theme-option): 1px --line frame, the picked one in --chosen-line on --chosen-fill.
    static void styleOption(Context ctx, ThemePalette p, View v, boolean selected) {
        v.setBackground(UiStyle.pressedBox(ctx, p, selected ? p.chosenFill : 0, selected ? p.chosenLine : p.line, 1f,
                selected ? p.chosenFill : p.hoverHighlight, p.surfaceStyle.radiusControlDp));
    }

    // A section's title on a settings page (.settings-page h3 on touch screens): 17px, weight 700, the page's text
    // colour, so it reads as heading the rows under it.
    static TextView pageHeading(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTypeface(fonts.bold);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        tv.setTextColor(p.foreground);
        tv.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 6));
        return tv;
    }

    private static View buildAppearancePage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        boolean standalone = stack.size() == 1;
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Appearance", !standalone,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = settingsBody(ctx);
        scroll.addView(body);

        // Mode first: one joined bar of three options, each with its icon and name.
        body.addView(pageHeading(ctx, p, fonts, "Mode"));
        body.addView(optionRow(ctx, host,
                new String[]{"auto", "light", "dark"},
                new String[]{"Auto", "Light", "Dark"},
                new String[]{"monitor", "sun", "moon"},
                host.themeMode(),
                (mId, v) -> revealTheme(ctx, host, container, stack, dlg, v,
                        () -> host.setTheme(mId, host.lightTheme(), host.darkTheme()))));

        // Themes next: Noticas's own sets for the mode, then Omarchy's folded underneath.
        settingsBreak(ctx, p, body);
        body.addView(pageHeading(ctx, p, fonts, "Themes"));
        String mode = host.themeMode();
        boolean addedSet = false;
        for (boolean dark : new boolean[]{false, true}) {
            if (!usesThemesOf(mode, dark)) continue;
            body.addView(themeSetHeading(ctx, p, fonts, dark ? "moon" : "sun", dark ? "Dark" : "Light", addedSet ? 16 : 4));
            body.addView(themeGrid(ctx, host, container, stack, dlg, dark, false));
            addedSet = true;
        }

        // Omarchy's themes stay closed at first; the row shows the active Omarchy theme(s) or count.
        boolean open = Boolean.TRUE.equals(omarchyThemesOpen.get(dlg));
        LinearLayout sets = new LinearLayout(ctx);
        sets.setOrientation(LinearLayout.VERTICAL);
        boolean addedOmarchySet = false;
        for (boolean dark : new boolean[]{false, true}) {
            if (!usesThemesOf(mode, dark)) continue;
            sets.addView(themeSetHeading(ctx, p, fonts, dark ? "moon" : "sun", dark ? "Dark" : "Light", addedOmarchySet ? 16 : 4));
            sets.addView(themeGrid(ctx, host, container, stack, dlg, dark, true));
            addedOmarchySet = true;
        }
        FoldingView fold = new FoldingView(ctx, sets, open);
        body.addView(omarchyThemesToggle(ctx, p, fonts, dlg, fold, open, omarchySummary(host)));
        body.addView(fold);

        settingsBreak(ctx, p, body);
        body.addView(pageHeading(ctx, p, fonts, "Corners"));
        body.addView(optionRow(ctx, host,
                new String[]{"theme", "sharp", "rounded", "rounder"},
                new String[]{"Default", "Sharp", "Rounded", "Rounder"},
                new String[]{"palette", "corners-sharp", "corners-rounded", "corners-rounder"},
                host.corners(),
                (cId, v) -> {
                    Sounds.play("choose");
                    int savedScrollY = currentScrollY(container);
                    host.setCorners(cId);
                    renderSettingsTop(ctx, host, container, stack, dlg, 0);
                    restoreScrollY(container, savedScrollY);
                }));

        settingsBreak(ctx, p, body);
        body.addView(pageHeading(ctx, p, fonts, "Font"));
        body.addView(optionRow(ctx, host,
                new String[]{"theme", "mono", "sans"},
                new String[]{"Default", "Mono", "Sans"},
                new String[]{"palette", "font-mono", "font-sans"},
                host.font(),
                (fId, v) -> {
                    Sounds.play("choose");
                    int savedScrollY = currentScrollY(container);
                    host.setFont(fId);
                    renderSettingsTop(ctx, host, container, stack, dlg, 0);
                    restoreScrollY(container, savedScrollY);
                }));

        settingsBreak(ctx, p, body);
        body.addView(pageHeading(ctx, p, fonts, "App icon"));
        body.addView(buildLauncherIconGrid(ctx, host, (iconId, v) -> {
            Sounds.play("choose");
            int savedScrollY = currentScrollY(container);
            host.setLauncherIcon(iconId);
            renderSettingsTop(ctx, host, container, stack, dlg, 0);
            restoreScrollY(container, savedScrollY);
        }));

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    // Whether each open Settings shows Omarchy's themes, kept while a pick draws the page again.
    private static final java.util.Map<Dialog, Boolean> omarchyThemesOpen = new java.util.WeakHashMap<>();

    private static boolean usesThemesOf(String mode, boolean dark) {
        return !(dark ? "light" : "dark").equals(mode);
    }

    // The active Omarchy theme's name(s), or the count of available Omarchy themes for the current mode(s).
    private static String omarchySummary(Host host) {
        String mode = host.themeMode();
        List<String> chosen = new ArrayList<>(2);
        int total = 0;
        if (usesThemesOf(mode, false)) {
            if (ThemePalette.isOmarchy(host.lightTheme())) chosen.add(ThemePalette.byId(host.lightTheme()).label);
            total += ThemePalette.idsOf(false, true).length;
        }
        if (usesThemesOf(mode, true)) {
            if (ThemePalette.isOmarchy(host.darkTheme())) chosen.add(ThemePalette.byId(host.darkTheme()).label);
            total += ThemePalette.idsOf(true, true).length;
        }
        return chosen.isEmpty() ? String.valueOf(total) : TextUtils.join(", ", chosen);
    }

    private static View themeGrid(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg,
                                  boolean dark, boolean omarchy) {
        return buildThemePreviewGrid(ctx, host, ThemePalette.idsOf(dark, omarchy), dark ? host.darkTheme() : host.lightTheme(), 3,
                (chosenId, v) -> revealTheme(ctx, host, container, stack, dlg, v, () -> host.setTheme(host.themeMode(),
                        dark ? host.lightTheme() : chosenId, dark ? chosenId : host.darkTheme())));
    }

    /**
     * Content that opens and folds away as the board's Completed section does: over 300ms as it opens and 240ms as it
     * closes, fading and drifting 8dp with the height.
     */
    private static final class FoldingView extends FrameLayout {
        private final View content;
        private boolean open;
        private float shown;
        private android.animation.ValueAnimator running;

        FoldingView(Context ctx, View content, boolean open) {
            super(ctx);
            this.content = content;
            this.open = open;
            addView(content, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            show(open ? 1f : 0f);
        }

        /**
         * Opens or closes from wherever a running change has got to, turning the heading's chevron in step. Once open, the
         * page scrolls down to show the content, as far as the heading reaching the top.
         */
        void setOpen(boolean show, View heading, View chevron) {
            open = show;
            if (running != null) running.cancel();
            running = android.animation.ValueAnimator.ofFloat(shown, show ? 1f : 0f);
            running.setDuration(show ? 300 : 240);
            running.setInterpolator(show ? BoardAdapter.COMPLETED_OPEN : UiStyle.EASE_MOVE);
            running.addUpdateListener(a -> {
                show((float) a.getAnimatedValue());
                chevron.setRotation(90f * shown);
                if (open && shown == 1f) post(() -> scrollToOpened(heading));
            });
            running.start();
        }

        // The heading and this view sit side by side in the page's body, which the ScrollView holds.
        private void scrollToOpened(View heading) {
            if (!open || !isAttachedToWindow()) return;
            ScrollView page = (ScrollView) getParent().getParent();
            int overflow = getBottom() - (page.getScrollY() + page.getHeight());
            int delta = Math.min(overflow, heading.getTop() - page.getScrollY());
            if (delta <= 0) return;
            if (android.animation.ValueAnimator.areAnimatorsEnabled()) page.smoothScrollBy(0, delta);
            else page.scrollBy(0, delta);
        }

        private void show(float fraction) {
            shown = fraction;
            setVisibility(fraction > 0f ? VISIBLE : GONE);
            content.setAlpha(fraction);
            content.setTranslationY(-UiStyle.dp(getContext(), 8) * (1f - fraction));
            requestLayout();
        }

        // The content keeps its full height while this view shows only part of it.
        @Override
        protected void onMeasure(int widthSpec, int heightSpec) {
            super.onMeasure(widthSpec, MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED));
            setMeasuredDimension(getMeasuredWidth(), Math.round(getMeasuredHeight() * shown));
        }

        @Override
        protected void dispatchDraw(Canvas canvas) {
            int saved = canvas.save();
            if (shown < 1f) canvas.clipRect(0, 0, getWidth(), getHeight());
            super.dispatchDraw(canvas);
            canvas.restoreToCount(saved);
        }
    }

    // The row inside Themes that opens and closes Omarchy's themes, showing the active theme name(s) or count.
    private static View omarchyThemesToggle(Context ctx, ThemePalette p, UiStyle.Fonts fonts, Dialog dlg,
                                            FoldingView fold, boolean open, String summary) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(UiStyle.dp(ctx, 56));
        row.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 12));
        row.setBackground(pressedBackground(ctx, p));
        TextView title = new TextView(ctx);
        title.setText("Omarchy themes");
        title.setTypeface(fonts.regular);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        title.setTextColor(p.foreground);
        row.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView value = settingsValue(ctx, p, fonts, summary);
        LinearLayout.LayoutParams vlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        vlp.leftMargin = UiStyle.dp(ctx, 12);
        row.addView(value, vlp);
        NoticasIcons.IconView chevron = new NoticasIcons.IconView(ctx, "chevron-right", 18f, p.muted);
        chevron.setRotation(open ? 90f : 0f);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 18), UiStyle.dp(ctx, 18));
        clp.leftMargin = UiStyle.dp(ctx, 8);
        row.addView(chevron, clp);
        row.setStateDescription(open ? "Expanded" : "Collapsed");
        row.setOnClickListener(v -> {
            boolean show = !fold.open;
            omarchyThemesOpen.put(dlg, show);
            fold.setOpen(show, row, chevron);
            row.setStateDescription(show ? "Expanded" : "Collapsed");
        });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = UiStyle.dp(ctx, 8);
        lp.leftMargin = -UiStyle.dp(ctx, 20);
        lp.rightMargin = -UiStyle.dp(ctx, 20);
        row.setLayoutParams(lp);
        return row;
    }

    // Joined segmented bar across the width (.mode-picker); four options stack icon over label to fit on one row.
    static LinearLayout optionRow(
            Context ctx, Host host, String[] ids, String[] labels, String[] icons,
            String selectedId, java.util.function.BiConsumer<String, View> onPick) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        boolean stacked = ids.length > 3;
        LinearLayout bar = new LinearLayout(ctx);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setBackground(UiStyle.controlBox(ctx, p, 0, p.line, 1f));
        for (int i = 0; i < ids.length; i++) {
            final String id = ids[i];
            boolean selected = id.equals(selectedId);
            LinearLayout cell = new LinearLayout(ctx);
            cell.setOrientation(stacked ? LinearLayout.VERTICAL : LinearLayout.HORIZONTAL);
            cell.setGravity(Gravity.CENTER);
            cell.setMinimumHeight(UiStyle.dp(ctx, stacked ? 56 : 52));
            if (stacked) cell.setPadding(UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 6));
            cell.setBackground(UiStyle.pressedBox(ctx, p,
                    selected ? p.chosenFill : 0,
                    selected ? p.chosenLine : 0,
                    selected ? 1f : 0f,
                    selected ? p.chosenFill : p.hoverHighlight,
                    p.surfaceStyle.radiusControlDp));
            int ink = selected ? p.foreground : p.muted;
            int iconDp = stacked ? 18 : 20;
            NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, icons[i], iconDp, ink);
            LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, iconDp), UiStyle.dp(ctx, iconDp));
            if (stacked) ilp.bottomMargin = UiStyle.dp(ctx, 4);
            else ilp.rightMargin = UiStyle.dp(ctx, 8);
            cell.addView(ic, ilp);
            TextView lbl = new TextView(ctx);
            lbl.setText(labels[i]);
            lbl.setTypeface(fonts.regular);
            lbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, stacked ? 12 : 15);
            lbl.setTextColor(ink);
            lbl.setGravity(Gravity.CENTER);
            lbl.setSingleLine(true);
            lbl.setEllipsize(TextUtils.TruncateAt.END);
            cell.addView(lbl, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            cell.setOnClickListener(v -> {
                if (host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                if (!selected) onPick.accept(id, v);
            });
            bar.addView(cell, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f));
        }
        return bar;
    }

    static LinearLayout themeSetHeading(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String icon, String text,
                                                int topDp) {
        LinearLayout h = new LinearLayout(ctx);
        h.setOrientation(LinearLayout.HORIZONTAL);
        h.setGravity(Gravity.CENTER_VERTICAL);
        h.setPadding(0, UiStyle.dp(ctx, topDp), 0, UiStyle.dp(ctx, 8));
        NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, icon, 16f, p.muted);
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16));
        ilp.rightMargin = UiStyle.dp(ctx, 8);
        h.addView(ic, ilp);
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTypeface(fonts.regular);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        tv.setTextColor(p.muted);
        h.addView(tv);
        return h;
    }

    // A small option beside a row's label (.week-start-option): 56 wide, 44 tall, 13px, 12px apart.
    private static TextView smallOption(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String label, boolean selected,
                                        boolean gap, Runnable onClick) {
        TextView tv = new TextView(ctx);
        tv.setText(label);
        tv.setTypeface(fonts.regular);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTextColor(selected ? p.foreground : p.muted);
        tv.setGravity(Gravity.CENTER);
        tv.setMinWidth(UiStyle.dp(ctx, 56));
        tv.setPadding(UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8), 0);
        styleOption(ctx, p, tv, selected);
        tv.setOnClickListener(v -> {
            if (UiStyle.hapticsOn) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            if (!selected) Sounds.play("choose");
            onClick.run();
        });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 44));
        if (gap) lp.leftMargin = UiStyle.dp(ctx, 12);
        tv.setLayoutParams(lp);
        return tv;
    }

    // A new theme is revealed by a circle growing from the option picked over 550ms on --ease, with a brush of air
    // that rises into a lighter theme and falls into a darker one (select in theme.js). A choice that doesn't change the
    // colours on screen only moves the selection.
    // The reveal running, which a new pick takes over from, and what stops its sound.
    private static android.animation.ValueAnimator runningReveal;
    private static Runnable stopRevealSound = () -> {};

    static void endRunningReveal() {
        stopRevealSound.run();
        stopRevealSound = () -> {};
        if (runningReveal != null) {
            android.animation.ValueAnimator running = runningReveal;
            runningReveal = null;
            running.end();
        }
    }

    private static ScrollView findScrollView(View root) {
        if (root instanceof ScrollView) return (ScrollView) root;
        if (root instanceof ViewGroup) {
            ViewGroup vg = (ViewGroup) root;
            for (int i = 0; i < vg.getChildCount(); i++) {
                ScrollView found = findScrollView(vg.getChildAt(i));
                if (found != null) return found;
            }
        }
        return null;
    }

    static int currentScrollY(View root) {
        ScrollView sv = findScrollView(root);
        return sv != null ? sv.getScrollY() : 0;
    }

    static void restoreScrollY(View root, int scrollY) {
        if (scrollY <= 0) return;
        ScrollView sv = findScrollView(root);
        if (sv == null) return;
        sv.getViewTreeObserver().addOnPreDrawListener(new android.view.ViewTreeObserver.OnPreDrawListener() {
            @Override
            public boolean onPreDraw() {
                sv.getViewTreeObserver().removeOnPreDrawListener(this);
                sv.scrollTo(0, scrollY);
                return true;
            }
        });
    }

    private static void revealTheme(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg,
                                    View origin, Runnable apply) {
        int savedScrollY = currentScrollY(container);
        revealTheme(ctx, host, dlg, origin, apply, () -> {
            renderSettingsTop(ctx, host, container, stack, dlg, 0);
            restoreScrollY(container, savedScrollY);
        });
    }

    /** Applies a theme choice and draws the dialog again in it, revealed from the option picked. */
    static void revealTheme(Context ctx, Host host, Dialog dlg, View origin, Runnable apply, Runnable redraw) {
        ThemePalette before = host.palette();
        int[] at = new int[2];
        origin.getLocationInWindow(at);
        float cx = at[0] + origin.getWidth() / 2f;
        float cy = at[1] + origin.getHeight() / 2f;
        apply.run();
        ThemePalette after = host.palette();
        boolean changed = !after.id.equals(before.id);
        boolean reduced = android.provider.Settings.Global.getFloat(ctx.getContentResolver(),
                android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f;
        Window w = dlg.getWindow();
        View decor = w != null ? w.getDecorView() : null;
        android.graphics.Bitmap shot = null;
        if (changed && !reduced && decor instanceof ViewGroup && decor.getWidth() > 0 && decor.getHeight() > 0) {
            try {
                shot = android.graphics.Bitmap.createBitmap(decor.getWidth(), decor.getHeight(), android.graphics.Bitmap.Config.ARGB_8888);
                decor.draw(new Canvas(shot));
            } catch (RuntimeException | OutOfMemoryError e) {
                shot = null;
            }
        }
        // A pick while a reveal runs starts from the screen as it was then, part revealed (the picture just taken holds
        // the running reveal), so the earlier reveal and its sound end here rather than drawing over the new one.
        if (changed) endRunningReveal();
        redraw.run();
        if (!changed) return;
        if (shot == null) {
            Sounds.play("choose");
            return;
        }
        double lb = cieLightness(before.page), la = cieLightness(after.page);
        stopRevealSound = Sounds.playStoppable("themeReveal", 0, Math.abs(la - lb) < 30.0 ? "level" : la > lb ? "lighter" : "darker");
        final android.graphics.Bitmap old = shot;
        float radius = (float) Math.hypot(Math.max(cx, decor.getWidth() - cx), Math.max(cy, decor.getHeight() - cy));
        final float[] progress = {0f};
        View overlay = new View(ctx) {
            final android.graphics.Path hole = new android.graphics.Path();
            {
                setWillNotDraw(false);
            }
            @Override
            protected void onDraw(Canvas c) {
                float r = radius * progress[0];
                c.save();
                hole.rewind();
                hole.addCircle(cx, cy, r, android.graphics.Path.Direction.CW);
                c.clipOutPath(hole);
                c.drawBitmap(old, 0, 0, null);
                c.restore();
            }
        };
        ((ViewGroup) decor).addView(overlay, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        android.animation.ValueAnimator anim = android.animation.ValueAnimator.ofFloat(0f, 1f);
        anim.setDuration(Sounds.THEME_REVEAL_MS);
        anim.setInterpolator(UiStyle.EASE);
        anim.addUpdateListener(a -> {
            progress[0] = (float) a.getAnimatedValue();
            overlay.invalidate();
        });
        anim.addListener(new android.animation.AnimatorListenerAdapter() {
            @Override
            public void onAnimationEnd(android.animation.Animator animation) {
                if (runningReveal == anim) {
                    runningReveal = null;
                    stopRevealSound = () -> {};
                }
                ((ViewGroup) decor).removeView(overlay);
                old.recycle();
            }
        });
        runningReveal = anim;
        anim.start();
    }

    /** CIE L* lightness (0–100), matching packages/board/src/theme.js so dark-to-dark stays "level". */
    private static double cieLightness(int c) {
        double r = srgbToLinear(((c >> 16) & 0xFF) / 255.0);
        double g = srgbToLinear(((c >> 8) & 0xFF) / 255.0);
        double b = srgbToLinear((c & 0xFF) / 255.0);
        double y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        return y > 0.008856 ? 116.0 * Math.cbrt(y) - 16.0 : 903.3 * y;
    }

    private static double srgbToLinear(double v) {
        return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }

    // Each mode's themes in rows (.theme-cards, 6px apart), three to a row in Settings and four on the welcome screen: a
    // small board in the theme's colours and its name.
    static View buildThemePreviewGrid(
            Context ctx, Host host, String[] ids, String activeId, int cols, java.util.function.BiConsumer<String, View> onPick) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout grid = new LinearLayout(ctx);
        grid.setOrientation(LinearLayout.VERTICAL);

        for (int i = 0; i < ids.length; i += cols) {
            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(LinearLayout.HORIZONTAL);
            for (int c = 0; c < cols; c++) {
                int idx = i + c;
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f);
                if (c > 0) clp.leftMargin = UiStyle.dp(ctx, 6);
                if (idx >= ids.length) {
                    row.addView(new View(ctx), clp);
                    continue;
                }
                ThemePalette tp = ThemePalette.byId(ids[idx]).withCorners(host.corners());
                boolean selected = tp.id.equals(activeId);

                LinearLayout card = new LinearLayout(ctx);
                card.setOrientation(LinearLayout.VERTICAL);
                card.setPadding(UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 6));
                styleOption(ctx, p, card, selected);

                MiniBoardPreviewView preview = new MiniBoardPreviewView(ctx, tp);
                card.addView(preview, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 59)));

                TextView name = new TextView(ctx);
                name.setText(tp.label);
                name.setTypeface(fonts.regular);
                name.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                name.setTextColor(selected ? p.foreground : p.muted);
                UiStyle.cssLines(name, 12 * 1.3f);
                LinearLayout.LayoutParams nlp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                nlp.topMargin = UiStyle.dp(ctx, 6);
                name.setIncludeFontPadding(false);
                name.setBreakStrategy(android.text.Layout.BREAK_STRATEGY_SIMPLE);
                card.addView(name, nlp);

                card.setOnClickListener(v -> {
                    if (host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                    if (!selected) onPick.accept(tp.id, v);
                });
                row.addView(card, clp);
            }
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            if (i > 0) rlp.topMargin = UiStyle.dp(ctx, 6);
            grid.addView(row, rlp);
        }
        return grid;
    }

    // 3-column grid of launcher icon colour presets matching Noticas's original themes and selected Omarchy themes.
    private static View buildLauncherIconGrid(
            Context ctx, Host host, java.util.function.BiConsumer<String, View> onPick) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        String activeId = host.launcherIcon();
        LauncherIcons.Option[] options = LauncherIcons.ALL;
        int cols = 3;
        LinearLayout grid = new LinearLayout(ctx);
        grid.setOrientation(LinearLayout.VERTICAL);

        for (int i = 0; i < options.length; i += cols) {
            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(LinearLayout.HORIZONTAL);
            for (int c = 0; c < cols; c++) {
                int idx = i + c;
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f);
                if (c > 0) clp.leftMargin = UiStyle.dp(ctx, 6);
                if (idx >= options.length) {
                    row.addView(new View(ctx), clp);
                    continue;
                }
                LauncherIcons.Option opt = options[idx];
                boolean selected = opt.id.equals(activeId);

                LinearLayout card = new LinearLayout(ctx);
                card.setOrientation(LinearLayout.VERTICAL);
                card.setGravity(Gravity.CENTER_HORIZONTAL);
                card.setPadding(UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 8));
                styleOption(ctx, p, card, selected);

                LauncherIconPreviewView preview = new LauncherIconPreviewView(ctx, opt, p.line);
                card.addView(preview, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 42), UiStyle.dp(ctx, 42)));

                TextView name = new TextView(ctx);
                name.setText(opt.label);
                name.setTypeface(fonts.regular);
                name.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                name.setTextColor(selected ? p.foreground : p.muted);
                name.setGravity(Gravity.CENTER_HORIZONTAL);
                UiStyle.cssLines(name, 12 * 1.3f);
                LinearLayout.LayoutParams nlp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                nlp.topMargin = UiStyle.dp(ctx, 8);
                name.setIncludeFontPadding(false);
                name.setBreakStrategy(android.text.Layout.BREAK_STRATEGY_SIMPLE);
                card.addView(name, nlp);

                card.setOnClickListener(v -> {
                    if (host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                    if (!selected) onPick.accept(opt.id, v);
                });
                row.addView(card, clp);
            }
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            if (i > 0) rlp.topMargin = UiStyle.dp(ctx, 6);
            grid.addView(row, rlp);
        }
        return grid;
    }

    /** Crisp 42dp preview of an adaptive launcher icon: rounded tile with the Noticas mark. */
    private static final class LauncherIconPreviewView extends View {
        private final LauncherIcons.Option option;
        private final Paint bgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint borderPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint markPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path markPath = new Path();
        private final android.graphics.RectF rect = new android.graphics.RectF();

        LauncherIconPreviewView(Context ctx, LauncherIcons.Option option, int borderColor) {
            super(ctx);
            this.option = option;
            bgPaint.setStyle(Paint.Style.FILL);
            bgPaint.setColor(option.backgroundColor);
            borderPaint.setStyle(Paint.Style.STROKE);
            borderPaint.setStrokeWidth(UiStyle.dp(ctx, 1));
            borderPaint.setColor(borderColor);
            markPaint.setStyle(Paint.Style.FILL);
            markPaint.setColor(option.markColor);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float w = getWidth();
            float h = getHeight();
            if (w <= 0 || h <= 0) return;
            float inset = borderPaint.getStrokeWidth() / 2f;
            float radius = w * 0.24f;
            rect.set(inset, inset, w - inset, h - inset);
            canvas.drawRoundRect(rect, radius, radius, bgPaint);
            canvas.drawRoundRect(rect, radius, radius, borderPaint);

            // Mirrors ic_noticas.xml's 38dp mark inside the 72dp adaptive safe zone (52.8% of tile).
            float s = Math.min(w, h) / 72f;
            float ox = (w - 38f * s) / 2f;
            float oy = (h - 38f * s) / 2f;
            markPath.rewind();
            markPath.moveTo(ox, oy);
            markPath.lineTo(ox + 22.8f * s, oy);
            markPath.lineTo(ox + 22.8f * s, oy + 30.4f * s);
            markPath.lineTo(ox + 30.4f * s, oy + 30.4f * s);
            markPath.lineTo(ox + 30.4f * s, oy);
            markPath.lineTo(ox + 38f * s, oy);
            markPath.lineTo(ox + 38f * s, oy + 38f * s);
            markPath.lineTo(ox + 15.2f * s, oy + 38f * s);
            markPath.lineTo(ox + 15.2f * s, oy + 7.6f * s);
            markPath.lineTo(ox + 7.6f * s, oy + 7.6f * s);
            markPath.lineTo(ox + 7.6f * s, oy + 38f * s);
            markPath.lineTo(ox, oy + 38f * s);
            markPath.close();
            canvas.drawPath(markPath, markPaint);
        }
    }

    /** A board in the theme's own colours: a list holding Add task in the theme's highlight and two tasks (.theme-preview). */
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
            float d = getResources().getDisplayMetrics().density;
            ThemePalette.Surface sf = tp.surfaceStyle;
            float outerR = Math.min(sf.radiusControlDp * d, h * 0.25f);
            float cardR = Math.min(sf.radiusCardDp * d, (h - 12 * d) * 0.25f);
            // The checkbox's corners at the preview's size, so round ones look round here too.
            float checkR = sf.radiusCheckDp * 0.35f * d;
            paint.setStyle(Paint.Style.FILL);
            if (sf.paperGradientEnd != 0) {
                paint.setShader(new android.graphics.LinearGradient(
                        0, 0, 0, h, tp.page, sf.paperGradientEnd, android.graphics.Shader.TileMode.CLAMP));
            } else {
                paint.setShader(null);
                paint.setColor(tp.page);
            }
            if (outerR > 0f) canvas.drawRoundRect(0, 0, w, h, outerR, outerR, paint);
            else canvas.drawRect(0, 0, w, h, paint);
            // The list: 6px in, a 1px --panel-line frame on --surface, 6px padding, rows 7px tall 6px apart.
            float l = 6 * d, t = 6 * d, r = w - 6 * d, b = h - 6 * d;
            if (sf.surfaceGradientEnd != 0) {
                paint.setShader(new android.graphics.LinearGradient(
                        0, t, 0, b, tp.surface, sf.surfaceGradientEnd, android.graphics.Shader.TileMode.CLAMP));
            } else {
                paint.setShader(null);
                paint.setColor(tp.surface);
            }
            if (cardR > 0f) canvas.drawRoundRect(l, t, r, b, cardR, cardR, paint);
            else canvas.drawRect(l, t, r, b, paint);
            paint.setShader(null);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(d);
            paint.setColor(tp.selection);
            if (cardR > 0f) canvas.drawRoundRect(l + d / 2, t + d / 2, r - d / 2, b - d / 2, cardR, cardR, paint);
            else canvas.drawRect(l + d / 2, t + d / 2, r - d / 2, b - d / 2, paint);
            float x = l + 7 * d;
            float rowW = (r - 7 * d) - x;
            float[] shares = {0.45f, 0.55f, 0.38f};
            for (int i = 0; i < 3; i++) {
                float y = t + 7 * d + i * 13 * d;
                paint.setStyle(Paint.Style.FILL);
                if (i == 0) {
                    // Add task: a plus and a line in the theme's highlight.
                    paint.setColor(tp.accentText);
                    canvas.drawRect(x, y + 3 * d, x + 7 * d, y + 4 * d, paint);
                    canvas.drawRect(x + 3 * d, y, x + 4 * d, y + 7 * d, paint);
                } else {
                    paint.setColor(tp.foreground);
                    paint.setStyle(Paint.Style.STROKE);
                    if (checkR > 0f) canvas.drawRoundRect(x + d / 2, y + d / 2, x + 7 * d - d / 2, y + 7 * d - d / 2, checkR, checkR, paint);
                    else canvas.drawRect(x + d / 2, y + d / 2, x + 7 * d - d / 2, y + 7 * d - d / 2, paint);
                    paint.setStyle(Paint.Style.FILL);
                }
                canvas.drawRect(x + 11 * d, y + 2 * d, x + 11 * d + rowW * shares[i], y + 5 * d, paint);
            }
        }
    }

    // ---- Date & Time Sub-Page ----

    private static View buildDateTimePage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Date & time", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        LinearLayout body = settingsBody(ctx);

        String[][] rows = {{"Week starts on", "Mon", "Sun"}, {"Time format", "24h", "12h"}};
        for (int r = 0; r < rows.length; r++) {
            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setMinimumHeight(UiStyle.dp(ctx, 56));
            TextView lbl = new TextView(ctx);
            lbl.setText(rows[r][0]);
            lbl.setTypeface(fonts.regular);
            lbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            lbl.setTextColor(p.foreground);
            row.addView(lbl, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            final boolean week = r == 0;
            boolean firstSelected = week ? host.weekStartsMonday() : host.is24Hour();
            View firstOpt = smallOption(ctx, p, fonts, rows[r][1], firstSelected, false, () -> {
                if (week) host.setWeekStartsMonday(true); else host.setIs24Hour(true);
                renderSettingsTop(ctx, host, container, stack, dlg, 0);
            });
            firstOpt.setContentDescription(week ? "Monday" : "24-hour clock, 21:30");
            row.addView(firstOpt);
            View secondOpt = smallOption(ctx, p, fonts, rows[r][2], !firstSelected, true, () -> {
                if (week) host.setWeekStartsMonday(false); else host.setIs24Hour(false);
                renderSettingsTop(ctx, host, container, stack, dlg, 0);
            });
            secondOpt.setContentDescription(week ? "Sunday" : "12-hour clock, 9:30 PM");
            row.addView(secondOpt);
            body.addView(row);
        }

        shell.addView(body);
        return shell;
    }

    // ---- Recently Deleted Sub-Page ----

    // ---- About Sub-Page ----

    // About Noticas (about.js): the version, who makes it, the price, the license and the source, each a muted term
    // above its value.
    private static View buildAboutPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "About Noticas", stack.size() > 1,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = settingsBody(ctx);
        scroll.addView(body);
        ApkUpdateChecker.Release apkUpdate = BuildConfig.ALLOW_APK_UPDATES ? host.availableApkUpdate() : null;
        List<String[]> details = new ArrayList<>();
        details.add(new String[]{"Version", BuildConfig.VERSION_NAME, null});
        if (apkUpdate != null) {
            details.add(new String[]{"New version", "Download Noticas " + apkUpdate.version, apkUpdate.url});
        }
        details.add(new String[]{"Made by", "Grupico", "https://grupico.com"});
        details.add(new String[]{"Price", "Free", null});
        details.add(new String[]{"License", "GNU AGPL-3.0", "https://www.gnu.org/licenses/agpl-3.0.html"});
        details.add(new String[]{"Source code", "github.com/eliaspoveda/noticas", "https://github.com/eliaspoveda/noticas"});
        for (int i = 0; i < details.size(); i++) {
            String[] row = details.get(i);
            TextView term = new TextView(ctx);
            term.setText(row[0]);
            term.setTypeface(fonts.regular);
            term.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            term.setTextColor(p.muted);
            LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            tlp.topMargin = UiStyle.dp(ctx, i == 0 ? 0 : 12);
            body.addView(term, tlp);
            TextView value = new TextView(ctx);
            String url = row[2];
            if (url != null) {
                android.text.SpannableString u = new android.text.SpannableString(row[1]);
                u.setSpan(new android.text.style.UnderlineSpan(), 0, u.length(), 0);
                value.setText(u);
                value.setOnClickListener(v -> {
                    try {
                        ctx.startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW,
                                android.net.Uri.parse(url)));
                    } catch (RuntimeException ignored) { /* No browser. */ }
                });
            } else {
                value.setText(row[1]);
            }
            value.setTypeface(fonts.regular);
            value.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            value.setTextColor(p.foreground);
            UiStyle.cssLines(value, 15 * 1.45f);
            LinearLayout.LayoutParams vlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            vlp.topMargin = UiStyle.dp(ctx, 2);
            body.addView(value, vlp);
        }

        LinearLayout getApp = settingsRow(ctx, p, fonts, "download", "Get the app", null, false, () -> {
            try {
                ctx.startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW,
                        android.net.Uri.parse("https://noticas.org/download")));
            } catch (RuntimeException ignored) { /* No browser. */ }
        });
        LinearLayout.LayoutParams glp = (LinearLayout.LayoutParams) getApp.getLayoutParams();
        if (glp == null) glp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        glp.topMargin = UiStyle.dp(ctx, 16);
        body.addView(getApp, glp);

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    // =========================================================================
    // 2. MANAGE CATEGORIES (in Settings + standalone slide-up) & 50-ICON EDITOR
    // =========================================================================

    // ---- Delegating facade methods for extracted screen classes ----
    static java.util.Set<String> ownedSharedLists(Host host) {
        return TrashAndDataScreens.ownedSharedLists(host);
    }
    static java.util.Set<String> ownedSharedLists(JSONObject board, String me) {
        return TrashAndDataScreens.ownedSharedLists(board, me);
    }
    static JSONArray shownTrash(JSONObject board, java.util.Set<String> owned) {
        return TrashAndDataScreens.shownTrash(board, owned);
    }
    static boolean canPurge(JSONObject entry, java.util.Set<String> owned) {
        return TrashAndDataScreens.canPurge(entry, owned);
    }
    static String[] trashEntryDetails(JSONObject board, JSONObject entry) {
        return TrashAndDataScreens.trashEntryDetails(board, entry);
    }
    static String trashItemName(JSONObject item) {
        return TrashAndDataScreens.trashItemName(item);
    }
    static final long IMAGE_QUOTA_BYTES = TrashAndDataScreens.IMAGE_QUOTA_BYTES;
    static String megabytes(long bytes) {
        return TrashAndDataScreens.megabytes(bytes);
    }
    static void showArchivedCategories(Context ctx, Host host, Runnable closeParent) {
        CategoryAndListManagerScreens.showArchivedCategories(ctx, host, closeParent);
    }
    static void showCategoryManagerSlideUp(Context ctx, Host host) {
        CategoryAndListManagerScreens.showCategoryManagerSlideUp(ctx, host);
    }
    static void showListManagerSlideUp(Context ctx, Host host, String categoryId) {
        CategoryAndListManagerScreens.showListManagerSlideUp(ctx, host, categoryId);
    }
    static void showCategoryEditorDialog(
            Context ctx, Host host, JSONObject existing, Runnable closeParent, Runnable onSaved) {
        CategoryAndListManagerScreens.showCategoryEditorDialog(ctx, host, existing, closeParent, onSaved);
    }
    static void showSearchScreen(Context ctx, Host host) {
        SearchScreen.showSearchScreen(ctx, host);
    }
    static void showNewListScreen(Context ctx, Host host, String categoryId) {
        NewListScreen.showNewListScreen(ctx, host, categoryId);
    }
    static void showNewListScreen(Context ctx, Host host, String categoryId, Runnable onCreated) {
        NewListScreen.showNewListScreen(ctx, host, categoryId, onCreated);
    }
    static void showRenameListScreen(
            Context ctx, Host host, String categoryId, String listId, String currentName, Runnable onRenamed) {
        NewListScreen.showRenameListScreen(ctx, host, categoryId, listId, currentName, onRenamed);
    }

    // =========================================================================
    // SHARED ROW / INPUT HELPERS
    // =========================================================================

    static View divider(Context ctx, int color) {
        return UiStyle.lineView(ctx, color);
    }

    static EditText styledInput(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, String hint, String value, int inputType) {
        return UiStyle.styledInput(ctx, p, fonts, hint, value, inputType);
    }

    // A switch row (.settings-toggle): label and switch, 56px tall on touch screens; switching plays its click.
    static LinearLayout switchRow(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, String label, boolean initial, Consumer<Boolean> onToggle) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(UiStyle.dp(ctx, 56));
        row.setPadding(0, UiStyle.dp(ctx, 4), 0, UiStyle.dp(ctx, 4));
        row.setBackground(UiStyle.pressedControl(ctx, p));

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
            boolean wasHapticsOn = UiStyle.hapticsOn;
            sw.setChecked(next);
            onToggle.accept(next);
            if (UiStyle.hapticsOn) {
                v.performHapticFeedback(!wasHapticsOn ? UiStyle.haptic("confirm") : HapticFeedbackConstants.CLOCK_TICK);
            }
            Sounds.play(next ? "switchOn" : "switchOff");
        });
        return row;
    }
}
