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
        List<String> recentSearches();

        void dispatch(JSONObject action);
        void setTheme(String mode, String light, String dark);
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
    private static final java.util.Set<Dialog> modalDialogs =
            java.util.Collections.newSetFromMap(new java.util.WeakHashMap<>());
    private static boolean buildingModal;

    /** .compact-dialog: 2px accent ring, 12px from the screen's edges, over a 44% black backdrop. */
    private static final class ModalFrame extends FrameLayout {
        ModalFrame(Context ctx) { super(ctx); }
    }

    private static final android.view.animation.Interpolator EASE =
            new android.view.animation.PathInterpolator(0.2f, 0.8f, 0.2f, 1f);
    private static final android.view.animation.Interpolator EASE_EXIT =
            new android.view.animation.PathInterpolator(0.4f, 0f, 1f, 1f);
    private static final android.view.animation.Interpolator PAGE_EASE =
            new android.view.animation.PathInterpolator(0.2f, 0.75f, 0.25f, 1f);

    // app.js noticasBack: Back while a category is being dragged in the manager cancels the drag first.
    private static Runnable cancelManagerDrag;

    private static boolean cancelManagerDrag() {
        Runnable c = cancelManagerDrag;
        if (c == null) return false;
        c.run();
        return true;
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

    private static void showSettingsAt(Context ctx, Host host, String initialSubpage) {
        showSettingsAt(ctx, host, initialSubpage, false);
    }

    private static void showSettingsAt(Context ctx, Host host, String initialSubpage, boolean modal) {
        final List<String> pageStack = new ArrayList<>();
        pageStack.add(initialSubpage != null ? initialSubpage : "root");

        final FrameLayout container = new FrameLayout(ctx);
        final boolean[] closing = new boolean[1];

        // The panel slides in from the screen's right edge over the board (260ms, --ease) and back out to it when closed
        // (200ms, --ease-exit), with the Settings blade's brush of air each way.
        Dialog dlg = new Dialog(ctx, android.R.style.Theme_NoTitleBar) {
            @Override
            public void onBackPressed() {
                if (cancelManagerDrag()) return;
                if (pageStack.size() > 1) {
                    pageStack.remove(pageStack.size() - 1);
                    renderSettingsTop(ctx, host, container, pageStack, this, -1);
                } else {
                    dismiss();
                }
            }

            @Override
            public void dismiss() {
                if (closing[0]) return;
                closing[0] = true;
                if (modal) {
                    // dialog-out: a quick fade, a little down.
                    View frame = (View) container.getParent();
                    frame.animate().cancel();
                    frame.animate().alpha(0f).translationY(UiStyle.dp(ctx, 8)).setDuration(105)
                            .setInterpolator(EASE_EXIT).withEndAction(super::dismiss).start();
                    return;
                }
                Sounds.play("bladeClose");
                View panel = container.getTag() instanceof View ? (View) container.getTag() : container;
                float width = panel.getWidth() > 0 ? panel.getWidth()
                        : ctx.getResources().getDisplayMetrics().widthPixels;
                panel.animate().cancel();
                panel.animate().translationX(width).setDuration(200).setInterpolator(EASE_EXIT)
                        .withEndAction(super::dismiss).start();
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
            int ring = UiStyle.dp(ctx, 2);
            frame.setPadding(ring, ring, ring, ring);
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
        dlg.setContentView(container);
        renderSettingsTop(ctx, host, container, pageStack, dlg, 0);
        UiStyle.show(dlg);
        View slider = content != null ? content : container;
        if (content != null) content.setBackgroundColor(host.palette().background);
        final View panel = slider;
        panel.setTranslationX(ctx.getResources().getDisplayMetrics().widthPixels);
        panel.animate().translationX(0f).setDuration(260).setInterpolator(EASE).start();
        Sounds.play("bladeOpen");
        // dismiss() slides the same view.
        container.setTag(panel);
    }

    private static void pushPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg, String page) {
        stack.add(page);
        renderSettingsTop(ctx, host, container, stack, dlg, 1);
    }

    private static void popPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        if (stack.size() > 1) {
            stack.remove(stack.size() - 1);
            renderSettingsTop(ctx, host, container, stack, dlg, -1);
        } else {
            dlg.dismiss();
        }
    }

    // direction: 1 forward, -1 back, 0 none. As the web panel moves between pages (animateAccountPanelNavigation):
    // the old page slides 30px away and fades over the first 35% of 260ms, then the new one slides in from 30px.
    private static void renderSettingsTop(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg, int direction) {
        ThemePalette p = host.palette();
        container.setBackgroundColor(p.background);
        boolean modal = modalDialogs.contains(dlg);
        if (modal && container.getParent() instanceof ModalFrame) {
            ((View) container.getParent()).setBackgroundColor(p.accent);
        } else {
            if (container.getParent() instanceof View) ((View) container.getParent()).setBackgroundColor(p.background);
            UiStyle.fitSystemBars(dlg, p.background);
        }

        String page = stack.get(stack.size() - 1);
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
        container.addView(view, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        if (direction != 0) {
            float slide = UiStyle.dp(ctx, 30) * direction;
            long handoff = Math.round(260 * 0.35);
            if (outgoing != null) {
                outgoing.setEnabled(false);
                outgoing.animate().cancel();
                outgoing.animate().alpha(0f).translationX(-slide).setDuration(handoff).setInterpolator(EASE_EXIT)
                        .withEndAction(() -> container.removeView(outgoing)).start();
            }
            view.setAlpha(0f);
            view.setTranslationX(slide);
            view.animate().alpha(1f).translationX(0f).setStartDelay(outgoing != null ? handoff : 0)
                    .setDuration(outgoing != null ? 260 - handoff : 260).setInterpolator(PAGE_EASE).start();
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
        header.setPadding(UiStyle.dp(ctx, showBack ? 8 : buildingModal ? 16 : 20), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 6));

        if (showBack) {
            NoticasIcons.IconView back = new NoticasIcons.IconView(ctx, "chevron-left", 24f, p.muted);
            back.setContentDescription("Back");
            back.setBackground(pressedBackground(p));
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
        tv.setTypeface(fonts.medium);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        tv.setTextColor(p.foreground);
        tv.setSingleLine(true);
        tv.setEllipsize(TextUtils.TruncateAt.END);
        header.addView(tv, new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 44), 1f));
        tv.setGravity(Gravity.CENTER_VERTICAL);

        if (!showBack && onClose != null) {
            NoticasIcons.IconView close = new NoticasIcons.IconView(ctx, "close", 20f, p.muted);
            close.setContentDescription("Close");
            close.setBackground(pressedBackground(p));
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
    static android.graphics.drawable.Drawable pressedBackground(ThemePalette p) {
        android.graphics.drawable.StateListDrawable d = new android.graphics.drawable.StateListDrawable();
        d.addState(new int[]{android.R.attr.state_pressed}, new ColorDrawable(p.hoverHighlight));
        d.addState(new int[]{}, new ColorDrawable(0));
        d.setExitFadeDuration(150);
        return d;
    }

    // The settings page's body (.settings-page): 8/20/24 padding, groups of rows split by a 1px line.
    private static LinearLayout settingsBody(Context ctx) {
        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        // .compact-dialog-body in a modal: 3/16/16.
        if (buildingModal) body.setPadding(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 3), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16));
        else body.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 24));
        body.setClipToPadding(false);
        return body;
    }

    // Between two groups: an 8px gap, a 1px --panel-line and 8px more (.settings-page>*+* on touch screens).
    private static void settingsBreak(Context ctx, ThemePalette p, LinearLayout body) {
        View line = new View(ctx);
        line.setBackgroundColor(p.selection);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 1));
        lp.topMargin = UiStyle.dp(ctx, 8);
        lp.bottomMargin = UiStyle.dp(ctx, 8);
        body.addView(line, lp);
    }

    // A row that opens a page: the label, its value on the right in --muted, then a small chevron. 56px tall on touch
    // screens, the press highlight reaching the panel's edges.
    private static LinearLayout settingsRow(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String label, View value,
                                            boolean chevron, Runnable onClick) {
        return settingsRow(ctx, p, fonts, null, label, value, chevron, onClick);
    }

    // The same row led by an icon (.settings-icon-row): 18px in --muted, 12px before the label.
    private static LinearLayout settingsRow(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String icon, String label,
                                            View value, boolean chevron, Runnable onClick) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(UiStyle.dp(ctx, 56));
        row.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 12));
        row.setBackground(pressedBackground(p));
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

    private static TextView settingsValue(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text) {
        TextView v = new TextView(ctx);
        v.setText(text);
        v.setTypeface(fonts.regular);
        v.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        v.setTextColor(p.muted);
        v.setGravity(Gravity.END);
        return v;
    }

    // The chevron after a row that opens a page: a 6px corner turned 45deg, in --muted, 1px.
    private static final class SettingsChevronView extends View {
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
        View v = new View(ctx) {
            final Paint fill = new Paint();
            @Override
            protected void onDraw(Canvas c) {
                float d = getResources().getDisplayMetrics().density;
                float w = getWidth(), h = getHeight();
                fill.setColor(theme.background);
                c.drawRect(d, d, w - d, h - d, fill);
                float barW = w - 2 * d - 14 * d;
                float top = h / 2f - (3 * d + 2.5f * d);
                fill.setColor(theme.accentText);
                c.drawRect(d + 7 * d, top, d + 7 * d + barW, top + 3 * d, fill);
                fill.setColor(theme.foreground);
                c.drawRect(d + 7 * d, top + 8 * d, d + 7 * d + barW * 0.7f, top + 11 * d, fill);
            }
        };
        v.setBackground(UiStyle.sharpBox(0, shown.line, UiStyle.dp(ctx, 1)));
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

        // The account, showing its name (or email) on the right, when signed in.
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
        int trashCount = shownTrash(host.currentBoard(), ownedSharedLists(host)).length();
        body.addView(settingsRow(ctx, p, fonts, "Recently deleted",
                trashCount > 0 ? settingsValue(ctx, p, fonts, String.valueOf(trashCount)) : null, true,
                () -> pushPage(ctx, host, container, stack, dlg, "trash")));
        double wsShare = measureBoardStorage(host.currentBoard()).total / (double) (1024 * 1024);
        long imgBytes = (BuildConfig.AUTHENTICATED && host.isSignedIn()) ? host.lastImageUsage() : -1;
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
        body.addView(settingsRow(ctx, p, fonts, "About", null, true,
                () -> pushPage(ctx, host, container, stack, dlg, "about")));

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    // ---- Account (settings.js accountMenuHTML, credential-settings.js, recovery-code-settings.js) ----

    // Whether the account has a recovery code, as last read (null before the first answer).
    private static Boolean recoveryCodeSetUp;
    // An email change whose codes are confirmed but whose sign-in details weren't saved (emailChangeUnfinished).
    private static boolean emailChangeUnfinished;

    private static View buildAccountPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Account", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = settingsBody(ctx);
        scroll.addView(body);

        String name = host.accountName();
        boolean hasName = name != null && !name.trim().isEmpty();
        body.addView(settingsRow(ctx, p, fonts, "Name", settingsValue(ctx, p, fonts, hasName ? name.trim() : "Not set"), true,
                () -> pushPage(ctx, host, container, stack, dlg, "account.name")));
        TextView emailValue = settingsValue(ctx, p, fonts, emailChangeUnfinished ? "Finish email change" : host.accountEmail());
        if (emailChangeUnfinished) emailValue.setTextColor(p.danger);
        emailValue.setSingleLine(true);
        emailValue.setEllipsize(TextUtils.TruncateAt.END);
        body.addView(settingsRow(ctx, p, fonts, "Email", emailValue, true,
                () -> pushPage(ctx, host, container, stack, dlg, emailChangeUnfinished ? "account.finishEmail" : "account.email")));
        body.addView(settingsRow(ctx, p, fonts, "Change password", null, true,
                () -> pushPage(ctx, host, container, stack, dlg, "account.password")));
        TextView recoveryValue = settingsValue(ctx, p, fonts,
                Boolean.FALSE.equals(recoveryCodeSetUp) ? "Not set up" : "");
        body.addView(settingsRow(ctx, p, fonts, "Recovery code", recoveryValue, true,
                () -> pushPage(ctx, host, container, stack, dlg, "account.recovery")));
        body.addView(settingsRow(ctx, p, fonts, "Blocked people", null, true,
                () -> pushPage(ctx, host, container, stack, dlg, "account.blocked")));
        settingsBreak(ctx, p, body);
        body.addView(settingsRow(ctx, p, fonts, "Sign out", null, true, () -> confirmSignOut(ctx, host, dlg)));
        LinearLayout delete = settingsRow(ctx, p, fonts, "Delete account", null, true,
                () -> pushPage(ctx, host, container, stack, dlg, "account.delete"));
        ((TextView) delete.getChildAt(0)).setTextColor(p.danger);
        body.addView(delete);

        try {
            host.runShareAction(new JSONObject().put("type", "account_recovery_status"), res -> {
                if (!res.optBoolean("ok")) return;
                recoveryCodeSetUp = res.optBoolean("hasRecoveryCode");
                recoveryValue.setText(recoveryCodeSetUp ? "" : "Not set up");
            });
            host.runShareAction(new JSONObject().put("type", "account_email_status"), res -> {
                if (!res.optBoolean("ok")) return;
                emailChangeUnfinished = res.optBoolean("unfinished");
                emailValue.setText(emailChangeUnfinished ? "Finish email change" : res.optString("email", host.accountEmail()));
                emailValue.setTextColor(emailChangeUnfinished ? p.danger : p.muted);
            });
        } catch (JSONException ignored) { /* Literal keys. */ }

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    private static View buildBlockedPeoplePage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Blocked people", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = settingsBody(ctx);
        scroll.addView(body);

        TextView intro = new TextView(ctx);
        intro.setText("People you blocked can’t invite you to shared lists or categories.");
        intro.setTypeface(fonts.regular);
        intro.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        intro.setTextColor(p.muted);
        LinearLayout.LayoutParams introLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        introLp.bottomMargin = UiStyle.dp(ctx, 12);
        body.addView(intro, introLp);

        LinearLayout listBox = new LinearLayout(ctx);
        listBox.setOrientation(LinearLayout.VERTICAL);
        body.addView(listBox, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView status = new TextView(ctx);
        status.setText("Loading…");
        status.setTypeface(fonts.regular);
        status.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        status.setTextColor(p.muted);
        listBox.addView(status);

        TextView errorView = new TextView(ctx);
        errorView.setTypeface(fonts.regular);
        errorView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        errorView.setTextColor(p.danger);
        errorView.setVisibility(View.GONE);
        LinearLayout.LayoutParams errLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        errLp.topMargin = UiStyle.dp(ctx, 12);
        body.addView(errorView, errLp);

        final boolean[] busy = {false};
        final List<JSONObject> rows = new ArrayList<>();
        final Runnable[] render = new Runnable[1];
        render[0] = () -> {
            listBox.removeAllViews();
            if (rows.isEmpty()) {
                TextView empty = new TextView(ctx);
                empty.setText("No blocked people.");
                empty.setTypeface(fonts.regular);
                empty.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
                empty.setTextColor(p.muted);
                listBox.addView(empty);
                return;
            }
            for (int i = 0; i < rows.size(); i++) {
                JSONObject person = rows.get(i);
                String senderId = person.optString("id");
                String name = person.optString("name");
                String email = person.optString("email");
                LinearLayout row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setPadding(0, UiStyle.dp(ctx, 10), 0, UiStyle.dp(ctx, 10));

                LinearLayout info = new LinearLayout(ctx);
                info.setOrientation(LinearLayout.VERTICAL);
                TextView primary = new TextView(ctx);
                primary.setText(!name.isEmpty() ? name : email);
                primary.setTypeface(fonts.regular);
                primary.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                primary.setTextColor(p.foreground);
                info.addView(primary);
                if (!name.isEmpty() && !email.isEmpty()) {
                    TextView secondary = new TextView(ctx);
                    secondary.setText(email);
                    secondary.setTypeface(fonts.regular);
                    secondary.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                    secondary.setTextColor(p.muted);
                    info.addView(secondary);
                }
                row.addView(info, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

                TextView unblock = new TextView(ctx);
                unblock.setText("Unblock");
                unblock.setTypeface(fonts.semiBold);
                unblock.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
                unblock.setTextColor(p.accent);
                unblock.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8));
                unblock.setClickable(true);
                unblock.setFocusable(true);
                unblock.setOnClickListener(v -> {
                    if (busy[0] || senderId.isEmpty()) return;
                    busy[0] = true;
                    errorView.setVisibility(View.GONE);
                    try {
                        host.runShareAction(new JSONObject().put("type", "unblock_sender").put("senderId", senderId), res -> {
                            busy[0] = false;
                            if (!res.optBoolean("ok")) {
                                errorView.setText(res.optString("error", "Couldn’t reach Noticas. Check your connection and try again."));
                                errorView.setVisibility(View.VISIBLE);
                                return;
                            }
                            for (int k = rows.size() - 1; k >= 0; k--) {
                                if (senderId.equals(rows.get(k).optString("id"))) rows.remove(k);
                            }
                            render[0].run();
                        });
                    } catch (JSONException ignored) {
                        busy[0] = false;
                    }
                });
                row.addView(unblock);
                listBox.addView(row, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            }
        };

        try {
            host.runShareAction(new JSONObject().put("type", "blocked_senders"), res -> {
                if (!res.optBoolean("ok")) {
                    rows.clear();
                    render[0].run();
                    errorView.setText(res.optString("error", "Couldn’t reach Noticas. Check your connection and try again."));
                    errorView.setVisibility(View.VISIBLE);
                    return;
                }
                rows.clear();
                JSONArray arr = res.optJSONArray("people");
                if (arr != null) {
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject item = arr.optJSONObject(i);
                        if (item != null) rows.add(item);
                    }
                }
                render[0].run();
            });
        } catch (JSONException ignored) { /* Literal keys. */ }

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    /** confirmSignOut: the web's Sign out? dialog. Unsynced changes wait on this device for the account to sign in again. */
    private static void confirmSignOut(Context ctx, Host host, Dialog dlg) {
        ThemePalette p = host.palette();
        boolean pending = host.hasPendingSync();
        String msg = pending
                ? "Some changes on this device haven’t synced yet. They stay on this device and sync when you sign in here again. Until then your other devices won’t have them."
                : "You’ll need to sign in again to see your tasks.";
        UiStyle.showDiscardDialog(ctx, p, host.fonts(), "Sign out?", msg, "Cancel",
                pending ? "Sign out anyway" : "Sign out", () -> {
                    dlg.dismiss();
                    host.requestSignOut();
                });
    }

    /** A form page of the account (accountForm): its fields, an alert, and the one action in a bar at the bottom. */
    private static final class AccountForm {
        final Context ctx;
        final Host host;
        final ThemePalette p;
        final UiStyle.Fonts fonts;
        final LinearLayout shell;
        final LinearLayout body;
        final TextView alert;
        final TextView submit;
        final View back;
        final List<Object[]> checked = new ArrayList<>();
        final List<View> controls = new ArrayList<>();
        View last;
        boolean busy;
        Runnable action;

        AccountForm(Context ctx, Host host, String title, String submitLabel, boolean danger, Runnable goBack, Runnable close) {
            this.ctx = ctx;
            this.host = host;
            p = host.palette();
            fonts = host.fonts();
            shell = buildSettingsPageShell(ctx, host, title, true, () -> { if (!busy) goBack.run(); }, close);
            back = ((ViewGroup) shell.getChildAt(0)).getChildAt(0);
            ScrollView scroll = new ScrollView(ctx);
            body = new LinearLayout(ctx);
            body.setOrientation(LinearLayout.VERTICAL);
            // .compact-dialog-body: 3px above, 16px around.
            body.setPadding(dp(16), dp(3), dp(16), dp(16));
            scroll.addView(body);
            shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
            alert = text("", 13, p.danger, 1.5f);
            alert.setVisibility(View.GONE);
            alert.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_ASSERTIVE);
            // .dialog-actions: a rule above, 12/16 around, the action at the end.
            LinearLayout bar = new LinearLayout(ctx);
            bar.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
            bar.setPadding(dp(16), dp(12), dp(16), dp(12));
            bar.setBackground(topRule(p.selection));
            submit = new TextView(ctx);
            submit.setText(submitLabel);
            submit.setTypeface(danger ? fonts.regular : fonts.bold);
            submit.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            submit.setGravity(Gravity.CENTER);
            submit.setPadding(dp(20), 0, dp(20), 0);
            submit.setTextColor(danger ? p.background : p.foreground);
            submit.setBackground(danger ? UiStyle.sharpBox(p.danger, p.danger, dp(1))
                    : UiStyle.sharpBox(p.accentTint, p.accent, dp(1)));
            submit.setForeground(pressedBackground(p));
            submit.setClickable(true);
            submit.setFocusable(true);
            submit.setOnClickListener(v -> submit());
            bar.addView(submit, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)));
            shell.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            controls.add(submit);
        }

        int dp(float v) { return Math.round(v * ctx.getResources().getDisplayMetrics().density); }

        TextView text(String s, int sp, int color, float line) {
            TextView t = new TextView(ctx);
            t.setText(s);
            t.setTypeface(fonts.regular);
            t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
            t.setTextColor(color);
            t.setIncludeFontPadding(false);
            float px = sp * line * ctx.getResources().getDisplayMetrics().density;
            Paint.FontMetrics fm = t.getPaint().getFontMetrics();
            float half = (px - (fm.descent - fm.ascent)) / 2f;
            t.setLineHeight(Math.round(px));
            t.setFirstBaselineToTopHeight(Math.max(0, Math.round(half - fm.ascent)));
            t.setLastBaselineToBottomHeight(Math.max(0, Math.round(half + fm.descent)));
            return t;
        }

        void add(View v, int height, int top) {
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, height);
            lp.topMargin = top;
            body.addView(v, lp);
            last = v;
        }

        /** .signin-hint as the form's first line: 4px below it, and the first label 24px. */
        TextView hint(String s) {
            TextView t = text(s, 13, p.muted, 1.5f);
            add(t, ViewGroup.LayoutParams.WRAP_CONTENT, last == null ? 0 : dp(8));
            return t;
        }

        TextView label(String s) {
            TextView t = text(s, 13, p.foreground, 1.3f);
            t.setTypeface(fonts.medium);
            add(t, ViewGroup.LayoutParams.WRAP_CONTENT, last == null ? 0 : dp(24));
            return t;
        }

        EditText input(int type) {
            EditText et = new EditText(ctx);
            et.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            et.setSingleLine(true);
            et.setInputType(type);
            et.setTypeface(fonts.regular);
            et.setTextColor(p.foreground);
            et.setPadding(dp(12), 0, dp(12), 0);
            et.setBackground(UiStyle.sharpBox(0, p.fieldLine, dp(1)));
            et.addTextChangedListener(new android.text.TextWatcher() {
                @Override public void beforeTextChanged(CharSequence c, int a, int b, int d) {}
                @Override public void onTextChanged(CharSequence c, int a, int b, int d) {}
                @Override public void afterTextChanged(android.text.Editable e) { mark(et, false); }
            });
            controls.add(et);
            return et;
        }

        void mark(EditText et, boolean invalid) {
            if (invalid == Boolean.TRUE.equals(et.getTag())) return;
            et.setTag(invalid);
            et.setBackground(UiStyle.sharpBox(0, invalid ? p.danger : p.fieldLine, dp(invalid ? 2 : 1)));
        }

        EditText field(int type, String kind, int top) {
            EditText et = input(type);
            add(et, dp(49), top);
            checked.add(new Object[]{et, kind});
            return et;
        }

        /** passwordField: the field and its eye, after its label (or a label row with an action). */
        EditText password(String labelText, String kind, TextView action, int labelGap) {
            if (labelText == null) {
                // The caller has put its own label above (the delete page's, under its description).
            } else if (action == null) {
                label(labelText);
            } else {
                LinearLayout row = new LinearLayout(ctx);
                row.setGravity(Gravity.CENTER_VERTICAL);
                TextView l = text(labelText, 13, p.foreground, 1.3f);
                l.setTypeface(fonts.medium);
                row.addView(l, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                row.addView(action, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(44));
                lp.topMargin = (last == null ? 0 : dp(24)) - dp(13.5f);
                lp.bottomMargin = -dp(13.5f);
                body.addView(row, lp);
                last = row;
                controls.add(action);
            }
            FrameLayout box = new FrameLayout(ctx);
            EditText et = input(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
            et.setPadding(dp(12), 0, dp(48), 0);
            box.addView(et, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(49)));
            final boolean[] shown = {false};
            NoticasIcons.IconView eye = new NoticasIcons.IconView(ctx, "eye", 20f, p.muted);
            eye.setContentDescription("Show password");
            eye.setOnClickListener(v -> {
                shown[0] = !shown[0];
                int sel = et.getSelectionEnd();
                et.setInputType(InputType.TYPE_CLASS_TEXT | (shown[0]
                        ? InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD : InputType.TYPE_TEXT_VARIATION_PASSWORD));
                et.setTypeface(fonts.regular);
                if (sel >= 0) et.setSelection(Math.min(sel, et.length()));
                eye.setIcon(shown[0] ? "eye-off" : "eye");
                eye.setContentDescription(shown[0] ? "Hide password" : "Show password");
            });
            FrameLayout.LayoutParams elp = new FrameLayout.LayoutParams(dp(44), dp(44), Gravity.END | Gravity.CENTER_VERTICAL);
            elp.rightMargin = dp(2);
            box.addView(eye, elp);
            add(box, dp(49), labelGap);
            checked.add(new Object[]{et, kind});
            if ("newPassword".equals(kind)) {
                TextView h = text("", 12, p.muted, 1.5f);
                add(h, ViewGroup.LayoutParams.WRAP_CONTENT, dp(8));
                UiStyle.bindPasswordHint(et, h, p);
            }
            return et;
        }

        EditText[] newPasswords(String labelText) {
            EditText pw = password(labelText, "newPassword", null, dp(8));
            EditText confirm = password("Confirm password", "confirm", null, dp(8));
            TextView match = text("", 12, p.muted, 1.5f);
            add(match, ViewGroup.LayoutParams.WRAP_CONTENT, dp(8));
            match.setVisibility(View.GONE);
            android.text.TextWatcher w = new android.text.TextWatcher() {
                @Override public void beforeTextChanged(CharSequence c, int a, int b, int d) {}
                @Override public void onTextChanged(CharSequence c, int a, int b, int d) {}
                @Override public void afterTextChanged(android.text.Editable e) {
                    String typed = confirm.getText().toString(), first = pw.getText().toString();
                    boolean matches = !typed.isEmpty() && typed.equals(first);
                    boolean wrong = !matches && !typed.isEmpty()
                            && typed.codePointCount(0, typed.length()) >= first.codePointCount(0, first.length());
                    match.setText(matches ? "✓ The passwords match" : wrong ? "The passwords don’t match." : "");
                    match.setTextColor(matches ? p.success : wrong ? p.danger : p.muted);
                    match.setVisibility(matches || wrong ? View.VISIBLE : View.GONE);
                }
            };
            pw.addTextChangedListener(w);
            confirm.addTextChangedListener(w);
            return new EditText[]{pw, confirm};
        }

        /** The alert under the fields, then the page is done being built. */
        View build() {
            add(alert, ViewGroup.LayoutParams.WRAP_CONTENT, dp(12));
            return shell;
        }

        void setAlert(String s) {
            alert.setText(s == null ? "" : s);
            alert.setVisibility(s == null || s.isEmpty() ? View.GONE : View.VISIBLE);
        }

        String fieldProblem() {
            for (Object[] c : checked) {
                EditText et = (EditText) c[0];
                if (!et.isEnabled()) continue;
                String kind = (String) c[1];
                boolean isPassword = !"email".equals(kind) && !"code".equals(kind) && !"text".equals(kind);
                String v = isPassword ? et.getText().toString() : et.getText().toString().trim();
                String problem = null;
                if ("text".equals(kind)) continue;
                if (v.isEmpty()) {
                    problem = "email".equals(kind) ? "Enter your email address."
                            : "code".equals(kind) ? "Enter the code from the email."
                            : "confirm".equals(kind) ? "Enter the password again to confirm it." : "Enter your password.";
                } else if ("email".equals(kind) && !android.util.Patterns.EMAIL_ADDRESS.matcher(v).matches()) {
                    problem = "Enter a valid email address, like name@example.com.";
                } else if ("code".equals(kind) && !v.matches("[0-9]{6}([0-9]{2})?")) {
                    problem = "Enter the whole code from the email, digits only.";
                } else if ("newPassword".equals(kind) || "confirm".equals(kind)) {
                    problem = UiStyle.passwordProblem(v);
                }
                if (problem != null) {
                    mark(et, true);
                    et.requestFocus();
                    return problem;
                }
            }
            return null;
        }

        String mismatch(EditText[] pw) {
            boolean differ = !pw[0].getText().toString().equals(pw[1].getText().toString());
            mark(pw[1], differ);
            if (differ) pw[1].requestFocus();
            return differ ? "The passwords don’t match." : null;
        }

        void submit() {
            if (busy) return;
            String problem = fieldProblem();
            setAlert(problem);
            if (problem == null && action != null) action.run();
        }

        /** Runs an account action with every control locked and the button saying it is working. */
        void run(String working, JSONObject request, Consumer<JSONObject> then) {
            busy = true;
            CharSequence label = submit.getText();
            for (View c : controls) c.setEnabled(false);
            back.setEnabled(false);
            submit.setAlpha(.4f);
            submit.setText(working);
            setAlert(null);
            host.runShareAction(request, res -> {
                busy = false;
                for (View c : controls) c.setEnabled(!"locked".equals(c.getContentDescription()));
                back.setEnabled(true);
                submit.setAlpha(1f);
                submit.setText(label);
                then.accept(res);
            });
        }

        void submitOnDone(EditText et) {
            et.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_DONE);
            et.setOnEditorActionListener((v, id, ev) -> {
                // A hardware Enter comes as a key down and up: acting on the up keeps it from reaching the next page.
                if (ev != null) {
                    if (ev.getKeyCode() != android.view.KeyEvent.KEYCODE_ENTER) return false;
                    if (ev.getAction() == android.view.KeyEvent.ACTION_UP) submit();
                    return true;
                }
                if (id != android.view.inputmethod.EditorInfo.IME_ACTION_DONE) return false;
                submit();
                return true;
            });
        }
    }

    static android.graphics.drawable.Drawable topRule(int color) {
        android.graphics.drawable.ShapeDrawable rule = new android.graphics.drawable.ShapeDrawable();
        rule.getPaint().setColor(color);
        android.graphics.drawable.LayerDrawable ld = new android.graphics.drawable.LayerDrawable(
                new android.graphics.drawable.Drawable[]{rule});
        ld.setLayerGravity(0, Gravity.TOP | Gravity.FILL_HORIZONTAL);
        ld.setLayerHeight(0, 1);
        return ld;
    }

    static JSONObject req(Object... kv) {
        JSONObject o = new JSONObject();
        try {
            for (int i = 0; i + 1 < kv.length; i += 2) o.put((String) kv[i], kv[i + 1]);
        } catch (JSONException ignored) { /* Keys are strings. */ }
        return o;
    }

    /** done: back to the account's rows, with a toast saying what changed. */
    private static void accountDone(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg, String message) {
        while (stack.size() > 1 && !"account".equals(stack.get(stack.size() - 1))) stack.remove(stack.size() - 1);
        renderSettingsTop(ctx, host, container, stack, dlg, -1);
        ToastStack toast = new ToastStack(ctx, container);
        toast.setTheme(host.palette(), host.fonts());
        int w = ctx.getResources().getDisplayMetrics().widthPixels;
        toast.place(UiStyle.dp(ctx, 16), w);
        toast.showTimed(message, true);
    }

    private static View buildAccountNamePage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        AccountForm f = new AccountForm(ctx, host, "Name", "Save", false, () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        f.hint("Optional. It is shown in place of your email address.");
        f.label("Name");
        EditText name = f.field(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_WORDS, "text", f.dp(8));
        name.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(50)});
        String current = host.accountName();
        if (current != null) name.setText(current.trim());
        f.submitOnDone(name);
        f.action = () -> {
            String value = name.getText().toString().trim();
            String before = current == null ? "" : current.trim();
            if (value.equals(before)) {
                accountDone(ctx, host, container, stack, dlg, value.isEmpty() ? "Name removed." : "Name saved.");
                return;
            }
            f.run("Please wait…", req("type", "account_set_name", "name", value), res -> {
                if (!res.optBoolean("ok")) { f.setAlert(res.optString("error", "Couldn’t save your name. Try again.")); return; }
                accountDone(ctx, host, container, stack, dlg, value.isEmpty() ? "Name removed." : "Name saved.");
            });
        };
        return f.build();
    }

    private static TextView forgotButton(Context ctx, ThemePalette p, UiStyle.Fonts fonts) {
        TextView b = new TextView(ctx);
        b.setText("Forgot password?");
        b.setTypeface(fonts.regular);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        b.setTextColor(p.muted);
        b.setGravity(Gravity.CENTER);
        b.setPaintFlags(b.getPaintFlags() | Paint.UNDERLINE_TEXT_FLAG);
        b.setClickable(true);
        return b;
    }

    private static View buildChangePasswordPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        AccountForm f = new AccountForm(ctx, host, "Change password", "Change password", false,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        f.hint("Your notes stay encrypted with the same key. Other devices will be signed out and need your new password.");
        TextView forgot = forgotButton(ctx, f.p, f.fonts);
        forgot.setOnClickListener(v -> { if (!f.busy) pushPage(ctx, host, container, stack, dlg, "account.reset"); });
        EditText current = f.password("Current password", "password", forgot, f.dp(16));
        EditText[] next = f.newPasswords("New password");
        f.submitOnDone(next[1]);
        f.action = () -> {
            String mismatch = f.mismatch(next);
            if (mismatch != null) { f.setAlert(mismatch); return; }
            f.run("Please wait…", req("type", "account_change_password", "currentPassword", current.getText().toString(),
                    "newPassword", next[0].getText().toString()), res -> {
                if (!res.optBoolean("ok")) {
                    f.setAlert(res.optString("error"));
                    if ("Incorrect password.".equals(res.optString("error"))) { f.mark(current, true); current.requestFocus(); current.selectAll(); }
                    return;
                }
                accountDone(ctx, host, container, stack, dlg, "Password changed. Other devices will need your new password.");
            });
        };
        return f.build();
    }

    /** showResetPassword: from Settings, a reset code goes out and this device signs out to the code screen. */
    private static View buildResetPasswordPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        AccountForm f = new AccountForm(ctx, host, "Reset your password", "Send reset code", false,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        f.hint("We’ll email a reset code to " + host.accountEmail() + " and sign you out on this device. Enter the code to choose a new password.");
        // This device keeps no key of its own once signed out, so the notes need the recovery code.
        f.hint("To keep access to your notes, you’ll need your recovery code or a device that can still open them.");
        f.action = () -> f.run("Please wait…", req("type", "account_reset_password"), res -> {
            if (!res.optBoolean("ok")) { f.setAlert(res.optString("error")); return; }
            AuthViews.rememberPendingCode(ctx, res.optString("pendingCode"), true);
            dlg.dismiss();
            host.requestSignOut();
        });
        return f.build();
    }

    private static View buildChangeEmailPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        AccountForm f = new AccountForm(ctx, host, "Change email", "Send codes", false,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        f.hint("You’ll get a code at your current and your new email. Other devices will be signed out and need your new email.");
        f.label("New email");
        EditText email = f.field(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS, "email", f.dp(8));
        EditText password = f.password("Password", "password", null, f.dp(8));
        f.submitOnDone(password);
        f.action = () -> f.run("Please wait…", req("type", "email_change_request",
                "email", email.getText().toString().trim(), "password", password.getText().toString()), res -> {
            if (!res.optBoolean("ok")) { f.setAlert(res.optString("error")); return; }
            pendingEmailChange = res.optJSONObject("pending");
            stack.set(stack.size() - 1, "account.emailCodes");
            renderSettingsTop(ctx, host, container, stack, dlg, 1);
        });
        return f.build();
    }

    // The email change waiting for its codes, while its screen is open.
    private static JSONObject pendingEmailChange;

    private static View buildEmailCodesPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        AccountForm f = new AccountForm(ctx, host, "Change email", "Confirm email", false,
                () -> { pendingEmailChange = null; popPage(ctx, host, container, stack, dlg); }, dlg::dismiss);
        JSONObject pending = pendingEmailChange != null ? pendingEmailChange : new JSONObject();
        String current = pending.optString("current"), next = pending.optString("email");
        f.hint("Enter the codes sent to " + current + " and " + next + ". If " + next + " is already used by another account, no code is sent to it.");
        String[] addresses = {current, next};
        EditText[] codes = new EditText[2];
        TextView[] labels = new TextView[2];
        for (int i = 0; i < 2; i++) {
            labels[i] = f.label("Code sent to " + addresses[i]);
            codes[i] = f.field(InputType.TYPE_CLASS_NUMBER, "code", f.dp(8));
            codes[i].setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(8)});
        }
        f.submitOnDone(codes[1]);
        f.action = () -> {
            JSONObject byAddress = req(addresses[0], codes[0].getText().toString(), addresses[1], codes[1].getText().toString());
            f.run("Please wait…", req("type", "email_change_confirm", "pending", pending, "codes", byAddress), res -> {
                JSONObject now = res.optJSONObject("pending");
                org.json.JSONArray confirmed = now != null ? now.optJSONArray("confirmed") : null;
                for (int i = 0; i < 2; i++) {
                    boolean done = false;
                    for (int k = 0; confirmed != null && k < confirmed.length(); k++) done |= addresses[i].equals(confirmed.optString(k));
                    if (done) {
                        codes[i].setEnabled(false);
                        codes[i].setContentDescription("locked");
                        f.mark(codes[i], false);
                        labels[i].setText("Code sent to " + addresses[i] + " · Confirmed");
                    } else if (res.optString("error").startsWith("This code is incorrect")) {
                        f.mark(codes[i], true);
                    }
                }
                if (now != null) {
                    try { pending.put("confirmed", now.optJSONArray("confirmed")); } catch (JSONException ignored) { /* A key. */ }
                }
                if (res.optBoolean("ok")) {
                    pendingEmailChange = null;
                    emailChangeUnfinished = false;
                    accountDone(ctx, host, container, stack, dlg, "Email changed. Sign in with your new email on other devices.");
                    return;
                }
                if (res.optBoolean("unfinished")) {
                    emailChangeUnfinished = true;
                    pendingEmailError = res.optString("error");
                    stack.set(stack.size() - 1, "account.finishEmail");
                    renderSettingsTop(ctx, host, container, stack, dlg, 1);
                    return;
                }
                f.setAlert(res.optString("error"));
            });
        };
        return f.build();
    }

    private static String pendingEmailError;

    private static View buildFinishEmailPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        AccountForm f = new AccountForm(ctx, host, "Finish email change", "Finish email change", false,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        f.hint("Your email changed, but the sign-in details for it weren’t saved. Enter your password to finish, or you won’t be able to sign in on other devices.");
        EditText password = f.password("Password", "password", null, f.dp(8));
        f.submitOnDone(password);
        f.action = () -> f.run("Please wait…", req("type", "email_change_finish", "password", password.getText().toString()), res -> {
            if (!res.optBoolean("ok")) { f.setAlert(res.optString("error")); return; }
            emailChangeUnfinished = false;
            accountDone(ctx, host, container, stack, dlg, "Email changed. Sign in with your new email on other devices.");
        });
        View page = f.build();
        if (pendingEmailError != null) { f.setAlert(pendingEmailError); pendingEmailError = null; }
        return page;
    }

    private static View buildDeleteAccountPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        AccountForm f = new AccountForm(ctx, host, "Delete account?", "Delete account", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        // The detail with its inline "Export a backup first" (.delete-account-export).
        String detail = "Your account and tasks will be permanently deleted. ";
        String export = "Export a backup first";
        android.text.SpannableString s = new android.text.SpannableString(detail + export);
        s.setSpan(new android.text.style.ClickableSpan() {
            @Override public void onClick(View w) { if (!f.busy) host.requestExportBackup("json"); }
            @Override public void updateDrawState(android.text.TextPaint ds) {
                ds.setColor(f.p.accentText);
                ds.setUnderlineText(true);
            }
        }, detail.length(), detail.length() + export.length(), android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        TextView desc = f.text("", 13, f.p.muted, 1.45f);
        desc.setText(s);
        desc.setMovementMethod(android.text.method.LinkMovementMethod.getInstance());
        desc.setHighlightColor(0);
        f.add(desc, ViewGroup.LayoutParams.WRAP_CONTENT, 0);
        addAccountDeleteShared(ctx, host, f);
        TextView label = f.text("Password", 13, f.p.foreground, 1.3f);
        label.setTypeface(f.fonts.medium);
        f.add(label, ViewGroup.LayoutParams.WRAP_CONTENT, f.dp(12));
        EditText password = f.password(null, "password", null, f.dp(16));
        f.submitOnDone(password);
        final java.util.Set<String>[] unseenWarned = new java.util.Set[]{null};
        f.action = () -> {
            String pwd = password.getText().toString();
            if (pwd.isEmpty()) {
                f.setAlert("Enter your password.");
                password.requestFocus();
                return;
            }
            Runnable proceedDelete = () -> f.run("Deleting…", req("type", "account_delete", "password", pwd), res -> {
                if (!res.optBoolean("ok")) {
                    f.setAlert(res.optString("error"));
                    password.selectAll();
                    password.requestFocus();
                    return;
                }
                dlg.dismiss();
                host.requestSignOut();
            });
            // Preflight: check active accepted handovers (takeOverUnderWay) and unseen owned shared lists (ownedUnseen).
            f.run("Checking…", req("type", "account_delete_preflight"), pre -> {
                if (!pre.optBoolean("ok")) {
                    // If offline or preflight failed, let account_delete report the error directly.
                    proceedDelete.run();
                    return;
                }
                JSONArray handovers = pre.optJSONArray("acceptedHandovers");
                if (handovers != null && handovers.length() > 0) {
                    JSONObject h0 = handovers.optJSONObject(0);
                    String lName = h0 != null ? h0.optString("listName", "your list") : "your list";
                    String toEmail = h0 != null ? h0.optString("toEmail", "someone") : "someone";
                    f.setAlert("Wait a moment — " + (toEmail.isEmpty() ? "someone" : toEmail)
                            + " said yes to taking over “" + lName
                            + "”. Keep Noticas open until the handover finishes, then try deleting your account again.");
                    return;
                }
                JSONArray ownedIds = pre.optJSONArray("ownedIds");
                if (ownedIds != null && ownedIds.length() > 0) {
                    String me = host instanceof SharingDialogs.Host ? ((SharingDialogs.Host) host).accountId() : "";
                    java.util.Set<String> boardOwned = new java.util.HashSet<>();
                    java.util.Set<String> boardOther = new java.util.HashSet<>();
                    JSONObject b = host.currentBoard();
                    JSONArray cats = b != null ? b.optJSONArray("categories") : null;
                    for (int i = 0; cats != null && i < cats.length(); i++) {
                        JSONObject c = cats.optJSONObject(i);
                        JSONArray ls = c != null ? c.optJSONArray("lists") : null;
                        for (int j = 0; ls != null && j < ls.length(); j++) {
                            JSONObject l = ls.optJSONObject(j);
                            if (l == null) continue;
                            String sid = l.optString("sharedId", "");
                            if (sid.isEmpty()) continue;
                            JSONObject sh = l.optJSONObject("shared");
                            if (sh != null && me.equals(sh.optString("owner"))) boardOwned.add(sid);
                            else boardOther.add(sid);
                        }
                    }
                    java.util.Set<String> unseen = new java.util.HashSet<>();
                    int handed = 0, offBoard = 0;
                    for (int i = 0; i < ownedIds.length(); i++) {
                        String oid = ownedIds.optString(i, "");
                        if (oid.isEmpty() || boardOwned.contains(oid)) continue;
                        unseen.add(oid);
                        if (boardOther.contains(oid)) handed++;
                        else offBoard++;
                    }
                    if (!unseen.isEmpty() && !unseen.equals(unseenWarned[0])) {
                        unseenWarned[0] = unseen;
                        int total = handed + offBoard;
                        String msg = total == 1
                                ? "Your account also owns 1 shared list not shown above; deleting your account will delete it for everyone it is shared with. Tap Delete account again to continue."
                                : "Your account also owns " + total + " shared lists not shown above; deleting your account will delete them for everyone they are shared with. Tap Delete account again to continue.";
                        f.setAlert(msg);
                        return;
                    }
                }
                proceedDelete.run();
            });
        };
        return f.build();
    }

    /**
     * accountDeleteSharedHTML: what deleting the account does to the lists and categories it shares, and for each
     * list it owns, who can be asked to take it over (or the request that waits). An account sharing nothing sees
     * the page as it always was.
     */
    private static void addAccountDeleteShared(Context ctx, Host host, AccountForm f) {
        String me = host instanceof SharingDialogs.Host ? ((SharingDialogs.Host) host).accountId() : "";
        JSONObject board = host.currentBoard();
        JSONArray cats = board != null ? board.optJSONArray("categories") : null;
        if (me == null || me.isEmpty() || cats == null) return;
        List<JSONObject> owned = new ArrayList<>();
        int joined = 0, joinedCats = 0;
        List<String> ownedCats = new ArrayList<>();
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            if (c == null) continue;
            if (!c.optString("sharedCategoryId").isEmpty()) {
                JSONObject sc = c.optJSONObject("sharedCategory");
                if (sc != null && me.equals(sc.optString("owner"))) ownedCats.add(c.optString("name"));
                else joinedCats++;
                continue;  // its lists are counted with it
            }
            JSONArray lists = c.optJSONArray("lists");
            for (int j = 0; lists != null && j < lists.length(); j++) {
                JSONObject l = lists.optJSONObject(j);
                if (l == null || l.optString("sharedId").isEmpty()) continue;
                JSONObject sh = l.optJSONObject("shared");
                if (sh != null && me.equals(sh.optString("owner"))) owned.add(l);
                else joined++;
            }
        }
        if (owned.isEmpty() && joined == 0 && ownedCats.isEmpty() && joinedCats == 0) return;
        ThemePalette p = f.p;
        LinearLayout block = new LinearLayout(ctx);
        block.setOrientation(LinearLayout.VERTICAL);
        List<String> summary = new ArrayList<>();
        int n = owned.size();
        if (n > 0) summary.add(n == 1
                ? "The list you share with others will be deleted for everyone on it, unless someone takes it over first. Ask below, and come back once they have said yes."
                : "The " + n + " lists you share with others will be deleted for everyone on them, except those someone takes over first. Ask below, and come back once they have said yes.");
        if (joined > 0) summary.add(joined == 1
                ? "You will be taken off the list someone else shares with you. Everyone else on it keeps it."
                : "You will be taken off the " + joined + " lists other people share with you. Everyone else on them keeps them.");
        if (!ownedCats.isEmpty()) {
            if (ownedCats.size() == 1) {
                summary.add("The category “" + ownedCats.get(0) + "” that you share with others will be deleted for everyone in it, with its lists. A category can’t be handed over.");
            } else {
                StringBuilder names = new StringBuilder();
                for (String c : ownedCats) names.append(names.length() > 0 ? ", " : "").append("“").append(c).append("”");
                summary.add("The " + ownedCats.size() + " categories you share with others (" + names + ") will be deleted for everyone in them, with their lists. A category can’t be handed over.");
            }
        }
        if (joinedCats > 0) summary.add(joinedCats == 1
                ? "You will be taken out of the category someone else shares with you. Everyone else in it keeps it."
                : "You will be taken out of the " + joinedCats + " categories other people share with you. Everyone else in them keeps them.");
        // .account-delete-shared sits 12px under the detail; its paragraphs keep 13px between them on a 1.6 line.
        for (int i = 0; i < summary.size(); i++) {
            TextView t = f.text(summary.get(i), 13, p.muted, 1.6f);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.topMargin = f.dp(i == 0 ? 25 : 13);
            lp.bottomMargin = i == summary.size() - 1 ? f.dp(12) : 0;
            block.addView(t, lp);
        }
        for (JSONObject l : owned) {
            // .category-shared: 12 below, a rule under it, the list's name as its legend.
            LinearLayout field = new LinearLayout(ctx);
            field.setOrientation(LinearLayout.VERTICAL);
            // The legend sits in the fieldset's 8px top padding, so the padding only shows below it.
            field.setPadding(0, 0, 0, f.dp(12));
            android.graphics.drawable.LayerDrawable bg = new android.graphics.drawable.LayerDrawable(new android.graphics.drawable.Drawable[]{
                    new ColorDrawable(p.line)});
            bg.setLayerGravity(0, Gravity.BOTTOM | Gravity.FILL_HORIZONTAL);
            bg.setLayerHeight(0, Math.max(1, f.dp(1)));
            field.setBackground(bg);
            TextView legend = f.text(l.optString("name"), 13, p.foreground, 1.3f);
            legend.setTypeface(f.fonts.semiBold);
            field.addView(legend);
            LinearLayout state = new LinearLayout(ctx);
            state.setOrientation(LinearLayout.VERTICAL);
            field.addView(state);
            LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            block.addView(field, flp);
            String sharedId = l.optString("sharedId");
            if (!l.optString("unavailable").isEmpty()) {
                deleteSharedState(ctx, f, state, "This device can’t open it right now, so nobody can be asked to take it over.", null);
                continue;
            }
            loadDeleteSharedState(ctx, host, f, state, sharedId, null);
        }
        f.add(block, ViewGroup.LayoutParams.WRAP_CONTENT, 0);
    }

    private static void loadDeleteSharedState(Context ctx, Host host, AccountForm f, LinearLayout state, String sharedId, String failure) {
        deleteSharedState(ctx, f, state, "Checking who can take it over…", failure);
        try {
            host.runShareAction(new JSONObject().put("type", "list_members").put("sharedId", sharedId), r -> {
                if (!r.optBoolean("ok")) {
                    deleteSharedState(ctx, f, state, "Couldn’t check who can take it over.", failure);
                    return;
                }
                JSONObject req = r.optJSONObject("handoverRequest");
                long expires = 0;
                try {
                    String at = req != null ? req.optString("expiresAt") : "";
                    if (!at.isEmpty()) expires = java.time.OffsetDateTime.parse(at).toInstant().toEpochMilli();
                } catch (Exception ignored) {}
                if (req != null && !req.optBoolean("declined") && (expires == 0 || expires > System.currentTimeMillis())) {
                    String who = personName(req.optString("toName"), req.optString("toEmail"));
                    String until = expires == 0 ? "" : new java.text.SimpleDateFormat("EEEE d MMMM", java.util.Locale.getDefault()).format(new java.util.Date(expires));
                    deleteSharedState(ctx, f, state, req.optBoolean("accepted")
                            ? who + " said yes. It passes to them in a moment."
                            : "Waiting for " + who + " to say yes, until " + until + ". Until they do, it is deleted with your account.", failure);
                    return;
                }
                JSONArray heirs = r.optJSONArray("heirs");
                JSONObject heir = heirs != null && heirs.length() > 0 ? heirs.optJSONObject(0) : null;
                if (heir == null) {
                    deleteSharedState(ctx, f, state, "Nobody else can take it over, so it is deleted with your account for everyone on it.", failure);
                    return;
                }
                String who = personName(heir.optString("name"), heir.optString("email"));
                state.removeAllViews();
                // .secondary-button: a 1px --line border, muted words centred, 8/20 padding, at least 44 tall.
                TextView ask = new TextView(ctx);
                ask.setText("Ask " + who + " to take it over");
                ask.setTypeface(f.fonts.regular);
                ask.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                ask.setTextColor(f.p.muted);
                ask.setGravity(Gravity.CENTER);
                ask.setPadding(f.dp(20), f.dp(8), f.dp(20), f.dp(8));
                ask.setMinHeight(f.dp(44));
                ask.setBackground(UiStyle.sharpBox(0, f.p.line, Math.max(1, f.dp(.625f))));
                ask.setForeground(pressedBackground(f.p));
                ask.setClickable(true);
                ask.setFocusable(true);
                ask.setOnClickListener(v -> {
                    ask.setEnabled(false);
                    try {
                        host.runShareAction(new JSONObject().put("type", "request_handover")
                                .put("sharedId", sharedId).put("toUserId", heir.optString("id")), res -> {
                            String failed = res.optBoolean("ok") ? null
                                    : res.optString("error", "Couldn’t reach Noticas. Check your connection and try again.");
                            // Whom it waits for now, or who can be asked when that changed.
                            loadDeleteSharedState(ctx, host, f, state, sharedId, failed);
                        });
                    } catch (JSONException ignored) {}
                });
                LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                alp.topMargin = f.dp(8);
                state.addView(ask, alp);
                addDeleteSharedFailure(ctx, f, state, failure);
            });
        } catch (JSONException ignored) {}
    }

    private static void deleteSharedState(Context ctx, AccountForm f, LinearLayout state, String said, String failure) {
        state.removeAllViews();
        TextView t = f.text(said, 13, f.p.muted, 1.6f);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = f.dp(4);
        state.addView(t, lp);
        addDeleteSharedFailure(ctx, f, state, failure);
    }

    private static void addDeleteSharedFailure(Context ctx, AccountForm f, LinearLayout state, String failure) {
        if (failure == null || failure.isEmpty()) return;
        TextView t = f.text(failure, 13, f.p.danger, 1.45f);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = f.dp(4);
        state.addView(t, lp);
    }

    private static String personName(String name, String email) {
        if (name != null && !name.trim().isEmpty()) return email == null || email.isEmpty() ? name.trim() : name.trim() + " (" + email + ")";
        return email == null ? "" : email;
    }

    /** showRecoveryCodeSettings: the code is made and shown here, and saved once the person says they kept it. */
    private static View buildRecoveryCodePage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        AccountForm f = new AccountForm(ctx, host, "Recovery code", "Save recovery code", false,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        ThemePalette p = f.p;
        int dp12 = f.dp(12);
        // .recovery-saved: a success card in place of the intro once a code is set up.
        LinearLayout saved = new LinearLayout(ctx);
        saved.setPadding(f.dp(16), f.dp(14), f.dp(16), f.dp(14));
        saved.setBackground(UiStyle.sharpBox(p.successFill, (p.success & 0x00FFFFFF) | 0x59000000, f.dp(1)));
        NoticasIcons.IconView mark = new NoticasIcons.IconView(ctx, "check", 20f, p.background);
        mark.setBackgroundColor(p.success);
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(f.dp(36), f.dp(36));
        mlp.rightMargin = f.dp(14);
        saved.addView(mark, mlp);
        LinearLayout copy = new LinearLayout(ctx);
        copy.setOrientation(LinearLayout.VERTICAL);
        TextView savedTitle = f.text("", 15, p.success, 1.35f);
        savedTitle.setTypeface(f.fonts.semiBold);
        TextView savedText = f.text("", 13, p.foreground, 1.45f);
        copy.addView(savedTitle);
        LinearLayout.LayoutParams stl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        stl.topMargin = f.dp(4);
        copy.addView(savedText, stl);
        saved.addView(copy, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        f.add(saved, ViewGroup.LayoutParams.WRAP_CONTENT, dp12);
        saved.setVisibility(View.GONE);
        TextView intro = f.text("A recovery code can unlock your notes if you forget your password and lose access to your devices.", 13, p.muted, 1.45f);
        f.add(intro, ViewGroup.LayoutParams.WRAP_CONTENT, dp12);
        TextView error = f.text("", 13, p.danger, 1.5f);
        f.add(error, ViewGroup.LayoutParams.WRAP_CONTENT, dp12);
        error.setVisibility(View.GONE);
        // .secondary-button
        TextView generate = new TextView(ctx);
        generate.setText("Create recovery code");
        generate.setTypeface(f.fonts.regular);
        generate.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        generate.setTextColor(p.muted);
        generate.setGravity(Gravity.CENTER);
        generate.setBackground(UiStyle.sharpBox(0, p.line, f.dp(1)));
        generate.setForeground(pressedBackground(p));
        generate.setEnabled(false);
        generate.setAlpha(.4f);
        f.add(generate, f.dp(40), dp12);
        // The new code, with Copy code beside it, and "I saved my recovery code".
        LinearLayout fields = new LinearLayout(ctx);
        fields.setOrientation(LinearLayout.VERTICAL);
        TextView save = f.text("Save this code in your password manager before continuing.", 13, p.muted, 1.6f);
        fields.addView(save);
        TextView codeLabel = f.text("New recovery code", 13, p.foreground, 1.3f);
        codeLabel.setTypeface(f.fonts.medium);
        LinearLayout.LayoutParams cll = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cll.topMargin = f.dp(13);
        cll.bottomMargin = f.dp(4);
        fields.addView(codeLabel, cll);
        LinearLayout codeRow = new LinearLayout(ctx);
        codeRow.setGravity(Gravity.CENTER_VERTICAL);
        EditText code = new EditText(ctx);
        code.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        code.setSingleLine(true);
        code.setKeyListener(null);
        code.setTextIsSelectable(true);
        code.setTypeface(f.fonts.regular);
        code.setTextColor(p.foreground);
        code.setPadding(f.dp(12), 0, f.dp(12), 0);
        code.setBackground(UiStyle.sharpBox(0, p.fieldLine, f.dp(1)));
        codeRow.addView(code, new LinearLayout.LayoutParams(0, f.dp(50), 1f));
        TextView copyCode = new TextView(ctx);
        copyCode.setText("Copy code");
        copyCode.setTypeface(f.fonts.regular);
        copyCode.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        copyCode.setTextColor(p.foreground);
        copyCode.setPaintFlags(copyCode.getPaintFlags() | Paint.UNDERLINE_TEXT_FLAG);
        copyCode.setGravity(Gravity.CENTER);
        copyCode.setPadding(f.dp(4), 0, f.dp(4), 0);
        LinearLayout.LayoutParams ccl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, f.dp(44));
        ccl.leftMargin = f.dp(8);
        codeRow.addView(copyCode, ccl);
        fields.addView(codeRow);
        // .preference: a rule above, the text and its box.
        LinearLayout pref = new LinearLayout(ctx);
        pref.setPadding(0, f.dp(12), 0, 0);
        pref.setBackground(topRule(p.line));
        TextView prefText = f.text("I saved my recovery code", 13, p.foreground, 1.3f);
        pref.addView(prefText, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        SquareCheck savedBox = new SquareCheck(ctx, p.foreground, p.fieldLine, p.background);
        savedBox.setContentDescription("I saved my recovery code");
        LinearLayout.LayoutParams sbl = new LinearLayout.LayoutParams(f.dp(20), f.dp(20));
        sbl.leftMargin = f.dp(20);
        sbl.topMargin = f.dp(3);
        sbl.bottomMargin = f.dp(3);
        sbl.rightMargin = f.dp(3);
        pref.addView(savedBox, sbl);
        pref.setOnClickListener(v -> savedBox.setChecked(!savedBox.isChecked()));
        fields.addView(pref, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        // The fields sit 12px under the button, and their first line 13px more.
        f.add(fields, ViewGroup.LayoutParams.WRAP_CONTENT, f.dp(25));
        fields.setVisibility(View.GONE);
        // The bar's button shows only while a new code waits to be saved.
        View bar = (View) f.submit.getParent();
        bar.setVisibility(View.GONE);
        final String[] envelope = {null};
        Consumer<String[]> showSaved = t -> {
            savedTitle.setText(t[0]);
            savedText.setText(t[1]);
            saved.setVisibility(View.VISIBLE);
            intro.setVisibility(View.GONE);
        };
        Consumer<String> showError = msg -> {
            error.setText(msg == null ? "" : msg);
            error.setVisibility(msg == null || msg.isEmpty() ? View.GONE : View.VISIBLE);
        };
        host.runShareAction(req("type", "account_recovery_status"), res -> {
            if (!res.optBoolean("ok")) {
                showError.accept("Couldn’t check your recovery code settings. Check your connection and try again.");
                return;
            }
            generate.setEnabled(true);
            generate.setAlpha(1f);
            recoveryCodeSetUp = res.optBoolean("hasRecoveryCode");
            if (recoveryCodeSetUp) {
                showSaved.accept(new String[]{"Recovery code is set up",
                        "You can use your saved code to unlock your notes. Creating a new code replaces it."});
                generate.setText("Replace recovery code");
            }
        });
        generate.setOnClickListener(v -> {
            generate.setEnabled(false);
            showError.accept(null);
            host.runShareAction(req("type", "recovery_prepare"), res -> {
                if (!res.optBoolean("ok")) {
                    showError.accept(res.optString("error"));
                    generate.setEnabled(true);
                    return;
                }
                envelope[0] = res.optString("envelope");
                code.setText(res.optString("code"));
                saved.setVisibility(View.GONE);
                intro.setVisibility(View.VISIBLE);
                generate.setVisibility(View.GONE);
                fields.setVisibility(View.VISIBLE);
                bar.setVisibility(View.VISIBLE);
                code.requestFocus();
                code.selectAll();
            });
        });
        copyCode.setOnClickListener(v -> {
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) {
                ClipData clip = ClipData.newPlainText("Noticas recovery code", code.getText().toString());
                if (android.os.Build.VERSION.SDK_INT >= 33) {
                    android.os.PersistableBundle extras = new android.os.PersistableBundle();
                    extras.putBoolean(android.content.ClipDescription.EXTRA_IS_SENSITIVE, true);
                    clip.getDescription().setExtras(extras);
                }
                cm.setPrimaryClip(clip);
                copyCode.setText("Code copied");
            }
        });
        savedBox.setOnChange(on -> {
            if (!on) return;
            prefText.setTextColor(p.foreground);
            savedBox.setColors(p.foreground, p.fieldLine);
        });
        f.submit.setOnClickListener(v -> {
            if (!savedBox.isChecked()) {
                // .needs-attention
                prefText.setTextColor(p.danger);
                savedBox.setColors(p.danger, p.danger);
                return;
            }
            if (envelope[0] == null || f.submit.getAlpha() < 1f) return;
            f.submit.setAlpha(.4f);
            showError.accept(null);
            host.runShareAction(req("type", "recovery_save", "envelope", envelope[0]), res -> {
                f.submit.setAlpha(1f);
                if (!res.optBoolean("ok")) { showError.accept(res.optString("error")); return; }
                envelope[0] = null;
                code.setText("");
                savedBox.setChecked(false);
                copyCode.setText("Copy code");
                fields.setVisibility(View.GONE);
                bar.setVisibility(View.GONE);
                generate.setVisibility(View.VISIBLE);
                generate.setAlpha(1f);
                generate.setEnabled(true);
                generate.setText("Replace recovery code");
                recoveryCodeSetUp = true;
                showSaved.accept(new String[]{"Recovery code saved",
                        "Keep it in your password manager. You’ll need it to unlock your notes if you forget your password."});
                saved.setAlpha(0f);
                saved.setTranslationY(f.dp(8));
                saved.animate().alpha(1f).translationY(0).setDuration(320).setInterpolator(EASE).start();
                Sounds.play("confirm");
            });
        });
        return f.build();
    }

    // ---- Appearance Sub-Page (Mode + 25 Mini-Board Preview Cards + Tablet List Width) ----

    // A choice in Settings (.theme-option): 1px --line frame, the picked one framed in --accent on --accent-tint-strong.
    private static void styleOption(Context ctx, ThemePalette p, View v, boolean selected) {
        v.setBackground(UiStyle.sharpBox(selected ? p.accentTintStrong : 0, selected ? p.accent : p.line, UiStyle.dp(ctx, 1)));
    }

    // A section's title on a settings page (.settings-page h3 on touch screens): 17px, weight 700, the page's text
    // colour, so it reads as heading the rows under it.
    private static TextView pageHeading(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text) {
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

        // The mode first: three equal options, each with its icon and name.
        body.addView(pageHeading(ctx, p, fonts, "Mode"));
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
            styleOption(ctx, p, cell, selected);
            int ink = selected ? p.foreground : p.muted;
            NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, modeIcons[i], 20f, ink);
            LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
            ilp.rightMargin = UiStyle.dp(ctx, 8);
            cell.addView(ic, ilp);
            TextView lbl = new TextView(ctx);
            lbl.setText(modeLabels[i]);
            lbl.setTypeface(fonts.regular);
            lbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            lbl.setTextColor(ink);
            cell.addView(lbl);
            cell.setOnClickListener(v -> {
                if (host.hapticsEnabled()) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                if (mId.equals(host.themeMode())) return;
                revealTheme(ctx, host, container, stack, dlg, v,
                        () -> host.setTheme(mId, host.lightTheme(), host.darkTheme()));
            });
            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 52), 1f);
            if (i > 0) clp.leftMargin = UiStyle.dp(ctx, 12);
            modeRow.addView(cell, clp);
        }
        body.addView(modeRow);

        // Then the theme set(s) the mode uses: Light → light themes, Dark → dark themes, Auto → both.
        String mode = host.themeMode();
        if (!"dark".equals(mode)) {
            settingsBreak(ctx, p, body);
            body.addView(themeSetHeading(ctx, p, fonts, "sun", "Light themes"));
            body.addView(buildThemePreviewGrid(ctx, host, ThemePalette.LIGHT_IDS, host.lightTheme(), (chosenId, v) ->
                    revealTheme(ctx, host, container, stack, dlg, v,
                            () -> host.setTheme(host.themeMode(), chosenId, host.darkTheme()))));
        }
        if (!"light".equals(mode)) {
            settingsBreak(ctx, p, body);
            body.addView(themeSetHeading(ctx, p, fonts, "moon", "Dark themes"));
            body.addView(buildThemePreviewGrid(ctx, host, ThemePalette.DARK_IDS, host.darkTheme(), (chosenId, v) ->
                    revealTheme(ctx, host, container, stack, dlg, v,
                            () -> host.setTheme(host.themeMode(), host.lightTheme(), chosenId))));
        }

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    private static LinearLayout themeSetHeading(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String icon, String text) {
        LinearLayout h = new LinearLayout(ctx);
        h.setOrientation(LinearLayout.HORIZONTAL);
        h.setGravity(Gravity.CENTER_VERTICAL);
        h.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 10));
        NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, icon, 16f, p.foreground);
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16));
        ilp.rightMargin = UiStyle.dp(ctx, 8);
        h.addView(ic, ilp);
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTypeface(fonts.bold);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        tv.setTextColor(p.foreground);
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

    // A new theme is revealed by a square growing from the option picked over 1200ms on --ease-move, with a brush of air
    // that rises into a lighter theme and falls into a darker one (select in theme.js). A choice that doesn't change the
    // colours on screen only moves the selection.
    // The reveal running, which a new pick takes over from, and what stops its sound.
    private static android.animation.ValueAnimator runningReveal;
    private static Runnable stopRevealSound = () -> {};

    private static void revealTheme(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg,
                                    View origin, Runnable apply) {
        ThemePalette before = host.palette();
        Window w = dlg.getWindow();
        View decor = w != null ? w.getDecorView() : null;
        android.graphics.Bitmap shot = null;
        if (decor != null && decor.getWidth() > 0 && decor.getHeight() > 0) {
            try {
                shot = android.graphics.Bitmap.createBitmap(decor.getWidth(), decor.getHeight(), android.graphics.Bitmap.Config.ARGB_8888);
                decor.draw(new Canvas(shot));
            } catch (RuntimeException | OutOfMemoryError e) {
                shot = null;
            }
        }
        // A pick while a reveal runs starts from the screen as it was then, part revealed (the picture just taken holds
        // the running reveal), so the earlier reveal and its sound end here rather than drawing over the new one.
        stopRevealSound.run();
        stopRevealSound = () -> {};
        if (runningReveal != null) {
            android.animation.ValueAnimator running = runningReveal;
            runningReveal = null;
            running.end();
        }
        int[] at = new int[2];
        origin.getLocationInWindow(at);
        float cx = at[0] + origin.getWidth() / 2f;
        float cy = at[1] + origin.getHeight() / 2f;
        apply.run();
        renderSettingsTop(ctx, host, container, stack, dlg, 0);
        ThemePalette after = host.palette();
        if (after.id.equals(before.id)) {
            if (shot != null) shot.recycle();
            return;
        }
        boolean reduced = android.provider.Settings.Global.getFloat(ctx.getContentResolver(),
                android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f;
        if (shot == null || reduced || !(decor instanceof ViewGroup)) {
            Sounds.play("choose");
            return;
        }
        double lb = cieLightness(before.background), la = cieLightness(after.background);
        stopRevealSound = Sounds.playStoppable("themeReveal", 0, Math.abs(la - lb) < 30.0 ? "level" : la > lb ? "lighter" : "darker");
        final android.graphics.Bitmap old = shot;
        float radius = Math.max(Math.max(cx, decor.getWidth() - cx), Math.max(cy, decor.getHeight() - cy));
        View overlay = new View(ctx) {
            float progress;
            {
                setWillNotDraw(false);
            }
            @Override
            protected void onDraw(Canvas c) {
                float r = radius * progress;
                c.save();
                c.clipOutRect(cx - r, cy - r, cx + r, cy + r);
                c.drawBitmap(old, 0, 0, null);
                c.restore();
            }
            @Override
            public void setAlpha(float a) { progress = a; invalidate(); }
        };
        ((ViewGroup) decor).addView(overlay, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        android.animation.ValueAnimator anim = android.animation.ValueAnimator.ofFloat(0f, 1f);
        anim.setDuration(Sounds.THEME_REVEAL_MS);
        anim.setInterpolator(new android.view.animation.PathInterpolator(0.4f, 0f, 0.2f, 1f));
        anim.addUpdateListener(a -> overlay.setAlpha((float) a.getAnimatedValue()));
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

    // Each mode's themes three to a row (.theme-cards, 6px apart): a small board in the theme's colours and its name.
    private static View buildThemePreviewGrid(
            Context ctx, Host host, String[] ids, String activeId, java.util.function.BiConsumer<String, View> onPick) {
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
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f);
                if (c > 0) clp.leftMargin = UiStyle.dp(ctx, 6);
                if (idx >= ids.length) {
                    row.addView(new View(ctx), clp);
                    continue;
                }
                ThemePalette tp = ThemePalette.byId(ids[idx]);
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
                name.setLineSpacing(0f, 1.1f);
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
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(tp.background);
            canvas.drawRect(0, 0, w, h, paint);
            // The list: 6px in, a 1px --panel-line frame on --surface, 6px padding, rows 7px tall 6px apart.
            float l = 6 * d, t = 6 * d, r = w - 6 * d, b = h - 6 * d;
            paint.setColor(tp.surface);
            canvas.drawRect(l, t, r, b, paint);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(d);
            paint.setColor(tp.selection);
            canvas.drawRect(l + d / 2, t + d / 2, r - d / 2, b - d / 2, paint);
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
                    canvas.drawRect(x + d / 2, y + d / 2, x + 7 * d - d / 2, y + 7 * d - d / 2, paint);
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

    private static View buildTrashPage(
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
        Runnable redraw = () -> afterBoardChange(host, () -> renderSettingsTop(ctx, host, container, stack, dlg, 0));
        if (trash.length() == 0) {
            TextView empty = new TextView(ctx);
            empty.setText("Nothing deleted recently.");
            empty.setTypeface(fonts.regular);
            empty.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            empty.setTextColor(p.muted);
            // .trash-empty: a hairline above, 21px under the note, and 8px from the line to the words.
            View line = new View(ctx);
            line.setBackgroundColor(p.line);
            LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, Math.round(ctx.getResources().getDisplayMetrics().density * 0.625f)));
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
                                redraw.run();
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
                    line.setBackgroundColor(p.line);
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
                    restore.setAlpha(0.45f);
                }
                restore.setOnClickListener(v -> {
                    try {
                        Sounds.play("undo");
                        redraw.run();
                        host.dispatch(new JSONObject().put("type", "undo").put("id", id));
                    } catch (JSONException ignored) {}
                });
                row.addView(restore);

                if (canPurge(entry, owned)) {
                    NoticasIcons.IconView del = new NoticasIcons.IconView(ctx, "trash", 20f, p.muted);
                    del.setContentDescription("Delete “" + name + "” forever");
                    del.setBackground(pressedBackground(p));
                    del.setOnClickListener(v -> UiStyle.showDiscardDialog(
                            ctx, p, fonts,
                            "Delete “" + name + "” forever?",
                            "It can’t be restored afterwards, on any of your devices.",
                            "Cancel", "Delete forever", () -> {
                                try {
                                    redraw.run();
                                    host.dispatch(new JSONObject().put("type", "trash.purge").put("id", id)
                                            .put("owned", new JSONArray(owned)));
                                    Sounds.play("delete");
                                } catch (JSONException ignored) {}
                            }));
                    LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44));
                    dlp.leftMargin = UiStyle.dp(ctx, 8);
                    row.addView(del, dlp);
                }
                body.addView(row);
            }
        }

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    // A compact .secondary-button (32dp, 4/12 padding, 13sp), as the trash header and rows use.
    private static void smallSecondary(Button b, Context ctx, ThemePalette p, UiStyle.Fonts fonts, int textColor) {
        UiStyle.styleSecondaryButton(b, ctx, p, fonts);
        b.setTextColor(textColor);
        b.setMinimumHeight(UiStyle.dp(ctx, 32));
        b.setMinHeight(UiStyle.dp(ctx, 32));
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 4));
    }

    /** The shared lists this account owns (app.js ownedSharedLists): only their deletions can be deleted for good here. */
    private static java.util.Set<String> ownedSharedLists(Host host) {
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
        JSONObject entity = entry.optJSONObject("entity");
        String kind = entry.optString("kind", "task");
        JSONArray cats = board.optJSONArray("categories");
        JSONArray trash = board.optJSONArray("trash");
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

    private static View buildDataPage(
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
        body.addView(settingsRow(ctx, p, fonts, "upload", "Import from Google Tasks", null, true, () -> {
            Dialog gDlg = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar);
            LinearLayout gPanel = new LinearLayout(ctx);
            gPanel.setOrientation(LinearLayout.VERTICAL);
            gPanel.setBackground(UiStyle.sharpBox(p.background, p.accent, UiStyle.dp(ctx, 2)));
            gPanel.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16));

            TextView gTitle = new TextView(ctx);
            gTitle.setText("Import from Google Tasks");
            gTitle.setTypeface(fonts.bold);
            gTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
            gTitle.setTextColor(p.foreground);
            gPanel.addView(gTitle);

            String step1Prefix = "1. Export your tasks from ";
            String takeoutLabel = "Google Takeout";
            String step1Suffix = " as a .zip file.\n\n2. Choose the .zip file (or the Tasks.json inside it). Its lists are added beside yours.";
            SpannableString stepsSpan = new SpannableString(step1Prefix + takeoutLabel + step1Suffix);
            stepsSpan.setSpan(new android.text.style.ClickableSpan() {
                @Override public void onClick(View w) {
                    try {
                        ctx.startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW,
                                android.net.Uri.parse("https://takeout.google.com/settings/takeout/custom/tasks")));
                    } catch (RuntimeException ignored) {}
                }
                @Override public void updateDrawState(android.text.TextPaint ds) {
                    ds.setColor(p.accentText);
                    ds.setUnderlineText(true);
                }
            }, step1Prefix.length(), step1Prefix.length() + takeoutLabel.length(), Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
            TextView gMsg = new TextView(ctx);
            gMsg.setText(stepsSpan);
            gMsg.setMovementMethod(android.text.method.LinkMovementMethod.getInstance());
            gMsg.setHighlightColor(0);
            gMsg.setTypeface(fonts.regular);
            gMsg.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            gMsg.setLineSpacing(0, 1.35f);
            gMsg.setTextColor(p.muted);
            gMsg.setPadding(0, UiStyle.dp(ctx, 10), 0, UiStyle.dp(ctx, 16));
            gPanel.addView(gMsg);

            LinearLayout gFooter = new LinearLayout(ctx);
            gFooter.setOrientation(LinearLayout.HORIZONTAL);
            gFooter.setGravity(Gravity.END);
            Button gCancel = new Button(ctx);
            gCancel.setText("Cancel");
            UiStyle.styleSecondaryButton(gCancel, ctx, p, fonts);
            gCancel.setOnClickListener(v -> gDlg.dismiss());
            gFooter.addView(gCancel);
            Button gPick = new Button(ctx);
            gPick.setText("Choose file");
            UiStyle.stylePrimaryButton(gPick, ctx, p, fonts);
            gPick.setOnClickListener(v -> {
                gDlg.dismiss();
                dlg.dismiss();
                host.requestImportGoogleTasks();
            });
            LinearLayout.LayoutParams gplp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            gplp.leftMargin = UiStyle.dp(ctx, 10);
            gFooter.addView(gPick, gplp);
            gPanel.addView(gFooter);

            gDlg.setContentView(gPanel);
            UiStyle.showCompactDialog(gDlg, ctx, p, 360);
        }));
        body.addView(settingsRow(ctx, p, fonts, "upload", "Import from Google Keep", null, true, () -> {
            Dialog kDlg = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar);
            LinearLayout kPanel = new LinearLayout(ctx);
            kPanel.setOrientation(LinearLayout.VERTICAL);
            kPanel.setBackground(UiStyle.sharpBox(p.background, p.accent, UiStyle.dp(ctx, 2)));
            kPanel.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16));

            TextView kTitle = new TextView(ctx);
            kTitle.setText("Import from Google Keep");
            kTitle.setTypeface(fonts.bold);
            kTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
            kTitle.setTextColor(p.foreground);
            kPanel.addView(kTitle);

            String step1Prefix = "1. Export your notes from ";
            String takeoutLabel = "Google Takeout";
            String step1Suffix = " as a .zip file.\n\n2. Choose the .zip file (or a Keep .json file). Its notes, checklists and images are added in a new category beside yours.";
            SpannableString stepsSpan = new SpannableString(step1Prefix + takeoutLabel + step1Suffix);
            stepsSpan.setSpan(new android.text.style.ClickableSpan() {
                @Override public void onClick(View w) {
                    try {
                        ctx.startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW,
                                android.net.Uri.parse("https://takeout.google.com/settings/takeout/custom/keep")));
                    } catch (RuntimeException ignored) {}
                }
                @Override public void updateDrawState(android.text.TextPaint ds) {
                    ds.setColor(p.accentText);
                    ds.setUnderlineText(true);
                }
            }, step1Prefix.length(), step1Prefix.length() + takeoutLabel.length(), Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
            TextView kMsg = new TextView(ctx);
            kMsg.setText(stepsSpan);
            kMsg.setMovementMethod(android.text.method.LinkMovementMethod.getInstance());
            kMsg.setHighlightColor(0);
            kMsg.setTypeface(fonts.regular);
            kMsg.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            kMsg.setLineSpacing(0, 1.35f);
            kMsg.setTextColor(p.muted);
            kMsg.setPadding(0, UiStyle.dp(ctx, 10), 0, UiStyle.dp(ctx, 16));
            kPanel.addView(kMsg);

            LinearLayout kFooter = new LinearLayout(ctx);
            kFooter.setOrientation(LinearLayout.HORIZONTAL);
            kFooter.setGravity(Gravity.END);
            Button kCancel = new Button(ctx);
            kCancel.setText("Cancel");
            UiStyle.styleSecondaryButton(kCancel, ctx, p, fonts);
            kCancel.setOnClickListener(v -> kDlg.dismiss());
            kFooter.addView(kCancel);
            Button kPick = new Button(ctx);
            kPick.setText("Choose file");
            UiStyle.stylePrimaryButton(kPick, ctx, p, fonts);
            kPick.setOnClickListener(v -> {
                kDlg.dismiss();
                dlg.dismiss();
                host.requestImportGoogleKeep();
            });
            LinearLayout.LayoutParams kplp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            kplp.leftMargin = UiStyle.dp(ctx, 10);
            kFooter.addView(kPick, kplp);
            kPanel.addView(kFooter);

            kDlg.setContentView(kPanel);
            UiStyle.showCompactDialog(kDlg, ctx, p, 360);
        }));
        body.addView(dataText(ctx, p, fonts,
                "Markdown is for Obsidian, Notion, Bear and other apps. Noticas can’t restore from it.", 12, 6));

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    // ---- Storage (settings.js storagePageHTML): what takes the space, and the deletions that free it ----

    private static View buildStoragePage(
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
        used.setMinimumHeight(UiStyle.dp(ctx, 52));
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
        if (completedCount > 0) {
            Button del = new Button(ctx);
            del.setText("Delete completed tasks");
            storageButton(del, ctx, p, fonts);
            del.setOnClickListener(v -> UiStyle.showDiscardDialog(ctx, p, fonts, "Delete completed tasks?",
                    "This permanently deletes " + completedCount + " completed " + (completedCount == 1 ? "task" : "tasks") + ".",
                    "Cancel", "Delete", () -> {
                        afterBoardChange(host, () -> renderSettingsTop(ctx, host, container, stack, dlg, 0));
                        clearAllCompleted(host);
                    }));
            storage.addView(del, storageButtonParams(ctx));
        }
        if (purgeable > 0) {
            final int purgeCount = purgeable;
            final boolean hasImgs = trashHasImages;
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
                            afterBoardChange(host, () -> renderSettingsTop(ctx, host, container, stack, dlg, 0));
                            host.dispatch(new JSONObject().put("type", "trash.purge").put("owned", new JSONArray(owned)));
                        } catch (JSONException ignored) {}
                    }));
            storage.addView(empty, storageButtonParams(ctx));
        }
        storage.addView(dataText(ctx, p, fonts,
                "When Noticas is full, it makes room by permanently deleting the oldest items in Recently deleted first.",
                13, 12));
        body.addView(storage);

        // .image-usage: the account's image storage, shown while images go to the account (settings.js
        // storageSectionsHTML). It opens with the figure this device last learned and shows the server's once it
        // arrives (app.js showImageUsage).
        if (BuildConfig.AUTHENTICATED && host.isSignedIn()) {
            LinearLayout images = new LinearLayout(ctx);
            images.setOrientation(LinearLayout.VERTICAL);
            images.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 24));
            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setMinimumHeight(UiStyle.dp(ctx, 52));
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
            images.addView(dataText(ctx, p, fonts, "Removed images free space once they leave Recently deleted.", 13, 12));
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

    // The web's recoveryName.
    private static String recoveryTitle(JSONObject copy) {
        String side = copy.optString("side", "list");
        if ("cloud".equals(side)) return "Cloud copy";
        if (!"list".equals(side)) return "Device copy";
        String name = copy.optString("name", "");
        return "Shared list “" + (name.isEmpty() ? "List" : name) + "”";
    }

    // new Date(savedAt).toLocaleString() in the web's en-US.
    private static String recoverySavedAt(JSONObject copy) {
        return new java.text.SimpleDateFormat("M/d/yyyy, h:mm:ss a", java.util.Locale.US)
                .format(new java.util.Date(copy.optLong("savedAt")));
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
        b.setBackground(pressedBackground(p));
        b.setClickable(true);
        return b;
    }

    /** The web's Recovery copies page (sync-dialog.js showRecoveryCopies), with copies of shared lists only. */
    private static View buildRecoveryCopiesPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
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
                    "A copy of a shared list can go back on your board as a list of your own. It is not shared with anyone.", 13, 0));
            if (workspaces) body.addView(dataText(ctx, p, fonts, lists
                    ? "For a device or cloud copy, restore it directly to replace your current workspace, or download it as a backup file."
                    : "A device or cloud copy can be restored directly, replacing your current workspace, or downloaded as a backup file.", 13, lists ? 8 : 0));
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
                TextView when = dataText(ctx, p, fonts, recoverySavedAt(copy), 12, 4);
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
    private static View buildRestoreRecoveryPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Restore recovery copy?", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        LinearLayout body = settingsBody(ctx);
        JSONObject copy = recoveryToRemove != null ? recoveryToRemove : new JSONObject();
        body.addView(dataText(ctx, p, fonts, recoveryTitle(copy) + " · " + recoverySavedAt(copy), 13, 0));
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
        restore.setText("Restore backup");
        UiStyle.styleDangerButton(restore, ctx, p, fonts);
        restore.setOnClickListener(v -> host.recoveryAction(req("type", "recovery.restore", "id", copy.optString("id")), res -> {
            if (!res.optBoolean("ok")) {
                error.setText(res.optString("error", "This backup couldn’t be read."));
                error.setVisibility(View.VISIBLE);
                return;
            }
            dlg.dismiss();
        }));
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        blp.gravity = Gravity.END;
        blp.topMargin = UiStyle.dp(ctx, 16);
        body.addView(restore, blp);
        shell.addView(body);
        return shell;
    }

    /** The web's Remove recovery copy? (confirmRecoveryRemoval). */
    private static View buildRemoveRecoveryPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Remove recovery copy?", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        LinearLayout body = settingsBody(ctx);
        JSONObject copy = recoveryToRemove != null ? recoveryToRemove : new JSONObject();
        body.addView(dataText(ctx, p, fonts, recoveryTitle(copy) + " · " + recoverySavedAt(copy), 13, 0));
        body.addView(dataText(ctx, p, fonts, "This removes the recovery copy from this device.", 13, 8));
        TextView error = dataText(ctx, p, fonts, "", 13, 8);
        error.setTextColor(p.danger);
        error.setVisibility(View.GONE);
        body.addView(error);
        Button remove = new Button(ctx);
        remove.setText("Remove");
        UiStyle.styleDangerButton(remove, ctx, p, fonts);
        remove.setOnClickListener(v -> host.recoveryAction(req("type", "recovery.remove", "id", copy.optString("id")), res -> {
            if (!res.optBoolean("ok")) {
                error.setText("Couldn’t remove the recovery copy. Try again.");
                error.setVisibility(View.VISIBLE);
                return;
            }
            popPage(ctx, host, container, stack, dlg);
        }));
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
        b.setBackground(UiStyle.sharpBox(0x00000000, p.danger, UiStyle.dp(ctx, 1)));
        b.setMinWidth(0);
        b.setMinimumWidth(0);
    }

    private static LinearLayout.LayoutParams storageButtonParams(Context ctx) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = UiStyle.dp(ctx, 8);
        return lp;
    }

    private static String spaceUsage(double share) {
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

    private static int countCompleted(JSONObject board) {
        int n = 0;
        JSONArray cats = board != null ? board.optJSONArray("categories") : null;
        for (int i = 0; cats != null && i < cats.length(); i++) {
            JSONArray lists = cats.optJSONObject(i).optJSONArray("lists");
            for (int j = 0; lists != null && j < lists.length(); j++) {
                JSONObject l = lists.optJSONObject(j);
                if (l.optJSONObject("shared") != null || !l.optString("sharedId").isEmpty()) continue;
                JSONArray ts = l.optJSONArray("tasks");
                for (int k = 0; ts != null && k < ts.length(); k++) if (ts.optJSONObject(k).optBoolean("done")) n++;
            }
        }
        return n;
    }

    private static void clearAllCompleted(Host host) {
        try {
            host.dispatch(new JSONObject().put("type", "workspace.delete-completed"));
        } catch (JSONException ignored) {}
    }

    private static final class StorageBreakdown {
        int active, completed, trash, total;
    }

    // Shared lists and what was deleted in them are saved apart, so they count toward none of it (model.js workspaceSpace).
    private static StorageBreakdown measureBoardStorage(JSONObject board) {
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
        }

        /** --accent 45% over the page. */
        static int completedColor(ThemePalette p) {
            return androidx.core.graphics.ColorUtils.blendARGB(p.background, p.accent, .45f);
        }
    }

    // ---- About Sub-Page ----

    // About Noticas (about.js): the version, who makes it, the price, the license and the source, each a muted term
    // above its value, then the price note.
    private static View buildAboutPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "About Noticas", stack.size() > 1,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = settingsBody(ctx);
        scroll.addView(body);
        String[][] details = {
                {"Version", BuildConfig.VERSION_NAME, null},
                {"Made by", "Grupico", "https://grupico.com"},
                {"Price", "Free", null},
                {"License", "GNU AGPL-3.0", "https://www.gnu.org/licenses/agpl-3.0.html"},
                {"Source code", "github.com/eliaspoveda/noticas", "https://github.com/eliaspoveda/noticas"},
        };
        for (int i = 0; i < details.length; i++) {
            TextView term = new TextView(ctx);
            term.setText(details[i][0]);
            term.setTypeface(fonts.regular);
            term.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            term.setTextColor(p.muted);
            LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            tlp.topMargin = UiStyle.dp(ctx, i == 0 ? 0 : 12);
            body.addView(term, tlp);
            TextView value = new TextView(ctx);
            String url = details[i][2];
            if (url != null) {
                android.text.SpannableString u = new android.text.SpannableString(details[i][1]);
                u.setSpan(new android.text.style.UnderlineSpan(), 0, u.length(), 0);
                value.setText(u);
                value.setOnClickListener(v -> {
                    try {
                        ctx.startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW,
                                android.net.Uri.parse(url)));
                    } catch (RuntimeException ignored) { /* No browser. */ }
                });
            } else {
                value.setText(details[i][1]);
            }
            value.setTypeface(fonts.regular);
            value.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            value.setTextColor(p.foreground);
            value.setLineSpacing(0f, 1.2f);
            LinearLayout.LayoutParams vlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            vlp.topMargin = UiStyle.dp(ctx, 2);
            body.addView(value, vlp);
        }
        TextView note = new TextView(ctx);
        note.setText("The cloud version may become paid later to cover the cost of running it. You’ll hear well ahead, "
                + "and you can always export your workspace or host Noticas yourself.");
        note.setTypeface(fonts.regular);
        note.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        note.setTextColor(p.muted);
        note.setLineSpacing(0f, 1.25f);
        LinearLayout.LayoutParams nlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        nlp.topMargin = UiStyle.dp(ctx, 12);
        body.addView(note, nlp);

        LinearLayout getApp = settingsRow(ctx, p, fonts, "download", "Get the app", null, false, () -> {
            try {
                ctx.startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW,
                        android.net.Uri.parse("https://noticas.org/download")));
            } catch (RuntimeException ignored) { /* No browser. */ }
        });
        LinearLayout.LayoutParams glp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        glp.topMargin = UiStyle.dp(ctx, 16);
        body.addView(getApp, glp);

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    // =========================================================================
    // 2. MANAGE CATEGORIES (in Settings + standalone slide-up) & 50-ICON EDITOR
    // =========================================================================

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
        showSlideUpManager(ctx, host, "Manage categories", SettingsAndScreens::buildCategoryManagerBody);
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
    private static void afterBoardChange(Host host, Runnable r) {
        Runnable[] once = new Runnable[1];
        once[0] = () -> {
            host.unwatchBoard(once[0]);
            r.run();
        };
        host.watchBoard(once[0]);
    }

    private static View buildCategoriesPage(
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

    private static View buildCategoryManagerBody(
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

        EditText input = styledInput(ctx, p, fonts, currentName, "List name",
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

    // =========================================================================
    // 3. FULL-SCREEN SEARCH (`#task-search-screen`)
    // =========================================================================

    static void showSearchScreen(Context ctx, Host host) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        Dialog dlg = UiStyle.createFullScreenDialog(ctx, p.background, WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        // #task-search-screen: 12px gutter, 8px above, a 48px back button, 8px gap, a borderless 48px field.
        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(p.background);
        root.setPadding(0, UiStyle.dp(ctx, 8), 0, 0);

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

        if (currentCat != null) {
            LinearLayout scopeSection = new LinearLayout(ctx);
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

        // The page fades in over 150ms as the field opens out of the search button at the top right (120ms), and
        // recent searches follow once it has. Closing folds the field back and fades the page 50ms later.
        android.view.animation.Interpolator ease = new android.view.animation.PathInterpolator(.2f, .8f, .2f, 1f);
        android.view.animation.Interpolator exit = new android.view.animation.PathInterpolator(.4f, 0f, 1f, 1f);
        android.animation.ValueAnimator[] fieldMotion = new android.animation.ValueAnimator[1];
        java.util.function.BiConsumer<Boolean, Runnable> foldField = (opening, after) -> {
            if (fieldMotion[0] != null) fieldMotion[0].cancel();
            android.animation.ValueAnimator va = android.animation.ValueAnimator.ofFloat(opening ? 0f : 1f, opening ? 1f : 0f);
            va.setDuration(opening ? 120 : 150);
            va.setInterpolator(opening ? ease : exit);
            va.addUpdateListener(a2 -> {
                float f = (float) a2.getAnimatedValue();
                int w = header.getWidth(), h = header.getHeight();
                if (w == 0) return;
                header.setClipBounds(new android.graphics.Rect(Math.round(w * (1f - f)), 0, w, h));
                header.setTranslationX(UiStyle.dp(ctx, 8) * (1f - f));
            });
            va.addListener(new android.animation.AnimatorListenerAdapter() {
                @Override public void onAnimationEnd(android.animation.Animator an) {
                    if (opening) header.setClipBounds(null);
                    if (after != null) after.run();
                }
            });
            fieldMotion[0] = va;
            va.start();
        };
        root.setAlpha(0f);
        scroll.setAlpha(0f);
        header.setClipBounds(new android.graphics.Rect(0, 0, 0, 0));
        root.animate().alpha(1f).setDuration(150).setInterpolator(ease).start();
        header.post(() -> foldField.accept(true, () ->
                scroll.animate().alpha(1f).setDuration(150).setInterpolator(ease).start()));
        final boolean[] closing = {false};
        close[0] = () -> {
            if (closing[0]) return;
            closing[0] = true;
            scroll.animate().alpha(0f).setDuration(120).setInterpolator(exit).start();
            foldField.accept(false, null);
            root.animate().alpha(0f).setStartDelay(50).setDuration(150).setInterpolator(exit)
                    .withEndAction(dlg::dismiss).start();
        };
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

    private static boolean trashEntryHasImages(JSONObject entry) {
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

    // =========================================================================
    // 4. NEW LIST BOTTOM SHEET (`.new-list-page`)
    // =========================================================================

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

    // =========================================================================
    // SHARED ROW / INPUT HELPERS
    // =========================================================================

    private static View divider(Context ctx, int color) {
        View v = new View(ctx);
        v.setBackgroundColor(color);
        v.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 1)));
        return v;
    }

    private static EditText styledInput(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, String hint, String value, int inputType) {
        EditText et = new EditText(ctx);
        et.setHint(hint);
        et.setHintTextColor(p.subtle);
        et.setText(value != null ? value : "");
        et.setTextColor(p.foreground);
        et.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        // Single line first: setting it after the input type would drop a password's masking.
        et.setSingleLine(true);
        et.setInputType(inputType);
        et.setTypeface(fonts.regular);
        et.setBackground(UiStyle.sharpBox(p.surface, p.fieldLine, UiStyle.dp(ctx, 1)));
        et.setPadding(UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 12), 0);
        return et;
    }

    // A switch row (.settings-toggle): label and switch, 56px tall on touch screens; switching plays its click.
    private static LinearLayout switchRow(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, String label, boolean initial, Consumer<Boolean> onToggle) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(UiStyle.dp(ctx, 56));
        row.setPadding(0, UiStyle.dp(ctx, 4), 0, UiStyle.dp(ctx, 4));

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
