package com.grupico.noticas;

import android.app.Dialog;
import android.content.Context;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * A new account's full-screen welcome in two steps, matching packages/board/src/welcome.js:
 * 1. Pick a look (the mode and theme pickers from Settings, over a sample board in the theme picked)
 * 2. Coming from another app? (Google Tasks and Google Keep import)
 */
final class WelcomeScreen {

    private static final int THEMES = 0;
    private static final int IMPORT = 1;
    private static final int MAX_WIDTH_DP = 600;
    private static final int MAX_BOARD_DP = 480;
    private static final int MIN_BOARD_DP = 130;
    private static final int GUTTER_DP = 20;

    private final Context ctx;
    private final SettingsAndScreens.Host host;
    private final Runnable onFinished;
    private final UiStyle.PageDialog dlg;
    private final FrameLayout root;
    private int step = THEMES;
    private boolean finished;

    /** Opens the welcome. onFinished runs once, however it is left. */
    static Dialog show(Context ctx, SettingsAndScreens.Host host, Runnable onFinished) {
        return new WelcomeScreen(ctx, host, onFinished).dlg;
    }

    private WelcomeScreen(Context ctx, SettingsAndScreens.Host host, Runnable onFinished) {
        this.ctx = ctx;
        this.host = host;
        this.onFinished = onFinished;
        dlg = (UiStyle.PageDialog) UiStyle.createFullScreenDialog(ctx, host.palette().background,
                WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);
        root = new FrameLayout(ctx);
        dlg.setContentView(root);
        dlg.onBack = () -> {
            if (step == IMPORT) go(THEMES);
            else finish();
        };
        dlg.setOnDismissListener(d -> {
            if (activeImportDialog != null && activeImportDialog.isShowing()) {
                try { activeImportDialog.dismiss(); } catch (Exception ignored) {}
            }
            activeImportDialog = null;
            SettingsAndScreens.endRunningReveal();
        });
        render(1);
        UiStyle.show(dlg);
    }

    private void finish() {
        if (finished) return;
        finished = true;
        onFinished.run();
        dlg.dismiss();
    }

    private Dialog activeImportDialog;

    private void go(int next) {
        SettingsAndScreens.endRunningReveal();
        int direction = next > step ? 1 : -1;
        step = next;
        render(direction);
    }

    private int dp(float value) {
        return UiStyle.dp(ctx, value);
    }

    /** @param direction 1 or -1 slides the step in from that side; 0 draws it again in place, as after a theme choice. */
    private void render(int direction) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        int scrollY = direction == 0 ? SettingsAndScreens.currentScrollY(root) : 0;
        root.removeAllViews();
        root.setBackgroundColor(p.background);
        if (dlg.getWindow() != null) {
            dlg.getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(p.background));
        }
        UiStyle.fitSystemBars(dlg, p.background);

        LinearLayout lists = step == THEMES ? sampleLists(p, fonts) : null;
        LinearLayout copy = new LinearLayout(ctx);
        copy.setOrientation(LinearLayout.VERTICAL);
        copy.addView(dots(p));
        if (step == THEMES) addThemes(copy, p, fonts);
        else addImport(copy, p, fonts);

        Page page = new Page(copy, lists == null ? null : board(p, lists), actions(p, fonts));
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        root.addView(page, lp);
        SettingsAndScreens.restoreScrollY(root, scrollY);

        if (direction == 0) return;
        copy.setAlpha(0f);
        copy.setTranslationX(dp(24) * direction);
        copy.animate().alpha(1f).translationX(0f).setDuration(320).setInterpolator(UiStyle.EASE).start();
        if (lists == null) return;
        // The sample board's lists settle in one after another.
        for (int i = 0; i < lists.getChildCount(); i++) {
            View list = lists.getChildAt(i);
            list.setAlpha(0f);
            list.setTranslationY(dp(16));
            list.animate().alpha(1f).translationY(0f).setStartDelay(80 + 70L * i).setDuration(420)
                    .setInterpolator(UiStyle.EASE).start();
        }
    }

    /**
     * The choices at the top, the board, where there is one, and the buttons. The board takes the height left between
     * them, and steps aside where that is too little to show anything; the choices scroll when even they don't fit.
     */
    private final class Page extends LinearLayout {
        private final ScrollView scroll;
        private final View copy;
        private final View board;
        private final View actions;

        Page(View copy, View board, View actions) {
            super(WelcomeScreen.this.ctx);
            this.copy = copy;
            this.board = board;
            this.actions = actions;
            setOrientation(VERTICAL);
            scroll = new ScrollView(getContext());
            scroll.addView(copy);
            addView(scroll, new LayoutParams(LayoutParams.MATCH_PARENT, 0));
            if (board != null) {
                LayoutParams lp = new LayoutParams(LayoutParams.MATCH_PARENT, 0);
                lp.topMargin = dp(24);
                addView(board, lp);
            }
            addView(actions, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT));
        }

        @Override
        protected void onMeasure(int widthSpec, int heightSpec) {
            int width = MeasureSpec.getSize(widthSpec);
            int height = MeasureSpec.getSize(heightSpec);
            int side = Math.max(dp(GUTTER_DP), (width - dp(MAX_WIDTH_DP)) / 2);
            int inner = MeasureSpec.makeMeasureSpec(width - 2 * side, MeasureSpec.EXACTLY);
            int free = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED);
            int top = Math.max(dp(GUTTER_DP), Math.min(dp(56), height / 20));
            setPadding(side, top, side, 0);
            copy.measure(inner, free);
            actions.measure(inner, free);
            int room = Math.max(0, height - top - actions.getMeasuredHeight());
            int choices = Math.min(copy.getMeasuredHeight(), room);
            int left = room - choices - dp(24);
            boolean shown = board != null && left >= dp(MIN_BOARD_DP);
            if (board != null) {
                board.setVisibility(shown ? VISIBLE : GONE);
                board.getLayoutParams().height = shown ? Math.min(left, dp(MAX_BOARD_DP)) : 0;
            }
            // Without the board the buttons stay at the bottom of a phone, and close under the choices on a tablet.
            scroll.getLayoutParams().height = shown || width > dp(MAX_WIDTH_DP) ? choices : room;
            super.onMeasure(widthSpec, heightSpec);
        }
    }

    private TextView text(String value, android.graphics.Typeface face, float sp, int color) {
        TextView v = new TextView(ctx);
        v.setText(value);
        v.setTypeface(face);
        v.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        v.setTextColor(color);
        return v;
    }

    private static LinearLayout.LayoutParams fullWidth(int topMargin) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = topMargin;
        return lp;
    }

    private View dots(ThemePalette p) {
        LinearLayout dots = new LinearLayout(ctx);
        for (int i = THEMES; i <= IMPORT; i++) {
            View dot = new View(ctx);
            dot.setBackground(UiStyle.surfaceBox(i == step ? p.accent : p.quietIcon, 0, 0, 0,
                    Math.min(dp(4), dp(p.surfaceStyle.radiusChipDp))));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(i == step ? 24 : 8), dp(8));
            if (i > THEMES) lp.leftMargin = dp(8);
            dots.addView(dot, lp);
        }
        return dots;
    }

    private void addHeading(LinearLayout copy, ThemePalette p, UiStyle.Fonts fonts, String value) {
        TextView heading = text(value, fonts.bold, 28, p.foreground);
        heading.setAccessibilityHeading(true);
        heading.setBreakStrategy(android.text.Layout.BREAK_STRATEGY_BALANCED);
        copy.addView(heading, fullWidth(dp(16)));
    }

    private void addThemes(LinearLayout copy, ThemePalette p, UiStyle.Fonts fonts) {
        addHeading(copy, p, fonts, "Welcome to Noticas");
        copy.addView(text("Pick a look that feels right.", fonts.regular, 16, p.muted), fullWidth(dp(6)));

        String mode = host.themeMode();
        copy.addView(SettingsAndScreens.optionRow(ctx, host,
                new String[]{"auto", "light", "dark"},
                new String[]{"Auto", "Light", "Dark"},
                new String[]{"monitor", "sun", "moon"},
                mode,
                (id, v) -> pick(v, id, host.lightTheme(), host.darkTheme())), fullWidth(dp(20)));

        // The mode not in use keeps its room, below the one that is, so the page stays still as the mode changes.
        boolean darkOnly = "dark".equals(mode);
        addThemeSet(copy, p, fonts, darkOnly, true);
        addThemeSet(copy, p, fonts, !darkOnly, "auto".equals(mode));
    }

    private void addThemeSet(LinearLayout copy, ThemePalette p, UiStyle.Fonts fonts, boolean dark, boolean inUse) {
        LinearLayout set = new LinearLayout(ctx);
        set.setOrientation(LinearLayout.VERTICAL);
        set.addView(SettingsAndScreens.themeSetHeading(ctx, p, fonts, dark ? "moon" : "sun", dark ? "Dark" : "Light", 16));
        set.addView(SettingsAndScreens.buildThemePreviewGrid(ctx, host, ThemePalette.idsOf(dark, false),
                dark ? host.darkTheme() : host.lightTheme(), 4,
                (id, v) -> pick(v, host.themeMode(), dark ? host.lightTheme() : id, dark ? id : host.darkTheme())));
        set.setVisibility(inUse ? View.VISIBLE : View.INVISIBLE);
        copy.addView(set, fullWidth(0));
    }

    private void pick(View origin, String mode, String light, String dark) {
        SettingsAndScreens.revealTheme(ctx, host, dlg, origin, () -> host.setTheme(mode, light, dark), () -> render(0));
    }

    private void addImport(LinearLayout copy, ThemePalette p, UiStyle.Fonts fonts) {
        addHeading(copy, p, fonts, "Coming from another app?");
        copy.addView(source(p, fonts, "checkbox", "Import from Google Tasks", "Bring your lists and tasks.", () -> {
            if (activeImportDialog != null && activeImportDialog.isShowing()) return;
            activeImportDialog = TrashAndDataScreens.showGoogleTasksImportDialog(ctx, p, fonts, null, () -> {
                if (!dlg.isShowing()) return;
                finish();
                host.requestImportGoogleTasks();
            });
        }), fullWidth(dp(20)));
        copy.addView(source(p, fonts, "file", "Import from Google Keep", "Bring your notes, checklists and images.", () -> {
            if (activeImportDialog != null && activeImportDialog.isShowing()) return;
            activeImportDialog = TrashAndDataScreens.showGoogleKeepImportDialog(ctx, p, fonts, null, () -> {
                if (!dlg.isShowing()) return;
                finish();
                host.requestImportGoogleKeep();
            });
        }), fullWidth(dp(12)));
        copy.addView(text("You can also import anytime later in Settings.", fonts.regular, 14, p.muted), fullWidth(dp(20)));
    }

    // Where to import from: the theme cards' frame around an icon, a name and what comes with it (.welcome-source).
    private View source(ThemePalette p, UiStyle.Fonts fonts, String icon, String name, String detail, Runnable open) {
        LinearLayout row = new LinearLayout(ctx);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(dp(80));
        row.setPadding(dp(20), dp(16), dp(16), dp(16));
        SettingsAndScreens.styleOption(ctx, p, row, false);
        row.addView(new NoticasIcons.IconView(ctx, icon, 24f, p.accentText), new LinearLayout.LayoutParams(dp(24), dp(24)));
        LinearLayout words = new LinearLayout(ctx);
        words.setOrientation(LinearLayout.VERTICAL);
        words.addView(text(name, fonts.semiBold, 16, p.foreground));
        words.addView(text(detail, fonts.regular, 14, p.muted), fullWidth(dp(4)));
        LinearLayout.LayoutParams wlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        wlp.leftMargin = wlp.rightMargin = dp(16);
        row.addView(words, wlp);
        row.addView(new NoticasIcons.IconView(ctx, "chevron-right", 20f, p.muted), new LinearLayout.LayoutParams(dp(20), dp(20)));
        row.setOnClickListener(v -> open.run());
        row.setAccessibilityDelegate(new View.AccessibilityDelegate() {
            @Override
            public void onInitializeAccessibilityNodeInfo(View v, android.view.accessibility.AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(v, info);
                info.setClassName(Button.class.getName());
            }
        });
        return row;
    }

    private View actions(ThemePalette p, UiStyle.Fonts fonts) {
        LinearLayout row = new LinearLayout(ctx);
        row.setPadding(0, dp(24), 0, dp(20));
        row.setBaselineAligned(false);
        Button quiet = new Button(ctx);
        quiet.setText(step == THEMES ? "Skip" : "Back");
        UiStyle.styleSecondaryButton(quiet, ctx, p, fonts);
        quiet.setMinWidth(0);
        quiet.setMinimumWidth(0);
        quiet.setOnClickListener(v -> {
            if (step == THEMES) finish();
            else go(THEMES);
        });
        Button main = new Button(ctx);
        main.setText(step == THEMES ? "Continue" : "Go to my board");
        UiStyle.styleFilledCtaButton(main, ctx, p, fonts);
        main.setOnClickListener(v -> {
            if (step == THEMES) go(IMPORT);
            else finish();
        });
        for (Button button : new Button[]{quiet, main}) {
            button.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
            button.setPadding(dp(20), 0, dp(20), 0);
        }
        row.addView(quiet, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(48)));
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(0, dp(48), 1f);
        mlp.leftMargin = dp(12);
        row.addView(main, mlp);
        return row;
    }

    // ---- The sample board: the landing page's (.landing-shot), with the lists a phone shows. A picture, not one to use. ----

    private View board(ThemePalette p, LinearLayout lists) {
        FrameLayout shot = new FrameLayout(ctx);
        shot.setBackground(UiStyle.surfaceBox(p.page, 0, 0, 0, dp(p.surfaceStyle.radiusPanelDp)));
        shot.setClipToOutline(true);
        shot.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        lists.setPadding(dp(14), dp(4), 0, 0);
        shot.addView(lists, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        // Framed on every side like the theme cards, so it reads as a picture apart from the buttons under it.
        shot.setForeground(UiStyle.surfaceBox(0, 0, p.line, dp(1), dp(p.surfaceStyle.radiusPanelDp)));
        return shot;
    }

    private LinearLayout sampleLists(ThemePalette p, UiStyle.Fonts fonts) {
        LinearLayout lists = new LinearLayout(ctx);
        addList(lists, p, fonts, "Garden",
                tasks(p, fonts, "Buy tomato seedlings", "Fix the hose", "Sharpen the shears"),
                note(p, fonts, "Planting plan", "Tomatoes along the south wall, herbs by the kitchen door."),
                note(p, fonts, "From Grandma", "Water early in the morning, never at noon."));
        addList(lists, p, fonts, "Errands", tasks(p, fonts,
                "Return library books", "Call Grandma", "Drop off parcel", "Fix the leaky tap"));
        addList(lists, p, fonts, "This week", tasks(p, fonts, "Renew passport", "Buy travel insurance"));
        return lists;
    }

    private void addList(LinearLayout lists, ThemePalette p, UiStyle.Fonts fonts, String name, View... cards) {
        LinearLayout list = new LinearLayout(ctx);
        list.setOrientation(LinearLayout.VERTICAL);
        TextView title = text(name, fonts.bold, 16, p.foreground);
        title.setGravity(Gravity.CENTER_VERTICAL);
        title.setPadding(dp(8), 0, 0, 0);
        list.addView(title, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(44)));
        LinearLayout add = itemRow(new NoticasIcons.IconView(ctx, "plus", 18f, p.accentText),
                text("Add", fonts.regular, 14, p.accentText));
        add.setBackground(UiStyle.cardBox(ctx, p));
        list.addView(add, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(40)));
        for (View card : cards) {
            card.setBackground(UiStyle.cardBox(ctx, p));
            list.addView(card, fullWidth(dp(8)));
        }
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(250), ViewGroup.LayoutParams.WRAP_CONTENT);
        if (lists.getChildCount() > 0) lp.leftMargin = dp(14);
        lists.addView(list, lp);
    }

    private View tasks(ThemePalette p, UiStyle.Fonts fonts, String... titles) {
        LinearLayout card = new LinearLayout(ctx);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(0, dp(8), 0, dp(8));
        for (String title : titles) {
            View box = new View(ctx);
            box.setBackground(UiStyle.surfaceBox(0, 0, p.foreground, dp(1.8f), Math.min(dp(8), dp(p.surfaceStyle.radiusCheckDp))));
            card.addView(itemRow(box, text(title, fonts.regular, 14, p.foreground)),
                    new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(36)));
        }
        return card;
    }

    private LinearLayout itemRow(View mark, TextView title) {
        LinearLayout row = new LinearLayout(ctx);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(8), 0, dp(8), 0);
        int size = dp(mark instanceof NoticasIcons.IconView ? 18 : 16);
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(size, size);
        mlp.leftMargin = (dp(18) - size) / 2;
        mlp.rightMargin = dp(12) + (dp(18) - size) / 2;
        row.addView(mark, mlp);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        row.addView(title);
        return row;
    }

    private View note(ThemePalette p, UiStyle.Fonts fonts, String title, String body) {
        LinearLayout card = new LinearLayout(ctx);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(8), dp(12), dp(8), dp(12));
        card.addView(text(title, fonts.semiBold, 14, p.foreground));
        card.addView(text(body, fonts.regular, 13, p.foreground), fullWidth(dp(4)));
        return card;
    }
}
