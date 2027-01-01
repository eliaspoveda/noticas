package com.grupico.noticas;

import android.content.Context;
import android.graphics.Paint;
import android.text.InputType;
import android.text.Spannable;
import android.text.SpannableString;
import android.text.style.ForegroundColorSpan;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * Logged-out Android landing (`.android-landing`) and Sign in / Create account / Recovery forms (`.signin-auth`)
 * matching `packages/board/src/landing.js`, `auth.js`, and `styles.css`:
 * - Sharp 0dp corners, JetBrains Mono throughout, `--surface` background, `#7AA2F7` brand mark,
 *   52dp stacked thumb CTA buttons on landing, and 46dp 1dp-bordered fields with eye toggle on auth forms.
 */
final class AuthViews {
    interface DoneCallback {
        void onDone(String errorMessage);
    }

    interface Listener {
        /**
         * Runs "signIn", "signUp" or an auth "step" off the main thread and hands back the core's answer on it. An
         * answer that signs in also opens the board, which replaces these screens.
         */
        void call(String kind, org.json.JSONObject args, java.util.function.Consumer<org.json.JSONObject> result);
        void onOpenAppearance();
        default void onOpenAbout() {}
        default void onUseWithoutAccount() {}
        default void onBackToLocalBoard() {}
        /** What Back does on these screens: true when it stepped back, false on the landing page. */
        default void setBack(java.util.function.BooleanSupplier back) {}
    }

    private static final View.AccessibilityDelegate BUTTON_ROLE = new View.AccessibilityDelegate() {
        @Override
        public void onInitializeAccessibilityNodeInfo(View host, android.view.accessibility.AccessibilityNodeInfo info) {
            super.onInitializeAccessibilityNodeInfo(host, info);
            info.setClassName(Button.class.getName());
        }
    };

    private AuthViews() {}

    static View build(Context ctx, ThemePalette palette, UiStyle.Fonts fonts, Listener listener) {
        return build(ctx, palette, fonts, listener, "landing", false, false, false);
    }

    static View build(Context ctx, ThemePalette palette, UiStyle.Fonts fonts, Listener listener, boolean accountDeleted) {
        return build(ctx, palette, fonts, listener, "landing", false, false, accountDeleted);
    }

    static View build(
            Context ctx,
            ThemePalette palette,
            UiStyle.Fonts fonts,
            Listener listener,
            String initialView,
            boolean fromLocalMode,
            boolean hasLocalUserContent,
            boolean accountDeleted) {
        FrameLayout host = new FrameLayout(ctx);
        host.setBackgroundColor(palette.surface);
        final java.util.function.BooleanSupplier[] back = new java.util.function.BooleanSupplier[1];
        final Runnable[] showLanding = new Runnable[1];
        final AuthPage[] page = new AuthPage[1];
        showLanding[0] = () -> {
            back[0] = () -> false;
            host.removeAllViews();
            host.addView(buildLanding(ctx, palette, fonts,
                    () -> page[0].createAccount(""),
                    () -> page[0].signIn("", null),
                    listener::onUseWithoutAccount,
                    listener::onOpenAppearance, listener::onOpenAbout),
                    new FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        };
        page[0] = new AuthPage(ctx, palette, fonts, listener, host, showLanding[0], back, fromLocalMode, hasLocalUserContent);
        listener.setBack(() -> back[0] != null && back[0].getAsBoolean());
        if (accountDeleted) {
            forgetPendingCode(ctx);
            page[0].accountDeleted();
            return host;
        }
        // An email code screen survives the app closing while someone checks their email, while its code is valid.
        String[] pending = pendingCode(ctx);
        if (pending != null) {
            long sentAt = 0L;
            try { sentAt = Long.parseLong(pending[2]); } catch (NumberFormatException ignored) {}
            page[0].enterCode(pending[0], "recovery".equals(pending[1]), null, true, false, sentAt);
        } else if ("create".equals(initialView)) {
            page[0].createAccount("");
        } else if ("sign-in".equals(initialView)) {
            page[0].signIn("", null);
        } else {
            showLanding[0].run();
        }
        return host;
    }

    static boolean hasPendingCode(Context ctx) {
        return pendingCode(ctx) != null;
    }

    private static final String PENDING_CODE = "pending_email_code";
    private static final long CODE_LIFETIME_MS = 10 * 60 * 1000;

    /** rememberPendingCode: the address and kind of code only, never the password, while the code is valid. */
    static void rememberPendingCode(Context ctx, String email, boolean recovery) {
        try {
            ctx.getSharedPreferences("noticas_ui", Context.MODE_PRIVATE).edit().putString(PENDING_CODE,
                    new org.json.JSONObject().put("email", email).put("type", recovery ? "recovery" : "signup")
                            .put("at", System.currentTimeMillis()).toString()).apply();
        } catch (org.json.JSONException ignored) { /* Literal keys. */ }
    }

    static void forgetPendingCode(Context ctx) {
        ctx.getSharedPreferences("noticas_ui", Context.MODE_PRIVATE).edit().remove(PENDING_CODE).apply();
    }

    private static String[] pendingCode(Context ctx) {
        String raw = ctx.getSharedPreferences("noticas_ui", Context.MODE_PRIVATE).getString(PENDING_CODE, null);
        if (raw == null) return null;
        try {
            org.json.JSONObject o = new org.json.JSONObject(raw);
            long at = o.optLong("at");
            if (System.currentTimeMillis() - at > CODE_LIFETIME_MS || o.optString("email").isEmpty()) {
                forgetPendingCode(ctx);
                return null;
            }
            return new String[]{o.optString("email"), o.optString("type"), String.valueOf(at)};
        } catch (org.json.JSONException e) {
            return null;
        }
    }

    private static View buildLanding(
            Context ctx, ThemePalette palette, UiStyle.Fonts fonts,
            Runnable onCreateAccount, Runnable onSignIn, Runnable onUseWithoutAccount,
            Runnable onAppearance, Runnable onAbout) {
        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setBackgroundColor(palette.surface);
        // .signin-page: clamp(20px, 5vw, 64px) around.
        float density = ctx.getResources().getDisplayMetrics().density;
        float widthDp = ctx.getResources().getDisplayMetrics().widthPixels / density;
        int pad = Math.round(Math.max(20f, Math.min(64f, widthDp * .05f)) * density);
        root.setPadding(pad, pad, pad, UiStyle.dp(ctx, 16));

        // Centered brand hero
        LinearLayout hero = new LinearLayout(ctx);
        hero.setOrientation(LinearLayout.VERTICAL);
        hero.setGravity(Gravity.CENTER);

        View mark = NoticasIcons.brandMarkView(ctx, 72, palette);
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 72), UiStyle.dp(ctx, 72));
        mlp.bottomMargin = UiStyle.dp(ctx, 20);
        hero.addView(mark, mlp);

        TextView title = new TextView(ctx);
        title.setText("Noticas");
        title.setTypeface(UiStyle.loadBrandWordmarkFont(ctx));
        title.setLetterSpacing(-0.012f);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 36);
        title.setTextColor(palette.foreground);
        title.setGravity(Gravity.CENTER);
        title.setIncludeFontPadding(false);
        int titleLine = UiStyle.sp(ctx, 39.6f);
        title.setLineHeight(titleLine);
        // One line takes the web's 39.6px line box; Android leaves line height off a last line.
        title.setMinHeight(titleLine);
        hero.addView(title, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        String taglineStr = "A private board for tasks and notes.";
        SpannableString taglineSpan = new SpannableString(taglineStr);
        int privIdx = taglineStr.indexOf("private");
        if (privIdx >= 0) {
            taglineSpan.setSpan(new ForegroundColorSpan(palette.accentText),
                    privIdx, privIdx + "private".length(), Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        TextView tagline = new TextView(ctx);
        tagline.setText(taglineSpan);
        tagline.setTypeface(fonts.regular);
        tagline.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        tagline.setIncludeFontPadding(false);
        int taglineLine = UiStyle.sp(ctx, 23.8f);
        tagline.setLineHeight(taglineLine);
        tagline.setMinHeight(taglineLine);
        tagline.setTextColor(palette.muted);
        tagline.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams tglp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tglp.topMargin = UiStyle.dp(ctx, 12);
        hero.addView(tagline, tglp);

        root.addView(hero, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // Bottom thumb actions (max 420dp), 40px below the brand at the least.
        LinearLayout actions = new LinearLayout(ctx);
        actions.setOrientation(LinearLayout.VERTICAL);
        int maxW = Math.min(ctx.getResources().getDisplayMetrics().widthPixels - 2 * pad, UiStyle.dp(ctx, 420));

        Button createBtn = new Button(ctx);
        createBtn.setText("Create account");
        createBtn.setTypeface(fonts.semiBold);
        createBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        createBtn.setAllCaps(false);
        createBtn.setTextColor(palette.primaryInk);
        createBtn.setBackground(UiStyle.pressedBox(ctx, palette, palette.primaryFill, palette.primaryFill, 1f,
                palette.primaryFillPressed, palette.surfaceStyle.radiusControlDp));
        createBtn.setStateListAnimator(null);
        createBtn.setElevation(0f);
        createBtn.setOnClickListener(v -> onCreateAccount.run());
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 52));
        clp.bottomMargin = UiStyle.dp(ctx, 12);
        actions.addView(createBtn, clp);

        Button signInBtn = new Button(ctx);
        signInBtn.setText("Sign in");
        signInBtn.setTypeface(fonts.semiBold);
        signInBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        signInBtn.setAllCaps(false);
        signInBtn.setTextColor(palette.foreground);
        signInBtn.setBackground(UiStyle.pressedBox(ctx, palette, 0x00000000, palette.fieldLine, 1f,
                palette.hoverHighlight, palette.surfaceStyle.radiusControlDp));
        signInBtn.setStateListAnimator(null);
        signInBtn.setElevation(0f);
        signInBtn.setOnClickListener(v -> onSignIn.run());
        actions.addView(signInBtn, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 52)));

        TextView localBtn = new TextView(ctx);
        localBtn.setText("Use without an account");
        localBtn.setTypeface(fonts.regular);
        localBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        localBtn.setTextColor(palette.muted);
        localBtn.setPaintFlags(localBtn.getPaintFlags() | Paint.UNDERLINE_TEXT_FLAG);
        localBtn.setGravity(Gravity.CENTER);
        localBtn.setPadding(UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 12), 0);
        localBtn.setBackground(UiStyle.pressedControl(ctx, palette));
        localBtn.setClickable(true);
        localBtn.setFocusable(true);
        localBtn.setAccessibilityDelegate(BUTTON_ROLE);
        localBtn.setOnClickListener(v -> onUseWithoutAccount.run());
        LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 44));
        llp.gravity = Gravity.CENTER_HORIZONTAL;
        llp.topMargin = UiStyle.dp(ctx, 8);
        actions.addView(localBtn, llp);

        root.addView(actions, actionsLp(maxW, UiStyle.dp(ctx, 40)));

        View footer = pageFooter(ctx, palette, fonts, onAppearance, onAbout);
        LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(maxW, ViewGroup.LayoutParams.WRAP_CONTENT);
        flp.topMargin = UiStyle.dp(ctx, 16);
        root.addView(footer, flp);
        return root;
    }

    // .signin-footer: "© year Grupico", Appearance and About, 16px apart, 16px below the buttons.
    static View pageFooter(Context ctx, ThemePalette palette, UiStyle.Fonts fonts, Runnable onAppearance, Runnable onAbout) {
        LinearLayout footer = new LinearLayout(ctx);
        footer.setOrientation(LinearLayout.HORIZONTAL);
        footer.setGravity(Gravity.CENTER);
        TextView copy = new TextView(ctx);
        String year = String.valueOf(java.util.Calendar.getInstance().get(java.util.Calendar.YEAR));
        String copyText = "© " + year + " Grupico";
        SpannableString copySpan = new SpannableString(copyText);
        copySpan.setSpan(new android.text.style.UnderlineSpan(), copyText.length() - "Grupico".length(),
                copyText.length(), Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
        copy.setText(copySpan);
        styleFooterText(copy, fonts, palette);
        copy.setOnClickListener(v -> {
            try {
                ctx.startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW,
                        android.net.Uri.parse("https://grupico.com")));
            } catch (RuntimeException ignored) { /* No browser. */ }
        });
        footer.addView(copy, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 44)));
        String[] labels = {"Appearance", "About"};
        Runnable[] actionsFor = {onAppearance, onAbout};
        for (int k = 0; k < labels.length; k++) {
            TextView link = new TextView(ctx);
            link.setText(labels[k]);
            styleFooterText(link, fonts, palette);
            link.setPaintFlags(link.getPaintFlags() | Paint.UNDERLINE_TEXT_FLAG);
            // .text-button: 1px 6px.
            link.setPadding(UiStyle.dp(ctx, 6), 0, UiStyle.dp(ctx, 6), 0);
            link.setBackground(UiStyle.pressedControl(ctx, palette));
            final Runnable run = actionsFor[k];
            link.setOnClickListener(v -> run.run());
            LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 44));
            llp.leftMargin = UiStyle.dp(ctx, 16);
            footer.addView(link, llp);
        }
        return footer;
    }

    private static LinearLayout.LayoutParams actionsLp(int width, int top) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(width, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = top;
        return lp;
    }

    // .signin-footer: muted 12px, each a 44px tall target.
    private static void styleFooterText(TextView t, UiStyle.Fonts fonts, ThemePalette palette) {
        t.setTypeface(fonts.regular);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        t.setTextColor(palette.muted);
        t.setGravity(Gravity.CENTER);
    }

    // ---- Sign in, Create account and their code screens (auth.js, self-service-auth.js, .signin-auth) ----

    private static final String CODE_RESENT = "Check your inbox for a new code.";

    /** One screen of the auth page: its column, fields and buttons, built with the web's spacing. */
    private static final class AuthPage {
        final Context ctx;
        final ThemePalette p;
        final UiStyle.Fonts fonts;
        final Listener listener;
        final FrameLayout host;
        final Runnable showLanding;
        final java.util.function.BooleanSupplier[] back;
        final boolean fromLocalMode;
        final boolean hasLocalUserContent;
        // The current screen's form, as the builders add to it.
        LinearLayout form;
        LinearLayout fields;
        TextView heading;
        TextView alert;
        TextView status;
        final java.util.List<TextView> buttons = new java.util.ArrayList<>();
        final java.util.List<Object[]> checked = new java.util.ArrayList<>(); // {EditText, kind}
        final java.util.List<Runnable> hidePasswords = new java.util.ArrayList<>();
        TextView resendButton;
        long resendCooldownUntil;
        boolean afterEmail;
        boolean emailGroupDone;
        View lastField;
        boolean busy;

        AuthPage(Context ctx, ThemePalette p, UiStyle.Fonts fonts, Listener listener, FrameLayout host,
                Runnable showLanding, java.util.function.BooleanSupplier[] back,
                boolean fromLocalMode, boolean hasLocalUserContent) {
            this.ctx = ctx; this.p = p; this.fonts = fonts; this.listener = listener; this.host = host;
            this.showLanding = showLanding; this.back = back;
            this.fromLocalMode = fromLocalMode; this.hasLocalUserContent = hasLocalUserContent;
        }

        void goHome() {
            if (fromLocalMode) {
                forgetPendingCode(ctx);
                listener.onBackToLocalBoard();
            } else {
                showLanding.run();
            }
        }

        int dp(float v) { return Math.round(v * ctx.getResources().getDisplayMetrics().density); }

        /** .signin-auth: the brand home button, 32px, the form, and the page footer at the bottom. */
        void begin(java.util.function.BooleanSupplier onBack) {
            back[0] = onBack;
            buttons.clear();
            checked.clear();
            hidePasswords.clear();
            resendButton = null;
            resendCooldownUntil = 0L;
            afterEmail = false;
            emailGroupDone = false;
            lastField = null;
            busy = false;
            ScrollView scroll = new ScrollView(ctx);
            scroll.setBackgroundColor(p.surface);
            scroll.setFillViewport(true);
            LinearLayout outer = new LinearLayout(ctx);
            outer.setOrientation(LinearLayout.VERTICAL);
            outer.setGravity(Gravity.CENTER_HORIZONTAL);
            // .signin-auth: padding-block: 16px above, 8px below; horizontal clamp(20px, 5vw, 64px).
            outer.setPadding(0, dp(16), 0, dp(8));
            scroll.addView(outer, new ScrollView.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            int pagePad = Math.round(Math.max(20f, Math.min(64f,
                    ctx.getResources().getDisplayMetrics().widthPixels / ctx.getResources().getDisplayMetrics().density * .05f)) * ctx.getResources().getDisplayMetrics().density);
            int colW = Math.min(ctx.getResources().getDisplayMetrics().widthPixels - 2 * pagePad, dp(360));
            LinearLayout col = new LinearLayout(ctx);
            col.setOrientation(LinearLayout.VERTICAL);
            outer.addView(col, new LinearLayout.LayoutParams(colW, ViewGroup.LayoutParams.WRAP_CONTENT));

            // .signin-header / .signin-home: 44px tall, 8px padded, pulled 8px left so the mark lines up with the column.
            LinearLayout header = new LinearLayout(ctx);
            header.setOrientation(LinearLayout.HORIZONTAL);
            header.setGravity(Gravity.CENTER_VERTICAL);
            LinearLayout home = new LinearLayout(ctx);
            home.setOrientation(LinearLayout.HORIZONTAL);
            home.setGravity(Gravity.CENTER_VERTICAL);
            home.setPadding(dp(8), 0, dp(8), 0);
            home.setContentDescription(fromLocalMode ? "Back to your board" : "Noticas home");
            View mark = NoticasIcons.brandMarkView(ctx, 24, p);
            LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(dp(24), dp(24));
            mlp.rightMargin = dp(8);
            home.addView(mark, mlp);
            TextView brand = new TextView(ctx);
            brand.setText("Noticas");
            brand.setTypeface(UiStyle.loadBrandWordmarkFont(ctx));
            brand.setLetterSpacing(-0.012f);
            brand.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
            brand.setTextColor(p.foreground);
            brand.setIncludeFontPadding(false);
            home.addView(brand);
            home.setOnClickListener(v -> { if (!busy) goHome(); });
            buttons.add(brand);
            LinearLayout.LayoutParams homeLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44));
            homeLp.leftMargin = -dp(8);
            header.addView(home, homeLp);
            if (fromLocalMode) {
                header.addView(new View(ctx), new LinearLayout.LayoutParams(0, 1, 1f));
                TextView backToBoard = textButton("Back to your board", p.muted, false, false, dp(6));
                backToBoard.setOnClickListener(v -> { if (!busy) goHome(); });
                header.addView(backToBoard, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)));
            }
            LinearLayout.LayoutParams hlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(44));
            hlp.bottomMargin = dp(32);
            col.addView(header, hlp);

            form = new LinearLayout(ctx);
            form.setOrientation(LinearLayout.VERTICAL);
            col.addView(form, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            fields = null;

            View spacer = new View(ctx);
            outer.addView(spacer, new LinearLayout.LayoutParams(1, 0, 1f));
            LinearLayout.LayoutParams sp = (LinearLayout.LayoutParams) spacer.getLayoutParams();
            sp.topMargin = dp(16);
            outer.addView(footer(), new LinearLayout.LayoutParams(colW, ViewGroup.LayoutParams.WRAP_CONTENT));

            host.removeAllViews();
            host.addView(scroll, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        }

        View footer() {
            return pageFooter(ctx, p, fonts, listener::onOpenAppearance, listener::onOpenAbout);
        }

        /** .signin-step: quiet step label above the heading for multi-step sign-up. */
        void stepLabel(String text) {
            TextView t = new TextView(ctx);
            t.setText(text.toUpperCase(java.util.Locale.ROOT));
            t.setTypeface(fonts.semiBold);
            t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            t.setLetterSpacing(0.04f);
            t.setTextColor(p.muted);
            t.setIncludeFontPadding(false);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.bottomMargin = dp(6);
            form.addView(t, lp);
        }

        /** h1: 26px bold, 1.15 line, 24px below (8px when a hint follows). */
        void heading(String text) {
            heading = new TextView(ctx);
            heading.setText(text);
            heading.setTypeface(fonts.bold);
            heading.setTextSize(TypedValue.COMPLEX_UNIT_SP, 26);
            heading.setTextColor(p.foreground);
            heading.setIncludeFontPadding(false);
            int headingLine = UiStyle.sp(ctx, 26 * 1.15f);
            heading.setLineHeight(headingLine);
            heading.setMinHeight(headingLine);
            heading.setFocusable(true);
            heading.setGravity(Gravity.CENTER_VERTICAL);
            // One line in the web's 29.9px box: Android sets a single line by the font's own height.
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.bottomMargin = dp(24);
            form.addView(heading, lp);
        }

        TextView hintText(String text, int sizeSp, int color) {
            TextView t = new TextView(ctx);
            t.setText(text);
            t.setTypeface(fonts.regular);
            t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp);
            t.setTextColor(color);
            UiStyle.cssLines(t, sizeSp * 1.5f);
            return t;
        }

        /** h1+.signin-hint: the screen's description, or a notice on Sign in. */
        void description(String text) {
            ((LinearLayout.LayoutParams) heading.getLayoutParams()).bottomMargin = dp(8);
            TextView t = hintText(text, 13, p.muted);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.bottomMargin = dp(24);
            form.addView(t, lp);
        }

        LinearLayout fields() {
            if (fields == null) {
                fields = new LinearLayout(ctx);
                fields.setOrientation(LinearLayout.VERTICAL);
                form.addView(fields, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            }
            return fields;
        }

        // A label after a field sits 20px below it; the first one after the email field 32px, as a group of its own.
        int groupGap() {
            if (lastField == null) return 0;
            if (afterEmail && !emailGroupDone) {
                emailGroupDone = true;
                return dp(32);
            }
            return dp(20);
        }

        TextView label(String text) {
            TextView t = new TextView(ctx);
            t.setText(text);
            t.setTypeface(fonts.semiBold);
            t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            t.setTextColor(p.foreground);
            t.setIncludeFontPadding(false);
            t.setGravity(Gravity.CENTER_VERTICAL);
            return t;
        }

        void addLabel(String text) {
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                    Math.round(13 * 1.3f * ctx.getResources().getDisplayMetrics().density));
            lp.topMargin = groupGap();
            lp.bottomMargin = dp(8);
            fields().addView(label(text), lp);
        }

        EditText input(int inputType) {
            EditText et = new EditText(ctx);
            et.setTextColor(p.foreground);
            et.setHintTextColor(p.subtle);
            et.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            // Single line first: setting it after the input type would drop a password's masking.
            et.setSingleLine(true);
            et.setInputType(inputType);
            et.setTypeface(fonts.regular);
            et.setPadding(dp(12), dp(10), dp(12), dp(10));
            et.setBackground(UiStyle.controlBox(ctx, p, 0, p.fieldLine, 1f));
            et.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_YES);
            // Typing clears the field's mark as wrong.
            UiStyle.clearInvalidOnEdit(et, p);
            return et;
        }

        void markInvalid(EditText et, boolean invalid) {
            UiStyle.markFieldInvalid(et, p, invalid);
        }

        EditText email(String value) {
            addLabel("Email");
            EditText et = input(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
            et.setAutofillHints(View.AUTOFILL_HINT_EMAIL_ADDRESS);
            if (value != null) et.setText(value);
            fields().addView(et, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(46)));
            checked.add(new Object[]{et, "email"});
            lastField = et;
            afterEmail = true;
            return et;
        }

        /** passwordField: the label (with an action on its row), the field and its eye, and a new password's length hint. */
        EditText password(String labelText, String kind, TextView action) {
            if (action == null) {
                addLabel(labelText);
            } else {
                // .field-label-row with .credential-forgot: a 44px target that doesn't make the row taller.
                LinearLayout row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.addView(label(labelText), new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                row.addView(action, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(44));
                float labelH = 13 * 1.3f;
                lp.topMargin = groupGap() - dp((44 - labelH) / 2f);
                lp.bottomMargin = dp(8) - dp((44 - labelH) / 2f);
                fields().addView(row, lp);
            }
            EditText et = input(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
            et.setAutofillHints("newPassword".equals(kind) || "confirm".equals(kind)
                    ? "newPassword" : View.AUTOFILL_HINT_PASSWORD);
            UiStyle.PasswordBox pb = UiStyle.wrapPasswordWithEye(ctx, et, dp(46), p, fonts);
            hidePasswords.add(pb.hide);
            FrameLayout box = pb.view;
            fields().addView(box, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(46)));
            checked.add(new Object[]{et, kind});
            lastField = box;
            if ("newPassword".equals(kind)) {
                // .password-field+.signin-hint: 8px below, 12px.
                TextView hint = hintText("", 12, p.muted);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                lp.topMargin = dp(8);
                fields().addView(hint, lp);
                UiStyle.bindPasswordHint(et, hint, p);
                lastField = hint;
            }
            return et;
        }

        /** newPasswordFields: the password with its length hint, then Confirm password and whether they match. */
        EditText[] newPasswords(String labelText) {
            EditText pw = password(labelText, "newPassword", null);
            EditText confirm = password("Confirm password", "confirm", null);
            TextView match = hintText("", 12, p.muted);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.topMargin = dp(8);
            fields().addView(match, lp);
            UiStyle.bindPasswordMatchHint(pw, confirm, match, p);
            lastField = match;
            return new EditText[]{pw, confirm};
        }

        /** codeField: Code from the email, 6 or 8 digits. */
        EditText code() {
            addLabel("Code from the email");
            EditText et = input(InputType.TYPE_CLASS_NUMBER);
            et.setAutofillHints("smsOTPCode");
            et.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
            et.setLetterSpacing(0.22f);
            et.setGravity(Gravity.CENTER);
            // Strip whitespace before enforcing the 8-character cap so pasted codes with spaces aren't truncated.
            android.text.InputFilter stripSpaces = (source, start, end, dest, dstart, dend) -> {
                StringBuilder cleaned = null;
                for (int i = start; i < end; i++) {
                    char ch = source.charAt(i);
                    if (Character.isWhitespace(ch)) {
                        if (cleaned == null) {
                            cleaned = new StringBuilder(end - start);
                            cleaned.append(source, start, i);
                        }
                    } else if (cleaned != null) {
                        cleaned.append(ch);
                    }
                }
                return cleaned;
            };
            et.setFilters(new android.text.InputFilter[]{stripSpaces, new android.text.InputFilter.LengthFilter(8)});
            fields().addView(et, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(46)));
            checked.add(new Object[]{et, "code"});
            lastField = et;
            return et;
        }

        /** The form's alert (12px above when it has text) and its quiet status line. */
        void messages() {
            alert = hintText("", 13, p.danger);
            LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            alp.topMargin = dp(12);
            fields().addView(alert, alp);
            alert.setVisibility(View.GONE);
            alert.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_ASSERTIVE);
            status = hintText("", 13, p.muted);
            LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            slp.topMargin = dp(12);
            fields().addView(status, slp);
            status.setVisibility(View.GONE);
            status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        }

        void setAlert(String text) {
            alert.setText(text == null ? "" : text);
            alert.setVisibility(text == null || text.isEmpty() ? View.GONE : View.VISIBLE);
        }

        void setStatus(String text) {
            status.setText(text == null ? "" : text);
            status.setVisibility(text == null || text.isEmpty() ? View.GONE : View.VISIBLE);
        }

        /** The form's one filled action, 48px, 24px below the fields. */
        TextView primary(String text, Runnable action) {
            TextView b = new TextView(ctx);
            b.setText(text);
            b.setTypeface(fonts.semiBold);
            b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            b.setTextColor(p.primaryInk);
            b.setGravity(Gravity.CENTER);
            b.setBackground(UiStyle.pressedBox(ctx, p, p.primaryFill, p.primaryFill, 1f,
                    p.primaryFillPressed, p.surfaceStyle.radiusControlDp));
            b.setClickable(true);
            b.setFocusable(true);
            b.setAccessibilityDelegate(BUTTON_ROLE);
            b.setOnClickListener(v -> { if (!busy) action.run(); });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48));
            lp.topMargin = dp(24);
            form.addView(b, lp);
            buttons.add(b);
            return b;
        }

        TextView textButton(String text, int color, boolean bold, boolean underline, int padH) {
            TextView b = new TextView(ctx);
            b.setText(text);
            b.setTypeface(bold ? fonts.semiBold : fonts.regular);
            b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            b.setTextColor(color);
            b.setGravity(Gravity.CENTER);
            b.setPadding(padH, 0, padH, 0);
            if (underline) b.setPaintFlags(b.getPaintFlags() | Paint.UNDERLINE_TEXT_FLAG);
            b.setBackground(UiStyle.pressedControl(ctx, p));
            b.setClickable(true);
            b.setFocusable(true);
            b.setAccessibilityDelegate(BUTTON_ROLE);
            buttons.add(b);
            return b;
        }

        /** .signin-switch: "Already have an account? Sign in", 24px below the button. */
        void switchLine(String prompt, String label, Runnable go) {
            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER);
            TextView t = new TextView(ctx);
            t.setText(prompt);
            t.setTypeface(fonts.regular);
            t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            t.setTextColor(p.muted);
            row.addView(t);
            TextView b = textButton(label, p.accentText, true, true, dp(4));
            b.setOnClickListener(v -> { if (!busy) go.run(); });
            LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44));
            blp.leftMargin = dp(8); // A space, and the button's own 4px.
            row.addView(b, blp);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(44));
            lp.topMargin = dp(24);
            form.addView(row, lp);
        }

        /** .signin-auth-actions: Back to sign in, and Resend code at the other end. */
        TextView actions(String backLabel, Runnable goBack, Runnable resend) {
            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            TextView b = textButton(backLabel, p.foreground, false, false, dp(6));
            b.setOnClickListener(v -> { if (!busy) goBack.run(); });
            row.addView(b, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)));
            TextView r = null;
            if (resend != null) {
                row.addView(new View(ctx), new LinearLayout.LayoutParams(0, 1, 1f));
                r = textButton("Resend code", p.foreground, false, false, dp(6));
                TextView rr = r;
                r.setOnClickListener(v -> { if (!busy) resend.run(); });
                row.addView(rr, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)));
            }
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.topMargin = dp(8);
            form.addView(row, lp);
            return r;
        }

        /** fieldProblem: the first field that can't be sent, marked and focused, and what to say about it. */
        String fieldProblem() {
            for (Object[] c : checked) {
                EditText et = (EditText) c[0];
                String kind = (String) c[1];
                boolean isPassword = !"email".equals(kind) && !"code".equals(kind) && !"recoveryCode".equals(kind);
                String raw = et.getText().toString();
                String value = isPassword ? raw : "code".equals(kind) ? raw.replaceAll("\\s+", "") : raw.trim();
                String problem = null;
                if (value.isEmpty()) {
                    problem = "email".equals(kind) ? "Enter your email address."
                            : "code".equals(kind) ? "Enter the code from the email."
                            : "recoveryCode".equals(kind) ? "Enter your recovery code."
                            : "confirm".equals(kind) ? "Enter the password again to confirm it." : "Enter your password.";
                } else if ("email".equals(kind) && !android.util.Patterns.EMAIL_ADDRESS.matcher(value).matches()) {
                    problem = "Enter a valid email address, like name@example.com.";
                } else if ("code".equals(kind) && !value.matches("[0-9]{6}([0-9]{2})?")) {
                    problem = "Enter the whole code from the email, digits only.";
                } else if ("newPassword".equals(kind)) {
                    problem = UiStyle.passwordProblem(value);
                }
                if (problem != null) {
                    markInvalid(et, true);
                    et.requestFocus();
                    return problem;
                }
            }
            return null;
        }

        /** passwordMismatch: the error when the two entries differ, marking the confirmation. */
        String mismatch(EditText[] pw) {
            boolean differ = !pw[0].getText().toString().equals(pw[1].getText().toString());
            markInvalid(pw[1], differ);
            if (differ) pw[1].requestFocus();
            return differ ? "The passwords don’t match." : null;
        }

        void startResendCooldown(TextView button) {
            startResendCooldown(button, 30L);
        }

        void startResendCooldown(TextView button, long seconds) {
            if (seconds <= 0L) return;
            resendButton = button;
            resendCooldownUntil = System.currentTimeMillis() + seconds * 1000L;
            updateResendCooldown(button);
        }

        void updateResendCooldown(TextView button) {
            if (button == null || button != resendButton) return;
            long remainingMs = resendCooldownUntil - System.currentTimeMillis();
            if (remainingMs > 0) {
                long seconds = (remainingMs + 999L) / 1000L;
                button.setEnabled(false);
                button.setAlpha(.4f);
                if (!busy) button.setText("Resend code (" + seconds + "s)");
                button.postDelayed(() -> {
                    if (button.isAttachedToWindow()) updateResendCooldown(button);
                }, 1000L);
            } else {
                resendCooldownUntil = 0L;
                if (!busy) {
                    button.setEnabled(true);
                    button.setAlpha(1f);
                    button.setText("Resend code");
                }
            }
        }

        /** run: every button off and the pressed one saying it is working, until the answer comes back. */
        void run(TextView button, String working, String kind, org.json.JSONObject args,
                java.util.function.Consumer<org.json.JSONObject> then) {
            if (busy) return;
            for (Runnable hide : hidePasswords) hide.run();
            busy = true;
            CharSequence label = button.getText();
            for (TextView b : buttons) { b.setEnabled(false); b.setAlpha(.4f); }
            button.setText(working);
            setAlert(null);
            setStatus(null);
            hideKeyboard();
            View screen = host.getChildAt(0);
            listener.call(kind, args, result -> {
                if (host.getChildAt(0) != screen) return; // Another screen replaced this one.
                busy = false;
                for (TextView b : buttons) { b.setEnabled(true); b.setAlpha(1f); }
                button.setText(label);
                updateResendCooldown(resendButton);
                then.accept(result);
            });
        }

        void hideKeyboard() {
            View f = host.findFocus();
            if (f == null) return;
            android.view.inputmethod.InputMethodManager imm =
                    (android.view.inputmethod.InputMethodManager) ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.hideSoftInputFromWindow(f.getWindowToken(), 0);
        }

        /** Each screen starts with its heading focused, for TalkBack, without opening the keyboard. */
        void finish() {
            heading.post(() -> heading.sendAccessibilityEvent(android.view.accessibility.AccessibilityEvent.TYPE_VIEW_FOCUSED));
        }

        static org.json.JSONObject json(Object... kv) {
            org.json.JSONObject o = new org.json.JSONObject();
            try {
                for (int i = 0; i + 1 < kv.length; i += 2) o.put((String) kv[i], kv[i + 1]);
            } catch (org.json.JSONException ignored) { /* Keys are strings. */ }
            return o;
        }

        // ---- The screens ----

        /** Sign in, with the address carried over and a notice from the screen before. */
        void signIn(String email, String notice) {
            begin(() -> { goHome(); return true; });
            heading("Sign in");
            String effectiveNotice = (notice != null && !notice.isEmpty())
                    ? notice
                    : (fromLocalMode && hasLocalUserContent
                            ? "Your local board will be combined with your account."
                            : null);
            if (effectiveNotice != null) description(effectiveNotice);
            EditText em = email(email);
            TextView forgot = textButton("Forgot password?", p.muted, false, true, 0);
            forgot.setOnClickListener(v -> { if (!busy) forgotPassword(em.getText().toString().trim()); });
            EditText pw = password("Password", "password", forgot);
            pw.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_DONE);
            messages();
            TextView[] submit = new TextView[1];
            Runnable go = () -> {
                String problem = fieldProblem();
                setAlert(problem);
                if (problem != null) return;
                String address = em.getText().toString().trim();
                String password = pw.getText().toString();
                run(submit[0], "Signing in…", "signIn", json("email", address, "password", password), r -> {
                    if (!r.optBoolean("keepPassword")) pw.setText("");
                    if (r.optBoolean("confirmEmail")) { enterCode(address, false, password, false, true); return; }
                    if (!r.optBoolean("ok")) setAlert(r.optString("error", "Sign-in failed. Check your email and password."));
                });
            };
            submit[0] = primary("Sign in", go);
            submitOnDone(pw, go);
            switchLine("New to Noticas?", "Create account", () -> createAccount(em.getText().toString().trim()));
            finish();
        }

        void createAccount(String email) {
            begin(() -> { goHome(); return true; });
            stepLabel("Step 1 of 3");
            heading("Create account");
            EditText em = email(email);
            messages();
            TextView[] submit = new TextView[1];
            Runnable go = () -> {
                String problem = fieldProblem();
                setAlert(problem);
                if (problem != null) return;
                String address = em.getText().toString().trim();
                run(submit[0], "Sending code…", "signUp", json("email", address, "password", ""), r -> {
                    if (!r.optBoolean("ok")) { setAlert(r.optString("error", "Something went wrong. Try again.")); return; }
                    if (!r.optBoolean("signedIn")) enterCode(address, false, null);
                });
            };
            submit[0] = primary("Continue", go);
            submitOnDone(em, go);
            switchLine("Already have an account?", "Sign in", () -> signIn(em.getText().toString().trim(), null));
            finish();
        }

        void forgotPassword(String email) {
            begin(() -> { signIn(email, null); return true; });
            heading("Reset your password");
            EditText em = email(email);
            messages();
            TextView[] submit = new TextView[1];
            Runnable go = () -> {
                String problem = fieldProblem();
                setAlert(problem);
                if (problem != null) return;
                String address = em.getText().toString().trim();
                run(submit[0], "Sending code…", "step", json("type", "send_reset", "email", address), r -> {
                    if (!r.optBoolean("ok")) { setAlert(r.optString("error")); return; }
                    enterCode(address, true, null);
                });
            };
            submit[0] = primary("Send reset code", go);
            submitOnDone(em, go);
            actions("Back to sign in", () -> signIn(em.getText().toString().trim(), null), null);
            finish();
        }

        /** enterCode: the code a sign-up or a reset sent, and a way to send another. */
        void enterCode(String email, boolean recovering, String password) {
            enterCode(email, recovering, password, false, false, 0L);
        }

        void enterCode(String email, boolean recovering, String password, boolean resumed, boolean fromSignIn) {
            enterCode(email, recovering, password, resumed, fromSignIn, 0L);
        }

        void enterCode(String email, boolean recovering, String password, boolean resumed, boolean fromSignIn, long sentAt) {
            boolean isSignUpFlow = !recovering && !fromSignIn;
            // A resumed screen keeps the time its code was sent, so it still expires when the code does.
            // A redirect from sign-in (email_not_confirmed) didn't just send a fresh code.
            if (!resumed && !fromSignIn) rememberPendingCode(ctx, email, recovering);
            Runnable leave = isSignUpFlow
                    ? () -> { forgetPendingCode(ctx); createAccount(email); }
                    : () -> { forgetPendingCode(ctx); signIn(email, null); };
            begin(() -> { leave.run(); return true; });
            if (isSignUpFlow) stepLabel("Step 2 of 3");
            heading(recovering ? "Reset your password" : "Verify your email");
            description(recovering
                    ? "If an account exists for " + email + ", you’ll receive a password reset code."
                    : fromSignIn
                            ? "Your email isn’t verified yet. Enter the code sent to " + email + ", or resend a new one."
                            : "Enter the 8-digit code sent to " + email + ".");
            EditText code = code();
            messages();
            TextView[] submit = new TextView[1];
            Runnable go = () -> {
                String problem = fieldProblem();
                setAlert(problem);
                if (problem != null) return;
                org.json.JSONObject step = json("type", recovering ? "verify_recovery" : "verify_signup",
                        "email", email, "code", code.getText().toString().replaceAll("\\s+", ""));
                if (password != null) {
                    try { step.put("password", password); } catch (org.json.JSONException ignored) { /* A string. */ }
                }
                run(submit[0], "Verifying…", "step", step, r -> {
                    if (!r.optBoolean("ok")) {
                        org.json.JSONObject session = r.optJSONObject("session");
                        if (!recovering && session != null) {
                            // The OTP was already consumed; keep the live session and let the user finish on firstPassword.
                            forgetPendingCode(ctx);
                            firstPassword(session, email, r.optString("error", "Couldn’t finish creating your account. Check your connection and try again."), isSignUpFlow);
                            return;
                        }
                        setAlert(r.optString("error"));
                        return;
                    }
                    // The code is used up either way, so coming back can't return to this screen.
                    forgetPendingCode(ctx);
                    if (r.optBoolean("signedIn")) return;
                    if (r.has("notice")) { signIn(email, r.optString("notice")); return; }
                    org.json.JSONObject session = r.optJSONObject("session");
                    if (session == null) { setAlert("Something went wrong. Try again."); return; }
                    if (recovering && r.optBoolean("hasPasswordKey")) {
                        choosePassword(session, email, r.optBoolean("trustedDevice"), r.optBoolean("hasRecovery", true));
                    }
                    else if (!recovering) emailVerified(session, email, isSignUpFlow);
                    else firstPassword(session, email, null, false);
                });
            };
            submit[0] = primary("Verify code", go);
            submitOnDone(code, go);
            // Auto-submit once 8 digits are entered or pasted (without looping on the same rejected code).
            final String[] lastAutoSubmitted = {""};
            code.addTextChangedListener(new android.text.TextWatcher() {
                @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
                @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
                @Override public void afterTextChanged(android.text.Editable s) {
                    String digits = s.toString().replaceAll("\\s+", "");
                    if (digits.matches("[0-9]{8}") && !digits.equals(lastAutoSubmitted[0]) && !busy) {
                        lastAutoSubmitted[0] = digits;
                        go.run();
                    } else if (digits.length() < 8) {
                        lastAutoSubmitted[0] = "";
                    }
                }
            });
            TextView[] resend = new TextView[1];
            resend[0] = actions(isSignUpFlow ? "Change email" : "Back to sign in", leave, () -> {
                if (resendCooldownUntil > System.currentTimeMillis()) return;
                run(resend[0], "Sending code…", "step",
                        json("type", recovering ? "send_reset" : "resend_signup", "email", email), r -> {
                            if (!r.optBoolean("ok")) setAlert(r.optString("error"));
                            else {
                                setStatus(CODE_RESENT);
                                rememberPendingCode(ctx, email, recovering);
                                startResendCooldown(resend[0]);
                            }
                        });
            });
            if (!fromSignIn) {
                long cooldown = resumed
                        ? Math.max(0L, (sentAt + 30_000L - System.currentTimeMillis() + 999L) / 1000L)
                        : 30L;
                if (cooldown > 0L) startResendCooldown(resend[0], cooldown);
            }
            if (isSignUpFlow) {
                TextView note = hintText("Check your spam folder if it doesn’t arrive. If you already have an account, no code is sent — sign in or reset your password instead.", 12, p.muted);
                LinearLayout.LayoutParams nlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                nlp.topMargin = dp(16);
                form.addView(note, nlp);
            }
            finish();
        }

        /** Leaves a screen that holds a verified code's session, signing that session out. */
        Runnable leaving(org.json.JSONObject session, String email) {
            return () -> {
                listener.call("step", json("type", "discard", "session", session), r -> {});
                signIn(email, null);
            };
        }

        /** Centered animated checkmark confirmation shared by email verification and account deletion. */
        LinearLayout showConfirmed(String title, String detailText, long detailDelayMs) {
            LinearLayout box = new LinearLayout(ctx);
            box.setOrientation(LinearLayout.VERTICAL);
            box.setGravity(Gravity.CENTER_HORIZONTAL);
            box.setPadding(0, dp(40), 0, dp(32));

            NoticasIcons.IconView mark = new NoticasIcons.IconView(ctx, "check", 26f, p.background);
            mark.setBackground(UiStyle.controlBox(ctx, p, p.success, 0, 0f));
            LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(dp(52), dp(52));
            mlp.bottomMargin = dp(20);
            box.addView(mark, mlp);

            heading = new TextView(ctx);
            heading.setText(title);
            heading.setTypeface(fonts.bold);
            heading.setTextSize(TypedValue.COMPLEX_UNIT_SP, 26);
            heading.setTextColor(p.foreground);
            heading.setGravity(Gravity.CENTER);
            heading.setIncludeFontPadding(false);
            heading.setFocusable(true);
            LinearLayout.LayoutParams hlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            hlp.bottomMargin = dp(8);
            box.addView(heading, hlp);

            TextView detail = hintText(detailText, 13, p.muted);
            detail.setGravity(Gravity.CENTER);
            box.addView(detail, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            form.addView(box, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

            mark.setAlpha(0f);
            mark.setScaleX(0.6f);
            mark.setScaleY(0.6f);
            mark.animate().alpha(1f).scaleX(1.1f).scaleY(1.1f).setDuration(260L).setInterpolator(UiStyle.EASE)
                    .withEndAction(() -> mark.animate().scaleX(1f).scaleY(1f).setDuration(180L).setInterpolator(UiStyle.EASE).start())
                    .start();
            heading.setAlpha(0f);
            heading.setTranslationY(dp(8));
            heading.animate().alpha(1f).translationY(0f).setStartDelay(100L).setDuration(300L).setInterpolator(UiStyle.EASE).start();
            detail.setAlpha(0f);
            detail.setTranslationY(dp(8));
            detail.animate().alpha(1f).translationY(0f).setStartDelay(detailDelayMs).setDuration(300L).setInterpolator(UiStyle.EASE).start();

            finish();
            return box;
        }

        /** Brief animated confirmation after a sign-up code is accepted, before moving to password creation. */
        void emailVerified(org.json.JSONObject session, String email, boolean fromSignUp) {
            final boolean[] discarded = {false};
            Runnable discard = () -> {
                if (discarded[0]) return;
                discarded[0] = true;
                listener.call("step", json("type", "discard", "session", session), r -> {});
            };
            begin(() -> { discard.run(); signIn(email, null); return true; });
            View screen = host.getChildAt(0);
            LinearLayout box = showConfirmed("Email verified", email, 140L);
            box.postDelayed(() -> {
                if (host.getChildAt(0) != screen) {
                    discard.run();
                    return;
                }
                firstPassword(session, email, null, fromSignUp);
            }, 1200L);
        }

        /** firstPassword: a verified sign-up that has no password yet. */
        void firstPassword(org.json.JSONObject session, String email, String error, boolean fromSignUp) {
            Runnable leave = leaving(session, email);
            begin(() -> { leave.run(); return true; });
            if (fromSignUp) stepLabel("Step 3 of 3");
            heading("Choose your password");
            EditText[] pw = newPasswords("Password");
            messages();
            setAlert(error);
            TextView[] submit = new TextView[1];
            Runnable go = () -> {
                String problem = fieldProblem();
                if (problem == null) problem = mismatch(pw);
                setAlert(problem);
                if (problem != null) return;
                run(submit[0], "Creating account…", "step", json("type", "first_password", "session", session,
                        "email", email, "password", pw[0].getText().toString()), r -> {
                    if (!r.optBoolean("ok")) { setAlert(r.optString("error")); return; }
                    if (!r.optBoolean("signedIn")) signIn(email, r.optString("notice", null));
                });
            };
            submit[0] = primary("Create account", go);
            submitOnDone(pw[1], go);
            actions("Back to sign in", leave, null);
            finish();
        }

        /** choosePassword: a new password after a reset code, keeping the notes with this device's key or the recovery code. */
        void choosePassword(org.json.JSONObject session, String email, boolean trusted, boolean hasRecovery) {
            Runnable leave = leaving(session, email);
            begin(() -> { leave.run(); return true; });
            heading(trusted || hasRecovery ? "New password" : "No recovery code set up");
            description(trusted
                    ? "This device can recover your tasks and notes when you reset your password."
                    : hasRecovery
                        ? "Your tasks and notes are encrypted, so this device needs your recovery code to unlock them with your new password."
                        : "Your tasks and notes are encrypted, and this account doesn’t have a recovery code set up.");
            if (trusted || hasRecovery) {
                EditText code = null;
                if (!trusted) {
                    addLabel("Recovery code");
                    code = input(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
                    code.setAutofillHints((String[]) null);
                    code.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
                    fields().addView(code, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(46)));
                    checked.add(new Object[]{code, "recoveryCode"});
                    lastField = code;
                }
                EditText[] pw = newPasswords("New password");
                messages();
                TextView[] submit = new TextView[1];
                final EditText codeRef = code;
                Runnable go = () -> {
                    String problem = fieldProblem();
                    if (problem == null) problem = mismatch(pw);
                    setAlert(problem);
                    if (problem != null) return;
                    run(submit[0], "Saving password…", "step", json("type", "reset_password", "session", session,
                            "email", email, "password", pw[0].getText().toString(),
                            "recoveryCode", codeRef != null ? codeRef.getText().toString().trim() : ""), r -> {
                        if (!r.optBoolean("ok")) { setAlert(r.optString("error")); return; }
                        signIn(r.optString("email", email), r.optString("notice"));
                    });
                };
                submit[0] = primary("Save new password", go);
                submitOnDone(pw[1], go);
            } else {
                messages();
            }
            actions("Back to sign in", leave, null);
            if (!trusted) {
                LinearLayout fallback = new LinearLayout(ctx);
                fallback.setOrientation(LinearLayout.VERTICAL);
                fallback.setPadding(0, dp(20), 0, 0);
                fallback.setBackground(topRule(p.line));
                if (hasRecovery) {
                    TextView title = new TextView(ctx);
                    title.setText("Don’t have your recovery code?");
                    title.setTypeface(fonts.semiBold);
                    title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                    title.setTextColor(p.foreground);
                    LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    tlp.bottomMargin = dp(4);
                    fallback.addView(title, tlp);
                }
                TextView detail = hintText("Reset your password on a device where you can already open Noticas, or delete your account and start over.", 13, p.muted);
                LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                dlp.bottomMargin = dp(8);
                fallback.addView(detail, dlp);
                TextView startOver = textButton("Delete account and start over", p.foreground, false, false, 0);
                fallback.addView(startOver, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)));
                startOver.setOnClickListener(v -> run(startOver, "Please wait…", "step",
                        json("type", "shared_stake", "session", session), r -> startOver(session, email, r.optJSONObject("stake"))));
                LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                flp.topMargin = dp(24);
                form.addView(fallback, flp);
            }
            finish();
        }

        /** Brief animated confirmation after an account is deleted, before returning to the landing page. */
        void accountDeleted() {
            begin(() -> { showLanding.run(); return true; });
            View screen = host.getChildAt(0);
            LinearLayout box = showConfirmed("Account deleted",
                    "Your account, tasks and notes have been permanently deleted. Thanks for using Noticas.", 180L);
            box.postDelayed(() -> {
                if (host.getChildAt(0) != screen) return;
                showLanding.run();
            }, 2800L);
        }

        /** The start-over screen: what deleting the account takes with it, as the server counts it. */
        void startOver(org.json.JSONObject session, String email, org.json.JSONObject stake) {
            Runnable leave = leaving(session, email);
            begin(() -> { leave.run(); return true; });
            heading("Delete account?");
            description("Your account, tasks and notes will be permanently deleted.");
            java.util.List<String> lines = new java.util.ArrayList<>();
            if (stake == null) {
                lines.add("Any lists and categories you share with others will be deleted for everyone on them, and you will be taken off those others share with you.");
            } else {
                int owned = stake.optInt("owned_lists"), people = stake.optInt("owned_people"), joined = stake.optInt("joined_lists");
                int cats = stake.optInt("owned_categories"), catPeople = stake.optInt("category_people"), joinedCats = stake.optInt("joined_categories");
                if (owned > 0) lines.add((owned == 1 ? "The list you share" : "The " + owned + " lists you share") + " will be deleted"
                        + (people == 0 ? "." : " for everyone on " + (owned == 1 ? "it" : "them") + ": "
                        + (people == 1 ? "1 person" : people + " people") + ", who keep no copy."));
                if (owned > 0 && people > 0) lines.add("Nobody can be asked to take them over from here. To do that, go back and reset your password with your recovery code, or reset it on a device that can still open your tasks and notes, then ask from Delete account in Settings.");
                if (joined > 0) lines.add(joined == 1 ? "You will be taken off the list someone else shares with you."
                        : "You will be taken off the " + joined + " lists other people share with you.");
                if (cats > 0) lines.add((cats == 1 ? "The category you share" : "The " + cats + " categories you share") + " will be deleted with "
                        + (cats == 1 ? "its" : "their") + " lists" + (catPeople == 0 ? "." : " for everyone in " + (cats == 1 ? "it" : "them") + ": "
                        + (catPeople == 1 ? "1 person, who keeps no copy" : catPeople + " people, who keep no copy") + "."));
                if (joinedCats > 0) lines.add(joinedCats == 1 ? "You will be taken out of the category someone else shares with you."
                        : "You will be taken out of the " + joinedCats + " categories other people share with you.");
            }
            for (String line : lines) {
                TextView t = hintText(line, 13, p.danger);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                lp.topMargin = fields == null ? 0 : dp(8);
                lp.bottomMargin = dp(8);
                fields().addView(t, lp);
            }
            messages();
            TextView[] submit = new TextView[1];
            submit[0] = primary("Delete account", () -> run(submit[0], "Please wait…", "step",
                    json("type", "start_over", "session", session, "email", email), r -> {
                        if (!r.optBoolean("ok")) { setAlert(r.optString("error")); return; }
                        accountDeleted();
                    }));
            submit[0].setBackground(UiStyle.controlBox(ctx, p, p.danger, p.danger, 0f));
            submit[0].setTextColor(p.background);
            actions("Back to sign in", leave, null);
            finish();
        }

        void submitOnDone(EditText et, Runnable go) {
            UiStyle.submitOnDone(et, () -> { if (!busy) go.run(); });
        }

        static android.graphics.drawable.Drawable topRule(int color) {
            return UiStyle.edgeRule(null, color, 1, Gravity.TOP);
        }
    }
}
