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
import static com.grupico.noticas.CategoryAndListManagerScreens.*;

final class AccountSettingsScreens {
    private AccountSettingsScreens() {}

    // Whether the account has a recovery code, as last read (null before the first answer).
    static Boolean recoveryCodeSetUp;
    // An email change whose codes are confirmed but whose sign-in details weren't saved (emailChangeUnfinished).
    static boolean emailChangeUnfinished;

    static View buildLocalAccountPage(
            Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = host.fonts();
        LinearLayout shell = buildSettingsPageShell(ctx, host, "Account", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        ScrollView scroll = new ScrollView(ctx);
        LinearLayout body = settingsBody(ctx);
        scroll.addView(body);

        TextView detail = new TextView(ctx);
        detail.setText("Your tasks, notes and pictures are saved only on this device. Uninstalling the app or clearing app data will remove them, so export a backup or create an account to keep them safe.");
        detail.setTypeface(fonts.regular);
        detail.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        UiStyle.cssLines(detail, 13 * 1.45f);
        detail.setTextColor(p.muted);
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        dlp.bottomMargin = UiStyle.dp(ctx, 12);
        body.addView(detail, dlp);

        body.addView(settingsRow(ctx, p, fonts, "Create account", null, true, () -> {
            dlg.dismiss();
            host.openAuthFromLocal("create");
        }));
        body.addView(settingsRow(ctx, p, fonts, "Sign in", null, true, () -> {
            dlg.dismiss();
            host.openAuthFromLocal("sign-in");
        }));
        settingsBreak(ctx, p, body);
        LinearLayout deleteRow = settingsRow(ctx, p, fonts, "Delete local data", null, false, () ->
                UiStyle.showDiscardDialog(
                        ctx,
                        p,
                        fonts,
                        "Delete local data?",
                        "Everything saved on this device, including pictures and recently deleted items, will be permanently removed.",
                        "Cancel",
                        "Delete local data",
                        () -> {
                            dlg.dismiss();
                            host.requestDeleteLocalData();
                        }));
        ((TextView) deleteRow.getChildAt(0)).setTextColor(p.danger);
        body.addView(deleteRow);

        shell.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return shell;
    }

    static View buildAccountPage(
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
        String status = host.syncStatus();
        String syncErr = host.syncError();
        boolean hasConflict = "conflict".equals(status) && host.hasSyncConflict();
        boolean hasErr = syncErr != null && !syncErr.isEmpty();
        String syncLabel = hasErr ? "Sync paused"
                : hasConflict ? "Needs review"
                : "offline".equals(status) ? "Offline"
                : "unavailable".equals(status) ? "Server unavailable"
                : host.hasPendingSync() ? "Waiting to sync"
                : "In sync";
        TextView syncValue = settingsValue(ctx, p, fonts, syncLabel);
        if (hasErr || hasConflict) syncValue.setTextColor(p.danger);
        body.addView(settingsRow(ctx, p, fonts, "Sync", syncValue, hasConflict, () -> {
            if (hasConflict) {
                dlg.dismiss();
                host.openSyncConflict();
            } else {
                host.requestSync();
                syncValue.setText("Checking…");
            }
        }));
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

    static View buildBlockedPeoplePage(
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
        intro.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        UiStyle.cssLines(intro, 13 * 1.45f);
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
        status.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        status.setTextColor(p.muted);
        listBox.addView(status);

        TextView errorView = new TextView(ctx);
        errorView.setTypeface(fonts.regular);
        errorView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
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
                empty.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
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
                row.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8));
                row.setBackground(UiStyle.edgeRule(null, p.line, UiStyle.dp(ctx, 1), Gravity.BOTTOM));

                LinearLayout info = new LinearLayout(ctx);
                info.setOrientation(LinearLayout.VERTICAL);
                TextView primary = new TextView(ctx);
                primary.setText(!name.isEmpty() ? name : email);
                primary.setTypeface(fonts.regular);
                primary.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                primary.setTextColor(p.foreground);
                info.addView(primary);
                if (!name.isEmpty() && !email.isEmpty()) {
                    TextView secondary = new TextView(ctx);
                    secondary.setText(email);
                    secondary.setTypeface(fonts.regular);
                    secondary.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                    secondary.setTextColor(p.muted);
                    info.addView(secondary);
                }
                row.addView(info, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

                TextView unblock = new TextView(ctx);
                unblock.setText("Unblock");
                unblock.setTypeface(fonts.regular);
                unblock.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                unblock.setTextColor(p.foreground);
                unblock.setPaintFlags(unblock.getPaintFlags() | Paint.UNDERLINE_TEXT_FLAG);
                unblock.setBackground(UiStyle.pressedControl(ctx, p));
                unblock.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 8));
                unblock.setClickable(true);
                unblock.setFocusable(true);
                unblock.setOnClickListener(v -> {
                    if (busy[0] || senderId.isEmpty()) return;
                    busy[0] = true;
                    errorView.setVisibility(View.GONE);
                    try {
                        host.runShareAction(new JSONObject().put("type", "unblock_sender").put("senderId", senderId), res -> {
                            busy[0] = false;
                            if (!dlg.isShowing() || !shell.isAttachedToWindow()) return;
                            if (!res.optBoolean("ok")) {
                                errorView.setText(res.optString("error", "Couldn’t reach Noticas. Check your connection and try again."));
                                errorView.setVisibility(View.VISIBLE);
                                return;
                            }
                            for (int k = rows.size() - 1; k >= 0; k--) {
                                if (senderId.equals(rows.get(k).optString("id"))) rows.remove(k);
                            }
                            render[0].run();
                            String who = !name.isEmpty() ? name : email;
                            showDialogToast(ctx, host, container, !who.isEmpty() ? who + " unblocked." : "Person unblocked.");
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
                if (!dlg.isShowing() || !shell.isAttachedToWindow()) return;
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
                : "You’ll need to sign in again to see your tasks and notes.";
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
        final Dialog dlg;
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

        AccountForm(Context ctx, Host host, Dialog dlg, String title, String submitLabel, boolean danger, Runnable goBack, Runnable close) {
            this.ctx = ctx;
            this.host = host;
            this.dlg = dlg;
            p = host.palette();
            fonts = host.fonts();
            shell = buildSettingsPageShell(ctx, host, title, true, () -> { if (!busy) goBack.run(); }, () -> { if (!busy) close.run(); });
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
            submit.setTextColor(danger ? p.background : p.buttonInk);
            submit.setBackground(danger
                    ? UiStyle.pressedBox(ctx, p, p.danger, 0, 0f, ThemePalette.mix(p.danger, p.foreground, 86), p.surfaceStyle.radiusControlDp)
                    : UiStyle.pressedBox(ctx, p, p.buttonFill, p.buttonLine, 1f, p.buttonFillPressed, p.surfaceStyle.radiusControlDp));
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
            UiStyle.cssLines(t, sp * line);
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
            et.setBackground(UiStyle.controlBox(ctx, p, 0, p.fieldLine, 1f));
            UiStyle.clearInvalidOnEdit(et, p);
            controls.add(et);
            return et;
        }

        void mark(EditText et, boolean invalid) {
            UiStyle.markFieldInvalid(et, p, invalid);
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
            EditText et = input(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
            UiStyle.PasswordBox pb = UiStyle.wrapPasswordWithEye(ctx, et, dp(49), p, fonts);
            add(pb.view, dp(49), labelGap);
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
            UiStyle.bindPasswordMatchHint(pw, confirm, match, p);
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
            if (busy) return;
            busy = true;
            if (dlg != null) SettingsAndScreens.busyDialogs.add(dlg);
            CharSequence label = submit.getText();
            for (View c : controls) c.setEnabled(false);
            back.setEnabled(false);
            submit.setAlpha(.4f);
            submit.setText(working);
            setAlert(null);
            host.runShareAction(request, res -> {
                busy = false;
                if (dlg != null) SettingsAndScreens.busyDialogs.remove(dlg);
                for (View c : controls) c.setEnabled(!"locked".equals(c.getContentDescription()));
                back.setEnabled(true);
                submit.setAlpha(1f);
                submit.setText(label);
                if ((dlg != null && !dlg.isShowing()) || !shell.isAttachedToWindow()) return;
                then.accept(res);
            });
        }

        void submitOnDone(EditText et) {
            UiStyle.submitOnDone(et, this::submit);
        }
    }

    static android.graphics.drawable.Drawable topRule(int color) {
        return UiStyle.edgeRule(null, color, 1, Gravity.TOP);
    }

    static JSONObject req(Object... kv) {
        JSONObject o = new JSONObject();
        try {
            for (int i = 0; i + 1 < kv.length; i += 2) o.put((String) kv[i], kv[i + 1]);
        } catch (JSONException ignored) { /* Keys are strings. */ }
        return o;
    }

    static void showDialogToast(Context ctx, Host host, FrameLayout container, String message) {
        ToastStack toast = container.getTag() instanceof ToastStack ? (ToastStack) container.getTag() : null;
        if (toast == null || !toast.isAttachedTo(container)) {
            toast = new ToastStack(ctx, container);
            container.setTag(toast);
        }
        toast.setTheme(host.palette(), host.fonts());
        int w = ctx.getResources().getDisplayMetrics().widthPixels;
        toast.place(UiStyle.dp(ctx, 16), w);
        toast.showTimed(message, true);
    }

    /** done: back to the account's rows, with a toast saying what changed. */
    private static void accountDone(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg, String message) {
        if (!dlg.isShowing()) return;
        while (stack.size() > 1 && !"account".equals(stack.get(stack.size() - 1))) stack.remove(stack.size() - 1);
        renderSettingsTop(ctx, host, container, stack, dlg, -1);
        showDialogToast(ctx, host, container, message);
    }

    static View buildAccountNamePage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        AccountForm f = new AccountForm(ctx, host, dlg, "Name", "Save", false, () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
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
                accountDone(ctx, host, container, stack, dlg, value.isEmpty() ? "" : "Name saved.");
                return;
            }
            f.run("Please wait…", req("type", "account_set_name", "name", value), res -> {
                if (!res.optBoolean("ok")) { f.setAlert(res.optString("error", "Couldn’t save your name. Try again.")); return; }
                accountDone(ctx, host, container, stack, dlg, value.isEmpty() ? (before.isEmpty() ? "" : "Name removed.") : "Name saved.");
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

    static View buildChangePasswordPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        AccountForm f = new AccountForm(ctx, host, dlg, "Change password", "Change password", false,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        f.hint("Your tasks and notes stay encrypted with the same key. Other devices will be signed out and need your new password.");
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
    static View buildResetPasswordPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        AccountForm f = new AccountForm(ctx, host, dlg, "Reset your password", "Send reset code", false,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        f.hint("We’ll email a reset code to " + host.accountEmail() + " and sign you out on this device. Enter the code to choose a new password.");
        // This device keeps no key of its own once signed out, so the notes need the recovery code.
        f.hint("To keep access to your tasks and notes, you’ll need your recovery code or a device that can still open them.");
        f.action = () -> f.run("Please wait…", req("type", "account_reset_password"), res -> {
            if (!res.optBoolean("ok")) { f.setAlert(res.optString("error")); return; }
            AuthViews.rememberPendingCode(ctx, res.optString("pendingCode"), true);
            dlg.dismiss();
            host.requestSignOut();
        });
        return f.build();
    }

    static View buildChangeEmailPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        AccountForm f = new AccountForm(ctx, host, dlg, "Change email", "Send codes", false,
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

    static View buildEmailCodesPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        AccountForm f = new AccountForm(ctx, host, dlg, "Change email", "Confirm email", false,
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
            android.text.InputFilter digitsOnly = (src, start, end, dest, dstart, dend) -> {
                StringBuilder out = new StringBuilder();
                for (int j = start; j < end; j++) {
                    char ch = src.charAt(j);
                    if (ch >= '0' && ch <= '9') out.append(ch);
                }
                return out.length() == end - start ? null : out.toString();
            };
            codes[i].setFilters(new android.text.InputFilter[]{digitsOnly, new android.text.InputFilter.LengthFilter(8)});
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

    static View buildFinishEmailPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        AccountForm f = new AccountForm(ctx, host, dlg, "Finish email change", "Finish email change", false,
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

    static View buildDeleteAccountPage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        AccountForm f = new AccountForm(ctx, host, dlg, "Delete account?", "Delete account", true,
                () -> popPage(ctx, host, container, stack, dlg), dlg::dismiss);
        // The detail with its inline "Export a backup first" (.delete-account-export).
        String detail = "Your account, tasks and notes will be permanently deleted. ";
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
                host.requestAccountDeleted();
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
                if (!state.isAttachedToWindow()) return;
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
                ask.setBackground(UiStyle.controlBox(ctx, f.p, 0, f.p.line, 1f));
                ask.setForeground(pressedBackground(ctx, f.p));
                ask.setClickable(true);
                ask.setFocusable(true);
                ask.setOnClickListener(v -> {
                    ask.setEnabled(false);
                    try {
                        host.runShareAction(new JSONObject().put("type", "request_handover")
                                .put("sharedId", sharedId).put("toUserId", heir.optString("id")), res -> {
                            if (!state.isAttachedToWindow()) return;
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
        return UiStyle.formatPerson(name, email);
    }

    /** showRecoveryCodeSettings: the code is made and shown here, and saved once the person says they kept it. */
    static View buildRecoveryCodePage(Context ctx, Host host, FrameLayout container, List<String> stack, Dialog dlg) {
        final String[] envelope = {null};
        final AccountForm[] formRef = {null};
        Consumer<Runnable> confirmLeave = proceed -> {
            if (envelope[0] != null && formRef[0] != null) {
                UiStyle.showConfirmDialog(ctx, formRef[0].p, formRef[0].fonts,
                        "Recovery code isn’t active yet",
                        "This code won’t work until you choose Activate recovery code. Leave without activating it?",
                        "Stay", "Leave without activating", true, () -> {
                            envelope[0] = null;
                            proceed.run();
                        });
                return;
            }
            proceed.run();
        };
        SettingsAndScreens.leaveGuards.put(dlg, confirmLeave);
        AccountForm f = new AccountForm(ctx, host, dlg, "Recovery code", "Activate recovery code", false,
                () -> confirmLeave.accept(() -> popPage(ctx, host, container, stack, dlg)),
                () -> confirmLeave.accept(dlg::dismiss));
        formRef[0] = f;
        ThemePalette p = f.p;
        int dp12 = f.dp(12);
        // .recovery-saved: a success card in place of the intro once a code is set up.
        LinearLayout saved = new LinearLayout(ctx);
        saved.setPadding(f.dp(16), f.dp(14), f.dp(16), f.dp(14));
        saved.setBackground(UiStyle.controlBox(ctx, p, p.successFill, (p.success & 0x00FFFFFF) | 0x59000000, 1f));
        NoticasIcons.IconView mark = new NoticasIcons.IconView(ctx, "check", 20f, p.background);
        mark.setBackground(UiStyle.controlBox(ctx, p, p.success, 0, 0f));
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
        TextView intro = f.text("A recovery code can unlock your tasks and notes if you forget your password and lose access to your devices.", 13, p.muted, 1.45f);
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
        generate.setBackground(UiStyle.controlBox(ctx, p, 0, p.line, 1f));
        generate.setForeground(pressedBackground(ctx, p));
        generate.setEnabled(false);
        generate.setAlpha(.4f);
        f.add(generate, f.dp(40), dp12);
        // The generated code, with Copy code beside it, and "I’ve saved this recovery code".
        LinearLayout fields = new LinearLayout(ctx);
        fields.setOrientation(LinearLayout.VERTICAL);
        TextView save = f.text("We generated this recovery code for you. Save it somewhere safe, like your password manager—you won’t be able to view it again after leaving.", 13, p.muted, 1.6f);
        fields.addView(save);
        TextView codeLabel = f.text("Your generated recovery code", 13, p.foreground, 1.3f);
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
        code.setTypeface(android.graphics.Typeface.MONOSPACE, android.graphics.Typeface.BOLD);
        code.setTextColor(p.foreground);
        code.setPadding(f.dp(12), 0, f.dp(12), 0);
        code.setBackground(UiStyle.controlBox(ctx, p, p.card, p.fieldLine, 1f));
        codeRow.addView(code, new LinearLayout.LayoutParams(0, f.dp(50), 1f));
        TextView copyCode = new TextView(ctx);
        copyCode.setText("Copy code");
        copyCode.setTypeface(f.fonts.medium);
        copyCode.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        copyCode.setTextColor(p.foreground);
        copyCode.setGravity(Gravity.CENTER);
        copyCode.setPadding(f.dp(12), 0, f.dp(12), 0);
        copyCode.setBackground(UiStyle.controlBox(ctx, p, 0, p.line, 1f));
        LinearLayout.LayoutParams ccl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, f.dp(44));
        ccl.leftMargin = f.dp(8);
        codeRow.addView(copyCode, ccl);
        fields.addView(codeRow);
        // .preference: a rule above, the text and its box.
        LinearLayout pref = new LinearLayout(ctx);
        pref.setPadding(0, f.dp(12), 0, 0);
        pref.setBackground(topRule(p.line));
        TextView prefText = f.text("I’ve saved this recovery code", 13, p.foreground, 1.3f);
        pref.addView(prefText, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        SquareCheck savedBox = new SquareCheck(ctx, p.foreground, p.fieldLine, p.background, p.surfaceStyle.radiusCheckDp);
        savedBox.setContentDescription("I’ve saved this recovery code");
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
            if (!dlg.isShowing() || !f.shell.isAttachedToWindow()) return;
            if (!res.optBoolean("ok")) {
                showError.accept("Couldn’t check your recovery code settings. Check your connection and try again.");
                return;
            }
            generate.setEnabled(true);
            generate.setAlpha(1f);
            recoveryCodeSetUp = res.optBoolean("hasRecoveryCode");
            if (recoveryCodeSetUp) {
                showSaved.accept(new String[]{"Recovery code is set up",
                        "You can use your saved code to unlock your tasks and notes. Creating a new code replaces it."});
                generate.setText("Replace recovery code");
            }
        });
        generate.setOnClickListener(v -> {
            generate.setEnabled(false);
            showError.accept(null);
            host.runShareAction(req("type", "recovery_prepare"), res -> {
                if (!dlg.isShowing() || !f.shell.isAttachedToWindow()) return;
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
                // .needs-attention: 420ms horizontal shake (±6dp) + danger tint
                prefText.setTextColor(p.danger);
                savedBox.setColors(p.danger, p.danger);
                float dx = f.dp(6);
                android.animation.ObjectAnimator.ofFloat(pref, "translationX", 0f, -dx, dx, -dx * 0.7f, dx * 0.7f, 0f)
                        .setDuration(420).start();
                return;
            }
            if (envelope[0] == null || f.submit.getAlpha() < 1f) return;
            f.submit.setAlpha(.4f);
            SettingsAndScreens.busyDialogs.add(dlg);
            showError.accept(null);
            host.runShareAction(req("type", "recovery_save", "envelope", envelope[0]), res -> {
                SettingsAndScreens.busyDialogs.remove(dlg);
                f.submit.setAlpha(1f);
                if (!dlg.isShowing() || !f.shell.isAttachedToWindow()) return;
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
                        "Keep it in your password manager. You’ll need it to unlock your tasks and notes if you forget your password."});
                saved.setAlpha(0f);
                saved.setTranslationY(f.dp(6));
                saved.animate().alpha(1f).translationY(0).setDuration(320).setInterpolator(EASE).start();
                mark.setScaleX(0.7f);
                mark.setScaleY(0.7f);
                mark.animate().scaleX(1f).scaleY(1f).setDuration(460).setInterpolator(EASE).start();
            });
        });
        return f.build();
    }


}
