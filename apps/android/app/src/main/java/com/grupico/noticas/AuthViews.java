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
        void onSignIn(String email, String password, DoneCallback done);
        void onSignUp(String email, String password, DoneCallback done);
        void onRecover(String email, String code, String newPassword, DoneCallback done);
        void onOpenAppearance();
        default void onOpenAbout() {}
    }

    private AuthViews() {}

    static View build(Context ctx, ThemePalette palette, UiStyle.Fonts fonts, Listener listener) {
        FrameLayout host = new FrameLayout(ctx);
        host.setBackgroundColor(palette.surface);

        final Runnable[] showLanding = new Runnable[1];
        final java.util.function.IntConsumer[] showAuthForm = new java.util.function.IntConsumer[1];

        showLanding[0] = () -> {
            host.removeAllViews();
            host.addView(buildLanding(ctx, palette, fonts,
                    () -> showAuthForm[0].accept(1),
                    () -> showAuthForm[0].accept(0),
                    listener::onOpenAppearance, listener::onOpenAbout),
                    new FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        };

        showAuthForm[0] = initialMode -> {
            host.removeAllViews();
            host.addView(buildAuthForm(ctx, palette, fonts, initialMode, showLanding[0], listener),
                    new FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        };

        showLanding[0].run();
        return host;
    }

    private static View buildLanding(
            Context ctx, ThemePalette palette, UiStyle.Fonts fonts,
            Runnable onCreateAccount, Runnable onSignIn, Runnable onAppearance, Runnable onAbout) {
        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setBackgroundColor(palette.surface);
        // .signin-page.signin-landing: clamp(16px, 5vw, 24px) around (21.4px on a phone), 16px below.
        float density = ctx.getResources().getDisplayMetrics().density;
        float widthDp = ctx.getResources().getDisplayMetrics().widthPixels / density;
        int pad = Math.round(Math.max(16f, Math.min(24f, widthDp * .05f)) * density);
        root.setPadding(pad, pad, pad, UiStyle.dp(ctx, 16));

        // Centered brand hero
        LinearLayout hero = new LinearLayout(ctx);
        hero.setOrientation(LinearLayout.VERTICAL);
        hero.setGravity(Gravity.CENTER);

        View mark = NoticasIcons.brandMarkView(ctx, 72);
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 72), UiStyle.dp(ctx, 72));
        mlp.bottomMargin = UiStyle.dp(ctx, 20);
        hero.addView(mark, mlp);

        TextView title = new TextView(ctx);
        title.setText("Noticas");
        title.setTypeface(fonts.bold);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 36);
        title.setTextColor(palette.foreground);
        title.setGravity(Gravity.CENTER);
        title.setIncludeFontPadding(false);
        title.setLineHeight(Math.round(39.6f * density));
        // One line takes the web's 39.6px line box; Android leaves line height off a last line.
        title.setMinHeight(Math.round(39.6f * density));
        hero.addView(title, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, Math.round(39.6f * density)));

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
        tagline.setLineHeight(Math.round(23.8f * density));
        tagline.setMinHeight(Math.round(23.8f * density));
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
        createBtn.setBackground(UiStyle.sharpBox(palette.primaryFill, palette.primaryFill, UiStyle.dp(ctx, 1)));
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
        signInBtn.setBackground(UiStyle.sharpBox(0x00000000, palette.fieldLine, UiStyle.dp(ctx, 1)));
        signInBtn.setStateListAnimator(null);
        signInBtn.setElevation(0f);
        signInBtn.setOnClickListener(v -> onSignIn.run());
        actions.addView(signInBtn, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 52)));

        root.addView(actions, actionsLp(maxW, UiStyle.dp(ctx, 40)));

        // .signin-footer: "© year Grupico", Appearance and About, 16px apart, 16px below the buttons.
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
            final Runnable run = actionsFor[k];
            link.setOnClickListener(v -> run.run());
            LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 44));
            llp.leftMargin = UiStyle.dp(ctx, 16);
            footer.addView(link, llp);
        }
        LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(maxW, ViewGroup.LayoutParams.WRAP_CONTENT);
        flp.topMargin = UiStyle.dp(ctx, 16);
        root.addView(footer, flp);
        return root;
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

    private static View buildAuthForm(
            Context ctx, ThemePalette palette, UiStyle.Fonts fonts,
            int initialMode, Runnable onBackToLanding, Listener listener) {
        ScrollView scroll = new ScrollView(ctx);
        scroll.setBackgroundColor(palette.surface);
        scroll.setFillViewport(true);

        LinearLayout outer = new LinearLayout(ctx);
        outer.setOrientation(LinearLayout.VERTICAL);
        outer.setGravity(Gravity.CENTER_HORIZONTAL);
        int pad = UiStyle.dp(ctx, 20);
        outer.setPadding(pad, UiStyle.dp(ctx, 16), pad, UiStyle.dp(ctx, 32));
        scroll.addView(outer, new ScrollView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        int colW = Math.min(ctx.getResources().getDisplayMetrics().widthPixels - 2 * pad, UiStyle.dp(ctx, 360));
        LinearLayout col = new LinearLayout(ctx);
        col.setOrientation(LinearLayout.VERTICAL);
        outer.addView(col, new LinearLayout.LayoutParams(colW, ViewGroup.LayoutParams.WRAP_CONTENT));

        // Top-left brand home button (.signin-home)
        LinearLayout homeBtn = new LinearLayout(ctx);
        homeBtn.setOrientation(LinearLayout.HORIZONTAL);
        homeBtn.setGravity(Gravity.CENTER_VERTICAL);
        homeBtn.setMinimumHeight(UiStyle.dp(ctx, 44));
        homeBtn.setPadding(0, UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 6));
        homeBtn.setOnClickListener(v -> onBackToLanding.run());

        View smallMark = NoticasIcons.brandMarkView(ctx, 24);
        LinearLayout.LayoutParams smlp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 24));
        smlp.rightMargin = UiStyle.dp(ctx, 8);
        homeBtn.addView(smallMark, smlp);

        TextView brandTxt = new TextView(ctx);
        brandTxt.setText("Noticas");
        brandTxt.setTypeface(fonts.semiBold);
        brandTxt.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        brandTxt.setTextColor(palette.foreground);
        homeBtn.addView(brandTxt);

        LinearLayout.LayoutParams hlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        hlp.bottomMargin = UiStyle.dp(ctx, 28);
        col.addView(homeBtn, hlp);

        TextView heading = new TextView(ctx);
        heading.setTypeface(fonts.bold);
        heading.setTextSize(TypedValue.COMPLEX_UNIT_SP, 26);
        heading.setTextColor(palette.foreground);
        col.addView(heading);

        TextView hint = new TextView(ctx);
        hint.setTypeface(fonts.regular);
        hint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        hint.setLineSpacing(UiStyle.dp(ctx, 3), 1f);
        hint.setTextColor(palette.muted);
        hint.setPadding(0, UiStyle.dp(ctx, 8), 0, 0);
        col.addView(hint);

        // Email field
        TextView emailLabel = fieldLabel(ctx, palette, fonts, "Email");
        LinearLayout.LayoutParams ellp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ellp.topMargin = UiStyle.dp(ctx, 24);
        ellp.bottomMargin = UiStyle.dp(ctx, 8);
        col.addView(emailLabel, ellp);

        EditText email = sharpInput(ctx, palette, fonts, "you@example.com",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        col.addView(email, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 46)));

        // Recovery code field (mode 2 only)
        TextView recLabel = fieldLabel(ctx, palette, fonts, "Recovery code");
        LinearLayout.LayoutParams rllp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rllp.topMargin = UiStyle.dp(ctx, 24);
        rllp.bottomMargin = UiStyle.dp(ctx, 8);
        col.addView(recLabel, rllp);

        EditText recoveryCode = sharpInput(ctx, palette, fonts, "noticas-recovery-v1:...",
                InputType.TYPE_CLASS_TEXT);
        col.addView(recoveryCode, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 46)));

        // Password label row + recovery link
        LinearLayout pwHeader = new LinearLayout(ctx);
        pwHeader.setOrientation(LinearLayout.HORIZONTAL);
        pwHeader.setGravity(Gravity.CENTER_VERTICAL);
        TextView pwLabel = fieldLabel(ctx, palette, fonts, "Password");
        pwHeader.addView(pwLabel, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        TextView recoverLink = new TextView(ctx);
        recoverLink.setText("Use recovery code");
        recoverLink.setTypeface(fonts.regular);
        recoverLink.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        recoverLink.setTextColor(palette.muted);
        recoverLink.setPaintFlags(recoverLink.getPaintFlags() | Paint.UNDERLINE_TEXT_FLAG);
        recoverLink.setPadding(UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8));
        pwHeader.addView(recoverLink);

        LinearLayout.LayoutParams pwhlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        pwhlp.topMargin = UiStyle.dp(ctx, 24);
        pwhlp.bottomMargin = UiStyle.dp(ctx, 4);
        col.addView(pwHeader, pwhlp);

        // Password field with eye toggle
        FrameLayout pwBox = new FrameLayout(ctx);
        EditText password = sharpInput(ctx, palette, fonts, "",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        password.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 10));
        pwBox.addView(password, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 46)));

        final boolean[] pwVisible = {false};
        NoticasIcons.IconView eyeBtn = new NoticasIcons.IconView(ctx, "eye", 20f, palette.muted);
        eyeBtn.setContentDescription("Show password");
        eyeBtn.setOnClickListener(v -> {
            pwVisible[0] = !pwVisible[0];
            int sel = password.getSelectionEnd();
            password.setInputType(pwVisible[0]
                    ? (InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD)
                    : (InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD));
            password.setTypeface(fonts.regular);
            if (sel >= 0) password.setSelection(Math.min(sel, password.getText().length()));
            eyeBtn.setIcon(pwVisible[0] ? "eye-off" : "eye");
        });
        FrameLayout.LayoutParams elp = new FrameLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44));
        elp.gravity = Gravity.END | Gravity.CENTER_VERTICAL;
        elp.rightMargin = UiStyle.dp(ctx, 2);
        pwBox.addView(eyeBtn, elp);
        col.addView(pwBox, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 46)));

        // A new password's live length hint (.signin-hint.password-length), not shown for signing in.
        TextView lengthHint = new TextView(ctx);
        lengthHint.setTypeface(fonts.regular);
        lengthHint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        lengthHint.setPadding(0, UiStyle.dp(ctx, 8), 0, 0);
        col.addView(lengthHint);
        UiStyle.bindPasswordHint(password, lengthHint, palette);

        // Inline error message
        TextView status = new TextView(ctx);
        status.setTypeface(fonts.regular);
        status.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        status.setLineSpacing(UiStyle.dp(ctx, 3), 1f);
        status.setTextColor(palette.danger);
        status.setPadding(0, UiStyle.dp(ctx, 12), 0, 0);
        status.setVisibility(View.GONE);
        col.addView(status);

        // Primary submit button (48dp sharp filled)
        Button primary = new Button(ctx);
        primary.setTypeface(fonts.semiBold);
        primary.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        primary.setAllCaps(false);
        primary.setTextColor(palette.primaryInk);
        primary.setBackground(UiStyle.sharpBox(palette.primaryFill, palette.primaryFill, UiStyle.dp(ctx, 1)));
        primary.setStateListAnimator(null);
        primary.setElevation(0f);
        LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 48));
        plp.topMargin = UiStyle.dp(ctx, 24);
        col.addView(primary, plp);

        // Bottom switch line
        TextView switchMode = new TextView(ctx);
        switchMode.setTypeface(fonts.semiBold);
        switchMode.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        switchMode.setTextColor(palette.accentText);
        switchMode.setPaintFlags(switchMode.getPaintFlags() | Paint.UNDERLINE_TEXT_FLAG);
        switchMode.setGravity(Gravity.CENTER);
        switchMode.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12));
        col.addView(switchMode, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        final int[] mode = {initialMode}; // 0=signIn, 1=signUp, 2=recover
        Runnable syncMode = () -> {
            status.setVisibility(View.GONE);
            if (mode[0] == 0) {
                heading.setText("Sign in");
                hint.setVisibility(View.GONE);
                recLabel.setVisibility(View.GONE);
                recoveryCode.setVisibility(View.GONE);
                pwLabel.setText("Password");
                lengthHint.setVisibility(View.GONE);
                recoverLink.setVisibility(View.VISIBLE);
                primary.setText("Sign in");
                switchMode.setText("New to Noticas? Create account");
            } else if (mode[0] == 1) {
                heading.setText("Create account");
                hint.setText("Your password encrypts your tasks and notes, so not even Noticas can read them.");
                hint.setVisibility(View.VISIBLE);
                recLabel.setVisibility(View.GONE);
                recoveryCode.setVisibility(View.GONE);
                pwLabel.setText("Password");
                lengthHint.setVisibility(View.VISIBLE);
                recoverLink.setVisibility(View.GONE);
                primary.setText("Create account");
                switchMode.setText("Already have an account? Sign in");
            } else {
                heading.setText("Recover account");
                hint.setText("Enter your saved recovery code and choose a new password.");
                hint.setVisibility(View.VISIBLE);
                recLabel.setVisibility(View.VISIBLE);
                recoveryCode.setVisibility(View.VISIBLE);
                pwLabel.setText("New password");
                lengthHint.setVisibility(View.VISIBLE);
                recoverLink.setVisibility(View.GONE);
                primary.setText("Recover account");
                switchMode.setText("Back to sign in");
            }
        };
        syncMode.run();

        switchMode.setOnClickListener(v -> {
            mode[0] = (mode[0] == 0) ? 1 : 0;
            syncMode.run();
        });
        recoverLink.setOnClickListener(v -> {
            mode[0] = 2;
            syncMode.run();
        });

        primary.setOnClickListener(v -> {
            String em = email.getText().toString().trim();
            String pw = password.getText().toString();
            if (em.isEmpty() || pw.isEmpty()) {
                status.setText("Enter your email and password.");
                status.setVisibility(View.VISIBLE);
                return;
            }
            String short_ = mode[0] != 0 ? UiStyle.passwordProblem(pw) : null;
            if (short_ != null) {
                status.setText(short_);
                status.setVisibility(View.VISIBLE);
                return;
            }
            status.setVisibility(View.GONE);
            primary.setEnabled(false);
            primary.setAlpha(0.45f);
            primary.setText(mode[0] == 0 ? "Signing in…" : mode[0] == 1 ? "Creating account…" : "Recovering…");
            DoneCallback done = errorMessage -> {
                primary.setEnabled(true);
                primary.setAlpha(1f);
                if (mode[0] == 0) primary.setText("Sign in");
                else if (mode[0] == 1) primary.setText("Create account");
                else primary.setText("Recover account");
                if (errorMessage != null && !errorMessage.isEmpty()) {
                    status.setText(errorMessage);
                    status.setVisibility(View.VISIBLE);
                }
            };
            if (mode[0] == 0) {
                listener.onSignIn(em, pw, done);
            } else if (mode[0] == 1) {
                listener.onSignUp(em, pw, done);
            } else {
                listener.onRecover(em, recoveryCode.getText().toString().trim(), pw, done);
            }
        });

        return scroll;
    }

    private static TextView fieldLabel(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTypeface(fonts.semiBold);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTextColor(p.foreground);
        return tv;
    }

    private static EditText sharpInput(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, String hint, int inputType) {
        EditText et = new EditText(ctx);
        et.setHint(hint);
        et.setHintTextColor(p.subtle);
        et.setTextColor(p.foreground);
        et.setTypeface(fonts.regular);
        et.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        et.setInputType(inputType);
        et.setSingleLine(true);
        et.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10));
        et.setBackground(UiStyle.sharpBox(0x00000000, p.fieldLine, UiStyle.dp(ctx, 1)));
        return et;
    }
}
