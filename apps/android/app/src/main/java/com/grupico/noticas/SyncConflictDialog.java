package com.grupico.noticas;

import android.app.Dialog;
import android.content.Context;
import android.graphics.Paint;
import android.graphics.drawable.ColorDrawable;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/**
 * The web's sync dialog for a conflict (sync-dialog.js showSyncDialog): when this device and the cloud changed in
 * ways Noticas can't combine on its own, the person reviews each change, or chooses the workspace to keep. The
 * version not kept stays on this device as a recovery copy.
 */
final class SyncConflictDialog {
    interface Host {
        ThemePalette palette();
        android.graphics.Typeface monoFont();
        /** The conflict the last board response carried, or null. */
        JSONObject syncConflict();
        /** Runs a core action; the result has ok, error and the board's syncStatus. */
        void coreAction(JSONObject action, Consumer<JSONObject> onResult);
        void requestExportBackup(String format);
        JSONObject currentBoard();
        /** A line in the board's toast stack. */
        void notice(String message);
    }

    private static final int MAX_DIFF_ITEMS = 30;

    private final Context ctx;
    private final Host host;
    private final ThemePalette p;
    private final UiStyle.Fonts fonts;
    private final Dialog dialog;
    private final TextView title;
    private final LinearLayout body, actions;
    private TextView error;

    static void show(Context ctx, Host host) {
        JSONObject c = host.syncConflict();
        if (c == null) return;
        SyncConflictDialog d = new SyncConflictDialog(ctx, host);
        d.render(c);
        UiStyle.show(d.dialog);
    }

    /**
     * The web's clash review (app.js showClashReview, sharing.js clashReviewHTML): for each text this person and
     * someone else changed unseen, which to keep. The text not in the list waits in Recently deleted until then.
     */
    static void showClashes(Context ctx, Host host, JSONArray review) {
        JSONObject board = host.currentBoard();
        JSONArray trash = board != null ? board.optJSONArray("trash") : null;
        JSONArray cats = board != null ? board.optJSONArray("categories") : null;
        List<JSONObject> items = new ArrayList<>();
        for (int i = 0; review != null && i < review.length(); i++) {
            JSONObject r = review.optJSONObject(i);
            if (r == null) continue;
            String id = r.optString("entry"), kept = r.optString("kept");
            JSONObject entry = null;
            for (int t = 0; trash != null && t < trash.length(); t++) {
                JSONObject e = trash.optJSONObject(t);
                if (e != null && e.optJSONObject("replaced") != null && e.optJSONObject("entity") != null
                        && id.equals(e.optJSONObject("entity").optString("id"))) entry = e;
            }
            if (entry == null) continue;
            JSONObject rep = entry.optJSONObject("replaced");
            JSONObject live = null;
            for (int c = 0; cats != null && c < cats.length() && live == null; c++) {
                JSONObject cat = cats.optJSONObject(c);
                JSONArray lists = cat != null ? cat.optJSONArray("lists") : null;
                for (int l = 0; lists != null && l < lists.length() && live == null; l++) {
                    JSONObject list = lists.optJSONObject(l);
                    if (list == null || !entry.optString("listId").equals(list.optString("id"))) continue;
                    JSONArray tasks = list.optJSONArray("tasks");
                    for (int k = 0; tasks != null && k < tasks.length(); k++) {
                        JSONObject task = tasks.optJSONObject(k);
                        if (task != null && rep.optString("id").equals(task.optString("id"))) live = task;
                    }
                }
            }
            if (live == null) continue;
            String field = rep.optString("field");
            String shown = live.optString(field), other = entry.optJSONObject("entity").optString(field);
            String both = ("details".equals(field) ? shown + "\n\n" + other : other + "\n\n" + live.optString("details")).trim();
            String name = live.optString("title");
            if (name.isEmpty()) name = live.optString("details").trim().split("\n", 2)[0].trim();
            try {
                JSONObject item = new JSONObject().put("id", id).put("name", name).put("field", field).put("kept", kept)
                        .put("mine", "mine".equals(kept) ? shown : other).put("theirs", "mine".equals(kept) ? other : shown);
                if (both.length() <= 10000) item.put("both", both);
                items.add(item);
            } catch (JSONException ignored) { }
        }
        if (items.isEmpty()) {
            host.notice("These changes have already been settled.");
            return;
        }
        SyncConflictDialog d = new SyncConflictDialog(ctx, host);
        d.renderClashes(items);
        UiStyle.show(d.dialog);
    }

    private void renderClashes(List<JSONObject> items) {
        body.removeAllViews();
        actions.removeAllViews();
        title.setText("Review changes");
        text(body, "You and someone else on this list changed the same text before either of you had seen the other’s change. Choose what to keep. Until you do, the text that is not in the list waits in Recently deleted.", 13, p.muted, 0);
        List<Choice> choices = new ArrayList<>();
        for (JSONObject item : items) {
            boolean details = "details".equals(item.optString("field"));
            boolean mineKept = "mine".equals(item.optString("kept"));
            JSONObject issue = new JSONObject();
            try {
                issue.put("id", item.optString("id"))
                        .put("title", item.optString("name"))
                        .put("field", details ? "Details" : "Title")
                        .put("device", item.optString("mine"))
                        .put("cloud", item.optString("theirs"));
            } catch (JSONException ignored) { }
            Choice c = change(issue, "Yours", "Theirs", item.has("both")
                    ? (details ? "Keep both" : "Keep both: the other title goes at the top of the details") : null,
                    details && item.has("both"), item.optString("both"));
            // The text in the list now is chosen to start with, and says so.
            (mineKept ? c.device : c.cloud).setChecked(true);
            RadioButton shownOne = mineKept ? c.device : c.cloud;
            android.text.SpannableStringBuilder sb = new android.text.SpannableStringBuilder(shownOne.getText());
            int start = sb.length();
            sb.append(" · in the list now");
            sb.setSpan(new android.text.style.ForegroundColorSpan(p.muted), start, sb.length(), 0);
            sb.setSpan(new android.text.style.RelativeSizeSpan(5f / 6f), start, sb.length(), 0);
            shownOne.setText(sb);
            c.kept = mineKept ? "mine" : "theirs";
            c.field = details ? "details" : "title";
            c.both = item.optString("both");
            choices.add(c);
        }
        error = text(body, "", 13, p.danger, 8);
        error.setVisibility(View.GONE);
        Button cancel = secondary("Cancel", v -> dialog.dismiss());
        cancel.setBackground(UiStyle.sharpBox(0, 0, 0));
        Button apply = new Button(ctx);
        apply.setText("Apply");
        UiStyle.stylePrimaryButton(apply, ctx, p, fonts);
        apply.setOnClickListener(v -> {
            if (busy) return;
            busy = true;
            applyClashes(choices, 0, false);
        });
        List<Button> buttons = new ArrayList<>();
        buttons.add(cancel);
        buttons.add(apply);
        flow(buttons);
    }

    private boolean busy;

    // Each choice that isn't the text already in the list brings the other text back, one after another.
    private void applyClashes(List<Choice> choices, int from, boolean changed) {
        if (!dialog.isShowing()) {
            busy = false;
            return;
        }
        for (int i = from; i < choices.size(); i++) {
            Choice c = choices.get(i);
            String choice = c.device.isChecked() ? "mine" : c.cloud.isChecked() ? "theirs"
                    : c.combine != null && c.combine.isChecked() ? "both" : c.kept;
            if (choice.equals(c.kept)) continue;
            JSONObject action = new JSONObject();
            try {
                action.put("type", "undo").put("id", c.id);
                if ("both".equals(choice)) {
                    String text = "details".equals(c.field) && c.text != null ? c.text.getText().toString() : c.both;
                    action.put("values", new JSONObject().put("details", text));
                }
            } catch (JSONException ignored) { }
            final int next = i + 1;
            host.coreAction(action, res -> {
                if (!dialog.isShowing()) {
                    busy = false;
                    return;
                }
                if (!res.optBoolean("ok")) {
                    busy = false;
                    showError("Something went wrong. Try again.");
                    return;
                }
                applyClashes(choices, next, true);
            });
            return;
        }
        busy = false;
        dialog.dismiss();
    }

    private SyncConflictDialog(Context ctx, Host host) {
        this.ctx = ctx;
        this.host = host;
        this.p = host.palette();
        this.fonts = new UiStyle.Fonts(host.monoFont());
        UiStyle.CompactDialog cd = new UiStyle.CompactDialog(ctx, p);
        dialog = cd.dialog;
        LinearLayout root = cd.root;
        title = new TextView(ctx);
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
        // As tall as what it says, up to the screen, where the body scrolls and the buttons stay.
        root.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        View rule = new View(ctx);
        rule.setBackgroundColor(p.selection);
        root.addView(rule, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)));
        actions = new LinearLayout(ctx);
        actions.setOrientation(LinearLayout.VERTICAL);
        actions.setPadding(dp(16), dp(12), dp(16), dp(12));
        root.addView(actions);
        // A wide dialog (.compact-dialog-wide): max 464dp, screen less its margins.
        cd.prepare(464, 24);
    }

    private void render(JSONObject c) {
        body.removeAllViews();
        actions.removeAllViews();
        JSONArray issues = c.optJSONArray("issues");
        JSONArray diffs = c.optJSONArray("differences");
        boolean review = issues != null;
        boolean hasLimit = !c.isNull("limit") && !c.optString("limit").isEmpty();
        int diffCount = diffs != null ? diffs.length() : 0;
        boolean pickableDiffs = !review && !hasLimit && diffCount > 0 && diffCount <= MAX_DIFF_ITEMS;
        boolean perItem = review || pickableDiffs;
        title.setText(perItem ? "Review changes" : "Choose a workspace");
        String description;
        if (review) {
            description = "Pick which version to keep for each conflict. Everything else merges automatically.";
        } else if (c.optBoolean("older")) {
            description = "The cloud has an older copy than this device has already synced (for example, after a server backup restore). Usually you should keep this device’s copy.";
        } else if (pickableDiffs) {
            description = "This device and the cloud couldn’t be merged automatically. Choose what to keep for each difference.";
        } else {
            String lead = hasLimit ? ""
                    : c.optBoolean("first") ? "This device and the cloud already have workspaces. "
                    : c.optBoolean("complex") ? "Some changes depend on each other and need to be kept together. "
                    : "This device and the cloud changed before Noticas could establish a shared version. ";
            description = lead + "Choose which workspace to keep.";
        }
        text(body, description, 13, p.muted, 0);

        summaryStrip(
                c.optString("deviceCount"), c.isNull("deviceUpdatedAt") ? 0L : c.optLong("deviceUpdatedAt", 0L),
                c.optString("cloudCount"), c.isNull("cloudUpdatedAt") ? 0L : c.optLong("cloudUpdatedAt", 0L)
        );

        List<Choice> choices = new ArrayList<>();
        if (perItem) {
            pickAllBar(choices);
        }
        if (review) {
            for (int i = 0; i < issues.length(); i++) {
                JSONObject issue = issues.optJSONObject(i);
                if (issue != null) choices.add(change(issue));
            }
        } else if (pickableDiffs) {
            TextView heading = text(body, "Differences (" + diffCount + ")", 12, p.muted, 6);
            heading.setTypeface(fonts.semiBold);
            for (int i = 0; i < diffCount; i++) {
                JSONObject d = diffs.optJSONObject(i);
                if (d != null) choices.add(diffChoice(d));
            }
        } else {
            differences(diffs);
        }
        backupSection();
        error = text(body, "", 13, p.danger, 8);
        error.setVisibility(View.GONE);

        // The compact dialog's Cancel has no border of its own.
        Button cancel = secondary("Cancel", v -> dialog.dismiss());
        cancel.setTextColor(p.foreground);
        cancel.setBackground(UiStyle.pressedControl(ctx, p));
        List<Button> buttons = new ArrayList<>();
        buttons.add(cancel);
        if (perItem) {
            Button apply = new Button(ctx);
            apply.setText("Apply changes");
            UiStyle.stylePrimaryButton(apply, ctx, p, fonts);
            apply.setOnClickListener(v -> apply(choices, review));
            buttons.add(apply);
        } else {
            buttons.add(secondary("Use this device", v -> resolve("device")));
            buttons.add(secondary("Use cloud workspace", v -> resolve("cloud")));
        }
        flow(buttons);
    }

    private String formatDate(long ms) {
        if (ms <= 0L) return "";
        java.util.Calendar now = java.util.Calendar.getInstance();
        java.util.Calendar then = java.util.Calendar.getInstance();
        then.setTimeInMillis(ms);
        String pattern = now.get(java.util.Calendar.YEAR) == then.get(java.util.Calendar.YEAR)
                ? "MMM d, HH:mm" : "MMM d, yyyy, HH:mm";
        return new java.text.SimpleDateFormat(pattern, java.util.Locale.getDefault()).format(then.getTime());
    }

    private void summaryStrip(String deviceCount, long deviceUpdatedAt, String cloudCount, long cloudUpdatedAt) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        String[][] sides = {
                {"This device", formatDate(deviceUpdatedAt), deviceCount},
                {"Cloud", formatDate(cloudUpdatedAt), cloudCount},
        };
        for (int i = 0; i < 2; i++) {
            LinearLayout card = new LinearLayout(ctx);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setPadding(dp(10), dp(8), dp(10), dp(8));
            card.setBackground(UiStyle.surfaceBox(p.surface, 0, p.line, dp(1), dp(Math.round(p.surfaceStyle.radiusCardDp))));
            TextView heading = text(card, sides[i][0], 12, p.foreground, 0);
            heading.setTypeface(fonts.bold);
            if (!sides[i][1].isEmpty()) {
                TextView dt = text(card, sides[i][1], 11, p.foreground, 2);
                dt.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
            }
            TextView cnt = text(card, sides[i][2], 11, p.muted, 2);
            cnt.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f);
            if (i == 1) lp.leftMargin = dp(8);
            row.addView(card, lp);
        }
        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rlp.topMargin = dp(10);
        rlp.bottomMargin = dp(6);
        body.addView(row, rlp);
    }

    private void pickAllBar(List<Choice> choices) {
        LinearLayout bar = new LinearLayout(ctx);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        TextView label = new TextView(ctx);
        label.setText("Keep all from:");
        label.setTypeface(fonts.regular);
        label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        label.setTextColor(p.muted);
        bar.addView(label);
        String[][] btns = {{"This device", "device"}, {"Cloud", "cloud"}};
        for (String[] b : btns) {
            TextView pill = new TextView(ctx);
            pill.setText(b[0]);
            pill.setTypeface(fonts.regular);
            pill.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            pill.setTextColor(p.foreground);
            pill.setPadding(dp(8), dp(2), dp(8), dp(2));
            pill.setBackground(UiStyle.pressedBox(ctx, p, 0, p.line, 1f, p.hoverHighlight, p.surfaceStyle.radiusControlDp));
            final boolean isDevice = "device".equals(b[1]);
            pill.setOnClickListener(v -> {
                for (Choice ch : choices) {
                    (isDevice ? ch.device : ch.cloud).setChecked(true);
                }
            });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.leftMargin = dp(8);
            bar.addView(pill, lp);
        }
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        blp.topMargin = dp(4);
        blp.bottomMargin = dp(4);
        body.addView(bar, blp);
    }

    private Choice diffChoice(JSONObject d) {
        JSONObject issue = new JSONObject();
        try {
            issue.put("id", d.optString("id"))
                    .put("title", d.optString("title"))
                    .put("field", d.optString("context"))
                    .put("device", d.optString("device"))
                    .put("cloud", d.optString("cloud"));
        } catch (JSONException ignored) { }
        return change(issue, "This device", "Cloud", null, false, "");
    }

    private void backupSection() {
        LinearLayout wrap = new LinearLayout(ctx);
        wrap.setOrientation(LinearLayout.VERTICAL);
        wrap.setPadding(0, dp(10), 0, dp(4));
        TextView toggle = new TextView(ctx);
        toggle.setText("▸ Backup & recovery copies");
        toggle.setTypeface(fonts.regular);
        toggle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        toggle.setTextColor(p.muted);
        toggle.setPadding(0, dp(4), 0, dp(4));
        wrap.addView(toggle);
        LinearLayout content = new LinearLayout(ctx);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setVisibility(View.GONE);
        text(content, "Original versions are saved as recovery copies on this device for 30 days.", 12, p.muted, 4);
        LinearLayout links = new LinearLayout(ctx);
        links.setOrientation(LinearLayout.HORIZONTAL);
        String[][] exports = {{"Export device copy", "conflict:device"}, {"Export cloud copy", "conflict:cloud"}};
        for (int i = 0; i < exports.length; i++) {
            TextView link = new TextView(ctx);
            link.setText(exports[i][0]);
            link.setTypeface(fonts.regular);
            link.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            link.setTextColor(p.foreground);
            link.setPaintFlags(link.getPaintFlags() | Paint.UNDERLINE_TEXT_FLAG);
            link.setPadding(0, dp(8), dp(16), dp(8));
            final String fmt = exports[i][1];
            link.setOnClickListener(v -> host.requestExportBackup(fmt));
            links.addView(link);
        }
        content.addView(links);
        wrap.addView(content);
        toggle.setOnClickListener(v -> {
            boolean show = content.getVisibility() != View.VISIBLE;
            content.setVisibility(show ? View.VISIBLE : View.GONE);
            toggle.setText((show ? "▾ " : "▸ ") + "Backup & recovery copies");
        });
        body.addView(wrap);
    }

    // .dialog-actions: flex-wrap, to the end, 8px apart; a button that doesn't fit starts the next row.
    private void flow(List<Button> buttons) {
        int room = ctx.getResources().getDisplayMetrics().widthPixels - dp(24) - dp(4) - dp(32);
        LinearLayout row = null;
        int used = 0;
        for (Button b : buttons) {
            b.setSingleLine(true);
            int w = Math.round(b.getPaint().measureText(b.getText().toString())) + b.getPaddingLeft() + b.getPaddingRight();
            if (row == null || used + dp(8) + w > room) {
                row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
                LinearLayout.LayoutParams rl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                if (actions.getChildCount() > 0) rl.topMargin = dp(8);
                actions.addView(row, rl);
                row.addView(b);
                used = w;
            } else {
                row.addView(b, gap());
                used += dp(8) + w;
            }
        }
    }

    // .sync-change: the change's name and field, then both versions to pick from side by side.
    private static final class Choice {
        String id, kept, field, both;
        RadioButton device, cloud, combine;
        EditText text;
    }

    private Choice change(JSONObject issue) {
        boolean details = "Details".equals(issue.optString("field"));
        return change(issue, "This device", "Cloud", details ? "Write a combined version" : null, details, "");
    }

    private Choice change(JSONObject issue, String deviceLabel, String cloudLabel, String combineLabel, boolean writes, String prefill) {
        Choice choice = new Choice();
        choice.id = issue.optString("id");
        LinearLayout set = new LinearLayout(ctx);
        set.setOrientation(LinearLayout.VERTICAL);
        set.setPadding(0, dp(8), 0, dp(12));
        set.setBackground(underline());
        TextView legend = text(set, issue.optString("title") + " · " + issue.optString("field"), 13, p.foreground, 0);
        legend.setTypeface(fonts.semiBold);
        LinearLayout options = new LinearLayout(ctx);
        options.setOrientation(LinearLayout.HORIZONTAL);
        List<RadioButton> group = new ArrayList<>();
        LinearLayout[] boxes = new LinearLayout[2];
        String[][] sides = {{deviceLabel, issue.optString("device")}, {cloudLabel, issue.optString("cloud")}};
        for (int i = 0; i < 2; i++) {
            LinearLayout box = new LinearLayout(ctx);
            box.setOrientation(LinearLayout.VERTICAL);
            box.setPadding(dp(8), dp(8), dp(8), dp(8));
            box.setBackground(UiStyle.controlBox(ctx, p, 0, p.line, 1f));
            RadioButton rb = new RadioButton(ctx);
            rb.setText(sides[i][0]);
            rb.setTypeface(fonts.regular);
            rb.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            rb.setTextColor(p.foreground);
            rb.setButtonTintList(android.content.res.ColorStateList.valueOf(p.foreground));
            box.addView(rb);
            String value = sides[i][1].isEmpty() ? "Empty" : sides[i][1];
            TextView v = text(box, value, 13, p.muted, 6);
            v.setMaxLines(8);
            group.add(rb);
            boxes[i] = box;
            box.setOnClickListener(x -> rb.setChecked(true));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f);
            if (i == 1) lp.leftMargin = dp(8);
            options.addView(box, lp);
        }
        choice.device = group.get(0);
        choice.cloud = group.get(1);
        LinearLayout.LayoutParams ol = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ol.topMargin = dp(6);
        set.addView(options, ol);
        if (combineLabel != null) {
            RadioButton combine = new RadioButton(ctx);
            combine.setText(combineLabel);
            combine.setTypeface(fonts.regular);
            combine.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            combine.setTextColor(p.foreground);
            combine.setButtonTintList(android.content.res.ColorStateList.valueOf(p.foreground));
            combine.setMinHeight(dp(44));
            set.addView(combine);
            EditText text = new EditText(ctx);
            text.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
            text.setTypeface(fonts.regular);
            text.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            text.setTextColor(p.foreground);
            text.setBackground(UiStyle.controlBox(ctx, p, 0, p.fieldLine, 1f));
            text.setPadding(dp(8), dp(8), dp(8), dp(8));
            text.setMinLines(3);
            text.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(10000)});
            text.setContentDescription("Combined details for " + issue.optString("title"));
            text.setText(prefill);
            text.setVisibility(View.GONE);
            group.add(combine);
            choice.combine = combine;
            if (writes) {
                set.addView(text);
                choice.text = text;
            }
        }
        // One choice of the three, as a radio group across the boxes.
        for (RadioButton rb : group) {
            rb.setOnCheckedChangeListener((b, on) -> {
                if (!on) return;
                for (RadioButton other : group) if (other != b) other.setChecked(false);
                int tint = p.accentTint;
                for (int i = 0; i < 2; i++) {
                    boolean checked = group.get(i).isChecked();
                    boxes[i].setBackground(UiStyle.controlBox(ctx, p, checked ? tint : 0, checked ? p.accentText : p.line, 1f));
                }
                if (choice.text != null) {
                    boolean writing = b == choice.combine;
                    choice.text.setVisibility(writing ? View.VISIBLE : View.GONE);
                    if (writing) choice.text.requestFocus();
                }
            });
        }
        body.addView(set);
        return choice;
    }

    // The web's diffPreview: what differs, up to 30 of them.
    private void differences(JSONArray diffs) {
        int n = diffs != null ? diffs.length() : 0;
        if (n == 0) {
            text(body, "Both copies have the same categories, lists and items (only order or recently deleted items differ).", 13, p.muted, 8);
            return;
        }
        TextView heading = text(body, "Differences (" + n + ")", 12, p.muted, 8);
        heading.setTypeface(fonts.semiBold);
        for (int i = 0; i < Math.min(n, MAX_DIFF_ITEMS); i++) {
            JSONObject d = diffs.optJSONObject(i);
            if (d == null) continue;
            LinearLayout item = new LinearLayout(ctx);
            item.setOrientation(LinearLayout.VERTICAL);
            item.setPadding(0, dp(8), 0, dp(12));
            item.setBackground(underline());
            TextView t = text(item, d.optString("title"), 13, p.foreground, 0);
            t.setTypeface(fonts.semiBold);
            android.text.SpannableStringBuilder sb = new android.text.SpannableStringBuilder(d.optString("title"));
            int start = sb.length();
            sb.append(" · ").append(d.optString("context"));
            sb.setSpan(new android.text.style.ForegroundColorSpan(p.muted), start, sb.length(), 0);
            sb.setSpan(new android.text.style.RelativeSizeSpan(5f / 6f), start, sb.length(), 0);
            t.setText(sb);
            LinearLayout sides = new LinearLayout(ctx);
            sides.setOrientation(LinearLayout.HORIZONTAL);
            String[][] both = {{"This device", d.optString("device")}, {"Cloud", d.optString("cloud")}};
            for (int s = 0; s < 2; s++) {
                LinearLayout side = new LinearLayout(ctx);
                side.setOrientation(LinearLayout.VERTICAL);
                side.setPadding(dp(8), dp(8), dp(8), dp(8));
                side.setBackground(UiStyle.controlBox(ctx, p, 0, p.line, 1f));
                text(side, both[s][0], 13, p.foreground, 0);
                TextView v = text(side, both[s][1], 13, p.muted, 4);
                v.setMaxLines(8);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f);
                if (s == 1) lp.leftMargin = dp(8);
                sides.addView(side, lp);
            }
            LinearLayout.LayoutParams sl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            sl.topMargin = dp(6);
            item.addView(sides, sl);
            body.addView(item);
        }
        if (n > MAX_DIFF_ITEMS) {
            text(body, "Showing " + MAX_DIFF_ITEMS + " of " + n + " differences. Export both copies to compare everything.", 13, p.muted, 8);
        }
    }

    private void resolve(String side) {
        try {
            run(new JSONObject().put("type", "sync.resolve").put("choice", side));
        } catch (JSONException ignored) { }
    }

    private void apply(List<Choice> choices, boolean review) {
        JSONObject picked = new JSONObject();
        try {
            for (Choice c : choices) {
                if (c.device.isChecked()) picked.put(c.id, "device");
                else if (c.cloud.isChecked()) picked.put(c.id, "cloud");
                else if (c.combine != null && c.combine.isChecked()) picked.put(c.id, new JSONObject().put("text", c.text.getText().toString().trim()));
                else {
                    // Every change needs a choice, as the web's required radios ask.
                    showError("Choose a version for each change.");
                    return;
                }
            }
            run(new JSONObject().put("type", review ? "sync.resolveMerge" : "sync.resolveDiffs").put("choices", picked));
        } catch (JSONException ignored) { }
    }

    private void run(JSONObject action) {
        if (busy) return;
        busy = true;
        host.coreAction(action, res -> {
            busy = false;
            if (!dialog.isShowing()) return;
            if (!res.optBoolean("ok")) {
                showError(res.optString("error", "The workspace changed. Close this dialog and review the changes again."));
                return;
            }
            // Another round of changes to review, or the workspace to choose.
            if ("conflict".equals(res.optString("syncStatus")) && res.optJSONObject("conflict") != null) {
                render(res.optJSONObject("conflict"));
                return;
            }
            dialog.dismiss();
            host.notice("Sync conflict resolved.");
        });
    }

    private void showError(String message) {
        error.setText(message);
        error.setVisibility(View.VISIBLE);
    }

    private android.graphics.drawable.Drawable underline() {
        return UiStyle.edgeRule(new android.graphics.drawable.ColorDrawable(p.background), p.line, Math.max(1, dp(1)), Gravity.BOTTOM);
    }

    private TextView text(LinearLayout into, String s, int sp, int color, int top) {
        TextView t = new TextView(ctx);
        t.setText(s);
        t.setTypeface(fonts.regular);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        UiStyle.cssLines(t, sp * 1.6f);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(top);
        into.addView(t, lp);
        return t;
    }

    private Button secondary(String label, View.OnClickListener l) {
        Button b = new Button(ctx);
        b.setText(label);
        UiStyle.styleSecondaryButton(b, ctx, p, fonts);
        b.setMinHeight(dp(44));
        b.setMinimumHeight(dp(44));
        b.setOnClickListener(l);
        return b;
    }

    private LinearLayout.LayoutParams gap() {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.leftMargin = dp(8);
        return lp;
    }

    private int dp(float v) { return UiStyle.dp(ctx, v); }
}
