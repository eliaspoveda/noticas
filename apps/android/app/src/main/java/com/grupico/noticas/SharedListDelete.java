package com.grupico.noticas;

import android.app.Dialog;
import android.content.Context;
import android.graphics.drawable.ColorDrawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Deleting a shared list from the list menu, as the web asks (sharing.js listLeaveHTML and listDeleteOwnedHTML):
 * someone it was shared with deletes it for themself; its owner asks someone on it to take it over, sees the request
 * that waits, or deletes it for everyone.
 */
final class SharedListDelete {
    private SharedListDelete() {}

    static void leave(Context ctx, SharingDialogs.Host host, String listName, String sharedId) {
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = new UiStyle.Fonts(host.monoFont());
        UiStyle.showConfirmDialog(ctx, p, fonts, "Leave “" + listName + "”?",
                "The list goes from your board on all your devices, and nothing of it is kept. Everyone else keeps it. You would need a new invite to get it back.",
                "Cancel", "Leave list", true, () -> {
                    try {
                        host.runShareAction(new JSONObject().put("type", "leave_list").put("sharedId", sharedId), r -> {
                            if (r.optBoolean("ok")) host.notice("You left the list. Everyone else still has it.");
                            else host.notice(r.optString("error", "Couldn’t reach Noticas. Check your connection and try again."));
                        });
                    } catch (JSONException ignored) {}
                });
    }

    static void owned(Context ctx, SharingDialogs.Host host, String listName, String sharedId) {
        new Owned(ctx, host, listName, sharedId).start();
    }

    private static final class Owned {
        final Context ctx;
        final SharingDialogs.Host host;
        final ThemePalette p;
        final UiStyle.Fonts fonts;
        final String listName, sharedId;
        final Dialog dialog;
        final LinearLayout body, actions;

        Owned(Context ctx, SharingDialogs.Host host, String listName, String sharedId) {
            this.ctx = ctx;
            this.host = host;
            this.p = host.palette();
            this.fonts = new UiStyle.Fonts(host.monoFont());
            this.listName = listName;
            this.sharedId = sharedId;
            dialog = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar);
            LinearLayout root = new LinearLayout(ctx);
            root.setOrientation(LinearLayout.VERTICAL);
            root.setBackground(UiStyle.sharpBox(p.background, p.accent, dp(2)));
            TextView title = new TextView(ctx);
            title.setText("Delete “" + listName + "”?");
            title.setTypeface(fonts.bold);
            title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
            title.setTextColor(p.foreground);
            UiStyle.cssLines(title, 17 * 1.25f);
            LinearLayout.LayoutParams tl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            tl.setMargins(dp(16), dp(16), dp(16), dp(12));
            root.addView(title, tl);
            ScrollView scroll = new ScrollView(ctx);
            body = new LinearLayout(ctx);
            body.setOrientation(LinearLayout.VERTICAL);
            body.setPadding(dp(16), dp(3), dp(16), dp(16));
            scroll.addView(body);
            root.addView(scroll);
            View rule = new View(ctx);
            rule.setBackgroundColor(p.selection);
            root.addView(rule, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)));
            actions = new LinearLayout(ctx);
            actions.setOrientation(LinearLayout.VERTICAL);
            actions.setPadding(dp(16), dp(12), dp(16), dp(12));
            root.addView(actions);
            dialog.setContentView(root);
            Window w = dialog.getWindow();
            if (w != null) {
                w.setLayout(Math.min(ctx.getResources().getDisplayMetrics().widthPixels - dp(24), dp(350)), ViewGroup.LayoutParams.WRAP_CONTENT);
                w.setBackgroundDrawable(new ColorDrawable(0));
                w.setDimAmount(0.44f);
            }
            UiStyle.dialogIn(dialog, root);
        }

        void start() {
            renderNobody("Checking who can take over the list…", false);
            UiStyle.show(dialog);
            try {
                host.runShareAction(new JSONObject().put("type", "list_members").put("sharedId", sharedId), r -> {
                    if (!dialog.isShowing()) return;
                    if (!r.optBoolean("ok")) {
                        renderNobody("You can still delete it for everyone it is shared with.", true);
                        alert(r.optString("error", "Couldn’t reach Noticas. Check your connection and try again."));
                        return;
                    }
                    JSONObject req = r.optJSONObject("handoverRequest");
                    long expires = parseTime(req != null ? req.optString("expiresAt") : "");
                    if (req != null && !req.optBoolean("declined") && (expires == 0 || expires > System.currentTimeMillis())) {
                        renderRequest(req, expires);
                        return;
                    }
                    JSONArray heirs = r.optJSONArray("heirs");
                    if (heirs != null && heirs.length() > 0) renderHeirs(heirs);
                    else renderNobody("Nobody else can take over this list right now, so it can only be deleted for everyone. Someone can take it over once they have accepted the list and can edit it.", true);
                });
            } catch (JSONException ignored) {}
        }

        void renderNobody(String said, boolean ready) {
            body.removeAllViews();
            actions.removeAllViews();
            text(said, 0);
            LinearLayout row = row(0);
            row.addView(secondary("Cancel", v -> dialog.dismiss()));
            Button every = danger("Delete for everyone…", v -> confirmEveryone());
            every.setEnabled(ready);
            every.setAlpha(ready ? 1f : .6f);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(43));
            lp.leftMargin = dp(8);
            row.addView(every, lp);
        }

        private android.graphics.drawable.Drawable radioDot() {
            int size = dp(13);
            android.graphics.drawable.GradientDrawable off = new android.graphics.drawable.GradientDrawable();
            off.setShape(android.graphics.drawable.GradientDrawable.OVAL);
            off.setSize(size, size);
            off.setStroke(Math.max(1, dp(1)), p.muted);
            android.graphics.drawable.GradientDrawable ring = new android.graphics.drawable.GradientDrawable();
            ring.setShape(android.graphics.drawable.GradientDrawable.OVAL);
            ring.setSize(size, size);
            ring.setColor(p.accent);
            android.graphics.drawable.GradientDrawable dot = new android.graphics.drawable.GradientDrawable();
            dot.setShape(android.graphics.drawable.GradientDrawable.OVAL);
            dot.setColor(p.background);
            android.graphics.drawable.LayerDrawable on = new android.graphics.drawable.LayerDrawable(
                    new android.graphics.drawable.Drawable[]{ring, dot});
            on.setLayerInset(1, dp(3), dp(3), dp(3), dp(3));
            android.graphics.drawable.StateListDrawable d = new android.graphics.drawable.StateListDrawable();
            d.addState(new int[]{android.R.attr.state_checked}, on);
            d.addState(new int[]{}, off);
            return d;
        }

        void renderHeirs(JSONArray heirs) {
            body.removeAllViews();
            actions.removeAllViews();
            TextView handOverHead = text("Hand over and leave", 0);
            handOverHead.setTextColor(p.foreground);
            handOverHead.setTypeface(fonts.semiBold);
            text("You shared this list. To delete it for you alone, ask someone on it to take it over. Once they say yes, it goes from your board on all your devices, nothing of it is kept, and it is theirs: everyone else keeps it. Until then it stays yours.", 4);
            TextView legend = text("Who to ask", 12);
            legend.setTextColor(p.foreground);
            legend.setTypeface(fonts.semiBold);
            RadioGroup group = new RadioGroup(ctx);
            String[] ids = new String[heirs.length()];
            String[] names = new String[heirs.length()];
            for (int i = 0; i < heirs.length(); i++) {
                JSONObject h = heirs.optJSONObject(i);
                ids[i] = h.optString("id");
                names[i] = person(h.optString("name"), h.optString("email"));
                RadioButton rb = new RadioButton(ctx);
                rb.setId(View.generateViewId());
                rb.setTag(i);
                rb.setText(i == 0 ? names[i] + " · on it longest" : names[i]);
                rb.setTypeface(fonts.regular);
                rb.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                rb.setTextColor(p.foreground);
                // The web's 13px radio, its name 8px after it (.category-shared-option).
                rb.setButtonDrawable(radioDot());
                rb.setPadding(dp(8), 0, 0, 0);
                rb.setMinHeight(dp(45));
                group.addView(rb);
                if (i == 0) rb.setChecked(true);
            }
            LinearLayout.LayoutParams gl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            gl.topMargin = dp(7);
            body.addView(group, gl);
            // The fieldset's 12px padding and its rule under the people.
            View rule = new View(ctx);
            rule.setBackgroundColor(p.line);
            LinearLayout.LayoutParams rl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, dp(.625f)));
            rl.topMargin = dp(12);
            body.addView(rule, rl);
            TextView delHead = text("Or delete for everyone", 12);
            delHead.setTextColor(p.foreground);
            delHead.setTypeface(fonts.semiBold);
            text("Or delete it for everyone it is shared with.", 4);

            LinearLayout first = row(0);
            first.addView(quiet());
            first.addView(new View(ctx), new LinearLayout.LayoutParams(0, 1, 1f));
            first.addView(secondary("Cancel", v -> dialog.dismiss()));
            LinearLayout second = row(8);
            Button askBtn = new Button(ctx);
            askBtn.setText("Ask to take over");
            UiStyle.stylePrimaryButton(askBtn, ctx, p, fonts);
            askBtn.setPadding(dp(20), 0, dp(20), 0);
            askBtn.setMinHeight(dp(43));
            askBtn.setMinimumHeight(dp(43));
            askBtn.setOnClickListener(v -> {
                View picked = group.findViewById(group.getCheckedRadioButtonId());
                int i = picked != null ? (int) picked.getTag() : 0;
                try {
                    host.runShareAction(new JSONObject().put("type", "request_handover")
                            .put("sharedId", sharedId).put("toUserId", ids[i]), r -> {
                        if (!r.optBoolean("ok")) {
                            String err = r.optString("error", "Couldn’t reach Noticas. Check your connection and try again.");
                            if (err.toLowerCase(java.util.Locale.ROOT).contains("heir")
                                    || err.toLowerCase(java.util.Locale.ROOT).contains("no longer")) {
                                start();
                            }
                            alert(err);
                            return;
                        }
                        dialog.dismiss();
                        host.notice("Asked " + names[i] + ". The list stays yours until they say yes.");
                    });
                } catch (JSONException ignored) {}
            });
            second.addView(askBtn);
        }

        void renderRequest(JSONObject req, long expires) {
            body.removeAllViews();
            actions.removeAllViews();
            String who = person(req.optString("toName"), req.optString("toEmail"));
            String until = expires == 0 ? "" : new java.text.SimpleDateFormat("EEEE d MMMM", java.util.Locale.getDefault()).format(new java.util.Date(expires));
            text(req.optBoolean("accepted")
                    ? who + " said yes. The list passes to them as soon as this device has finished with it."
                    : "Waiting for " + who + " to answer. If they say yes by " + until + ", the list goes from your board and is theirs. Until then it stays yours.", 0);
            LinearLayout first = row(0);
            first.addView(quiet());
            first.addView(new View(ctx), new LinearLayout.LayoutParams(0, 1, 1f));
            first.addView(secondary("Cancel request", v -> {
                try {
                    host.runShareAction(new JSONObject().put("type", "withdraw_handover").put("sharedId", sharedId), r -> {
                        if (!r.optBoolean("ok")) {
                            alert(r.optString("error", "Couldn’t reach Noticas. Check your connection and try again."));
                            return;
                        }
                        host.notice("Request cancelled. The list is still yours.");
                        if (dialog.isShowing()) start();
                    });
                } catch (JSONException ignored) {}
            }));
            LinearLayout second = row(8);
            Button close = new Button(ctx);
            close.setText("Close");
            UiStyle.stylePrimaryButton(close, ctx, p, fonts);
            close.setPadding(dp(20), 0, dp(20), 0);
            close.setOnClickListener(v -> dialog.dismiss());
            second.addView(close, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(43)));
        }

        void confirmEveryone() {
            UiStyle.showConfirmDialog(ctx, p, fonts, "Delete this list for everyone?",
                    "“" + listName + "” will be gone for everyone it is shared with, and they keep no copy. For 30 days you can restore it from Recently deleted, as a list of your own.",
                    "Cancel", "Delete for everyone", true, () -> {
                        try {
                            host.runShareAction(new JSONObject().put("type", "delete_shared_list").put("sharedId", sharedId), r -> {
                                if (!r.optBoolean("ok")) {
                                    if (dialog.isShowing()) alert(r.optString("error", "Couldn’t reach Noticas. Check your connection and try again."));
                                    return;
                                }
                                dialog.dismiss();
                                host.notice("List deleted for everyone. You can restore it from Recently deleted.");
                            });
                        } catch (JSONException ignored) {}
                    });
        }

        TextView errorTv;

        void alert(String message) {
            if (errorTv == null || errorTv.getParent() != body) {
                errorTv = text(message, 12);
                errorTv.setTextColor(p.danger);
            } else {
                errorTv.setText(message);
            }
        }

        TextView text(String s, int top) {
            TextView t = new TextView(ctx);
            t.setText(s);
            t.setTypeface(fonts.regular);
            t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            t.setTextColor(p.muted);
            UiStyle.cssLines(t, 13 * 1.45f);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.topMargin = dp(top);
            body.addView(t, lp);
            return t;
        }

        LinearLayout row(int top) {
            LinearLayout r = new LinearLayout(ctx);
            r.setOrientation(LinearLayout.HORIZONTAL);
            r.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.topMargin = dp(top);
            actions.addView(r, lp);
            return r;
        }

        Button quiet() {
            Button b = new Button(ctx);
            b.setText("Delete for everyone…");
            UiStyle.styleTextButton(b, ctx, p.danger, fonts);
            b.setTypeface(fonts.regular);
            b.setPadding(dp(6), 0, dp(6), 0);
            b.setMinHeight(dp(43));
            b.setMinimumHeight(dp(43));
            b.setOnClickListener(v -> confirmEveryone());
            return b;
        }

        Button secondary(String label, View.OnClickListener l) {
            Button b = new Button(ctx);
            b.setText(label);
            UiStyle.styleTextButton(b, ctx, p.foreground, fonts);
            b.setTypeface(fonts.regular);
            b.setPadding(dp(20), 0, dp(20), 0);
            b.setMinHeight(dp(43));
            b.setMinimumHeight(dp(43));
            b.setOnClickListener(l);
            return b;
        }

        Button danger(String label, View.OnClickListener l) {
            Button b = new Button(ctx);
            b.setText(label);
            b.setAllCaps(false);
            b.setTypeface(fonts.regular);
            b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            b.setTextColor(p.background);
            b.setBackground(new ColorDrawable(p.danger));
            b.setStateListAnimator(null);
            b.setPadding(dp(20), 0, dp(20), 0);
            b.setMinHeight(dp(43));
            b.setMinimumHeight(dp(43));
            b.setMinWidth(0);
            b.setMinimumWidth(0);
            b.setOnClickListener(l);
            return b;
        }

        int dp(float v) { return UiStyle.dp(ctx, v); }
    }

    private static long parseTime(String iso) {
        if (iso == null || iso.isEmpty() || "null".equals(iso)) return 0;
        try {
            return java.time.OffsetDateTime.parse(iso).toInstant().toEpochMilli();
        } catch (Exception e) {
            try { return java.time.Instant.parse(iso).toEpochMilli(); } catch (Exception e2) { return 0; }
        }
    }

    private static String person(String name, String email) {
        return !name.isEmpty() && !email.isEmpty() ? name + " (" + email + ")" : !name.isEmpty() ? name : email;
    }
}
