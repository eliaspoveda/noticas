package com.grupico.noticas;

import android.content.Context;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * Native sign-in / create-account / recovery-code view for the `personal` flavor when logged out.
 */
final class AuthViews {
    interface DoneCallback {
        void onDone(String errorMessage);
    }

    interface Listener {
        void onSignIn(String email, String password, DoneCallback done);
        void onSignUp(String email, String password, DoneCallback done);
        void onRecover(String email, String code, String newPassword, DoneCallback done);
    }

    private AuthViews() {}

    static View build(Context ctx, ThemePalette palette, Typeface mono, Listener listener) {
        int dp = Math.round(ctx.getResources().getDisplayMetrics().density);
        ScrollView scroll = new ScrollView(ctx);
        scroll.setBackgroundColor(palette.background);
        scroll.setFillViewport(true);

        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_VERTICAL);
        root.setPadding(24 * dp, 48 * dp, 24 * dp, 48 * dp);
        scroll.addView(root, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT, ScrollView.LayoutParams.WRAP_CONTENT));

        TextView brand = new TextView(ctx);
        brand.setText("Noticas");
        brand.setTypeface(mono, Typeface.BOLD);
        brand.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28);
        brand.setTextColor(palette.foreground);
        root.addView(brand);

        TextView sub = new TextView(ctx);
        sub.setText("End-to-end encrypted tasks & notes");
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        sub.setTextColor(palette.muted);
        sub.setPadding(0, 4 * dp, 0, 24 * dp);
        root.addView(sub);

        EditText email = styledInput(ctx, palette, dp, "Email",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        root.addView(email, marginParams(dp, 12));

        EditText password = styledInput(ctx, palette, dp, "Password",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        root.addView(password, marginParams(dp, 12));

        EditText recoveryCode = styledInput(ctx, palette, dp, "Recovery code (noticas-recovery-v1:...)",
                InputType.TYPE_CLASS_TEXT);
        recoveryCode.setVisibility(View.GONE);
        root.addView(recoveryCode, marginParams(dp, 12));

        TextView status = new TextView(ctx);
        status.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        status.setTextColor(palette.danger);
        status.setPadding(0, 0, 0, 12 * dp);
        status.setVisibility(View.GONE);
        root.addView(status);

        Button primary = new Button(ctx);
        primary.setText("Sign in");
        primary.setTextColor(palette.dark ? 0xFF0a0b0c : 0xFFffffff);
        primary.setAllCaps(false);
        GradientDrawable btnBg = new GradientDrawable();
        btnBg.setColor(palette.accent);
        btnBg.setCornerRadius(10 * dp);
        primary.setBackground(btnBg);
        root.addView(primary, marginParams(dp, 12));

        LinearLayout toggles = new LinearLayout(ctx);
        toggles.setOrientation(LinearLayout.HORIZONTAL);
        toggles.setGravity(Gravity.CENTER);
        root.addView(toggles);

        TextView switchMode = new TextView(ctx);
        switchMode.setText("Create account");
        switchMode.setTextColor(palette.accentText);
        switchMode.setPadding(12 * dp, 12 * dp, 12 * dp, 12 * dp);
        toggles.addView(switchMode);

        TextView recoverMode = new TextView(ctx);
        recoverMode.setText("Use recovery code");
        recoverMode.setTextColor(palette.muted);
        recoverMode.setPadding(12 * dp, 12 * dp, 12 * dp, 12 * dp);
        toggles.addView(recoverMode);

        final int[] mode = {0}; // 0=signIn, 1=signUp, 2=recover
        Runnable syncMode = () -> {
            status.setVisibility(View.GONE);
            if (mode[0] == 0) {
                primary.setText("Sign in");
                password.setHint("Password");
                recoveryCode.setVisibility(View.GONE);
                switchMode.setText("Create account");
            } else if (mode[0] == 1) {
                primary.setText("Create account");
                password.setHint("New password (8+ chars)");
                recoveryCode.setVisibility(View.GONE);
                switchMode.setText("Have an account? Sign in");
            } else {
                primary.setText("Recover account");
                password.setHint("New password (8+ chars)");
                recoveryCode.setVisibility(View.VISIBLE);
                switchMode.setText("Back to sign in");
            }
        };

        switchMode.setOnClickListener(v -> {
            mode[0] = (mode[0] == 0) ? 1 : 0;
            syncMode.run();
        });
        recoverMode.setOnClickListener(v -> {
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
            status.setVisibility(View.GONE);
            primary.setEnabled(false);
            primary.setText(mode[0] == 0 ? "Signing in…" : mode[0] == 1 ? "Creating account…" : "Recovering…");
            DoneCallback done = errorMessage -> {
                primary.setEnabled(true);
                if (mode[0] == 0) {
                    primary.setText("Sign in");
                } else if (mode[0] == 1) {
                    primary.setText("Create account");
                } else {
                    primary.setText("Recover account");
                }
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

    private static EditText styledInput(Context ctx, ThemePalette p, int dp, String hint, int inputType) {
        EditText et = new EditText(ctx);
        et.setHint(hint);
        et.setHintTextColor(p.muted);
        et.setTextColor(p.foreground);
        et.setInputType(inputType);
        et.setSingleLine(true);
        et.setPadding(14 * dp, 12 * dp, 14 * dp, 12 * dp);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(p.card);
        bg.setCornerRadius(10 * dp);
        bg.setStroke(dp, p.muted & 0x44FFFFFF);
        et.setBackground(bg);
        return et;
    }

    private static LinearLayout.LayoutParams marginParams(int dp, int bottomDp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = bottomDp * dp;
        return lp;
    }
}
