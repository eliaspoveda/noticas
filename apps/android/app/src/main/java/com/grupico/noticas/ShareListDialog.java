package com.grupico.noticas;

import android.app.Dialog;
import android.content.Context;
import android.graphics.drawable.ColorDrawable;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The web's Share list page (sharing.js shareDialogHTML) as one compact dialog: before a list is shared, an email
 * field and Share; once it is, the people on it with their state and Remove, the field again with Invite, and
 * "Delete for everyone…"; for someone it was shared with, who shared it and Done. What an invite did shows under the
 * field, and the person it went to stands out in the list.
 */
final class ShareListDialog {
    private final Context ctx;
    private final SharingDialogs.Host host;
    private final ThemePalette p;
    private final UiStyle.Fonts fonts;
    private final String listId;       // the category's id for a category
    private final String listName;
    private final boolean category;
    private final Runnable onLeave;
    private String sharedId;
    private boolean owner;
    private JSONArray people;          // null while being read
    private String from = "";
    private String notice = "";
    private String highlight = "";
    private boolean busy;
    private boolean removing;

    private final Dialog dialog;
    private final TextView title;
    private final LinearLayout body;
    private final LinearLayout actionBar;
    private LinearLayout actions;
    private EditText email;
    private EditText ownName;
    private TextView error;

    private ShareListDialog(Context ctx, SharingDialogs.Host host, String listId, String listName, String sharedId, boolean owner,
                            boolean category, Runnable onLeave) {
        this.ctx = ctx;
        this.category = category;
        this.onLeave = onLeave;
        this.host = host;
        this.p = host.palette();
        this.fonts = new UiStyle.Fonts(host.monoFont());
        this.listId = listId;
        this.listName = listName;
        this.sharedId = sharedId;
        this.owner = owner;

        dialog = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar);
        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackground(UiStyle.sharpBox(p.background, p.accent, dp(2)));

        title = new TextView(ctx);
        title.setTypeface(fonts.bold);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        title.setTextColor(p.foreground);
        // cssLines sets the top and bottom padding, so the h2's 16/16/12 are margins here.
        UiStyle.cssLines(title, 17 * 1.25f);
        LinearLayout.LayoutParams tl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tl.setMargins(dp(16), dp(16), dp(16), dp(12));
        root.addView(title, tl);

        ScrollView scroll = new ScrollView(ctx);
        scroll.setOverScrollMode(View.OVER_SCROLL_NEVER);
        body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(16), dp(3), dp(16), dp(16));
        scroll.addView(body);
        root.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        View rule = new View(ctx);
        rule.setBackgroundColor(p.selection);
        root.addView(rule, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)));
        actionBar = new LinearLayout(ctx);
        actionBar.setOrientation(LinearLayout.VERTICAL);
        actionBar.setPadding(dp(16), dp(12), dp(16), dp(12));
        root.addView(actionBar);

        // Shrinks to its content, and scrolls its body once that is taller than the screen allows.
        LinearLayout holder = new LinearLayout(ctx) {
            @Override protected void onMeasure(int w, int h) {
                int max = ctx.getResources().getDisplayMetrics().heightPixels - dp(24);
                super.onMeasure(w, View.MeasureSpec.makeMeasureSpec(max, View.MeasureSpec.AT_MOST));
            }
        };
        holder.addView(root, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        scroll.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        dialog.setContentView(holder);
        Window w = dialog.getWindow();
        if (w != null) {
            int width = Math.min(ctx.getResources().getDisplayMetrics().widthPixels - dp(24), dp(350));
            w.setLayout(width, ViewGroup.LayoutParams.WRAP_CONTENT);
            w.setBackgroundDrawable(new ColorDrawable(0));
            w.setDimAmount(0.44f);
            w.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
        UiStyle.dialogIn(dialog, root);
    }

    static void show(Context ctx, SharingDialogs.Host host, String listId, String listName, String sharedId, boolean owner, Runnable onLeave) {
        open(new ShareListDialog(ctx, host, listId, listName, sharedId, owner, false, onLeave));
    }

    /** The web's Share category page (shareCategoryDialogHTML): the same page, said of a category. */
    static void showCategory(Context ctx, SharingDialogs.Host host, String categoryId, String name, String sharedCategoryId, boolean owner, Runnable onLeave) {
        open(new ShareListDialog(ctx, host, categoryId, name, sharedCategoryId, owner, true, onLeave));
    }

    private static void open(ShareListDialog d) {
        String sharedId = d.sharedId;
        d.render();
        UiStyle.show(d.dialog);
        if (!sharedId.isEmpty()) d.loadPeople();
    }

    private boolean shared() { return !sharedId.isEmpty(); }

    /** The web's offerAccountName dialog: "What’s your name?", Not now / Save. */
    static void offerName(Context ctx, SharingDialogs.Host host, java.util.function.Consumer<String> onSaved) {
        ShareListDialog d = new ShareListDialog(ctx, host, "", "", "", true, false, null);
        d.title.setText("What’s your name?");
        TextView hint = d.addText("Optional. It is shown in place of your email address.", 0);
        UiStyle.cssLines(hint, 13 * 1.5f);
        EditText name = d.field("Name", null, android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_FLAG_CAP_WORDS, "");
        name.setImeOptions(EditorInfo.IME_ACTION_DONE);
        name.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(50)});
        d.error = d.addText("", 0);
        d.error.setTextColor(d.p.danger);
        d.error.setVisibility(View.GONE);
        d.actions = d.actionRow(0);
        Button later = d.textButton("Not now", d.p.foreground);
        later.setPadding(d.dp(20), 0, d.dp(20), 0);
        later.setOnClickListener(v -> d.dialog.dismiss());
        d.actions.addView(later, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, d.dp(43)));
        Button[] save = new Button[1];
        Runnable submit = () -> {
            String value = name.getText().toString().trim();
            if (value.isEmpty()) { d.dialog.dismiss(); return; }
            if (!save[0].isEnabled()) return;
            save[0].setEnabled(false);
            try {
                host.runShareAction(new JSONObject().put("type", "account_set_name").put("name", value), r -> {
                    if (!d.dialog.isShowing()) return;
                    save[0].setEnabled(true);
                    if (!r.optBoolean("ok")) {
                        d.showError(r.optString("error", "Couldn’t save your name. Try again."));
                        name.requestFocus();
                        return;
                    }
                    d.dialog.dismiss();
                    onSaved.accept(value);
                    host.notice("Name saved.");
                });
            } catch (JSONException e) {
                save[0].setEnabled(true);
            }
        };
        save[0] = d.primary("Save", v -> submit.run());
        name.setOnEditorActionListener((v, id, ev) -> { submit.run(); return true; });
        UiStyle.show(d.dialog);
        name.requestFocus();
        android.view.Window w = d.dialog.getWindow();
        if (w != null) w.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE
                | android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
    }

    private void render() {
        title.setText(shared() ? "Sharing “" + listName + "”" : "Share “" + listName + "”");
        String typed = email != null ? email.getText().toString() : "";
        String typedName = ownName != null ? ownName.getText().toString() : "";
        body.removeAllViews();
        actionBar.removeAllViews();
        actions = actionRow(0);
        email = null;
        ownName = null;

        if (category) {
            addText(shared() && !owner ? (from.isEmpty() ? "Someone" : from) + " shared this category with you. Everyone in it can change its lists."
                    : shared() ? "Everyone here sees every list in this category and can change them."
                    : "Everyone you invite sees every list in this category, and can add, rename, reorder, delete and restore its lists.", 0);
            if (!shared()) addCaveatBox();
        } else if (shared() && !owner) {
            addText(from.isEmpty() ? "This list was shared with you." : from, 0);
        } else {
            addText(shared() ? "Everyone on this list can see and change everything in it."
                    : "You can both see and change everything in it.", 0);
        }
        if (shared() && !owner) {
            addText("Only the owner can add or remove people.", 8);
        }
        if (shared() && owner) addPeople();
        if (!shared() || owner) {
            if (shared()) {
                email = inlineInviteField(typed);
            } else {
                email = field("Their email address", "name@example.com",
                        InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS, typed);
            }
            if (host.accountName().isEmpty()) {
                ownName = field("Your name (optional)", null,
                        InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_WORDS, typedName);
            }
            EditText last = ownName != null ? ownName : email;
            last.setImeOptions(EditorInfo.IME_ACTION_DONE);
            last.setOnEditorActionListener((v, id, ev) -> {
                if (id == EditorInfo.IME_ACTION_DONE) { submit(); return true; }
                return false;
            });
        }
        if (removing) {
            LinearLayout banner = new LinearLayout(ctx);
            banner.setOrientation(LinearLayout.HORIZONTAL);
            banner.setGravity(Gravity.CENTER_VERTICAL);
            banner.setPadding(dp(12), dp(10), dp(12), dp(10));
            banner.setBackground(UiStyle.sharpBox(p.background, p.selection, dp(1)));
            android.widget.ProgressBar spinner = new android.widget.ProgressBar(ctx);
            spinner.setIndeterminate(true);
            spinner.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(p.foreground));
            LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(dp(18), dp(18));
            slp.rightMargin = dp(10);
            banner.addView(spinner, slp);
            TextView msg = new TextView(ctx);
            msg.setText("Removing access…");
            msg.setTextColor(p.foreground);
            msg.setTypeface(fonts.regular);
            msg.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            banner.addView(msg);
            LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            blp.topMargin = dp(16);
            body.addView(banner, blp);
        }
        if (!notice.isEmpty()) {
            TextView n = addText(notice, 16);
            n.setTextColor(p.foreground);
            n.setTypeface(fonts.semiBold);
        }
        error = addText("", 16);
        error.setTextColor(p.danger);
        error.setVisibility(View.GONE);

        if (shared() && !owner) {
            if (onLeave != null) {
                Button leave = textButton(category ? "Leave category…" : "Leave list…", p.danger);
                leave.setPadding(dp(6), 0, dp(6), 0);
                leave.setOnClickListener(v -> {
                    dialog.dismiss();
                    onLeave.run();
                });
                actions.addView(leave, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(43)));
                actions.addView(new View(ctx), new LinearLayout.LayoutParams(0, 1, 1f));
            }
            primary("Done", v -> dialog.dismiss());
            return;
        }
        if (shared()) {
            if (activeMemberCount() > 1 && !removing) {
                Button stop = textButton("Stop sharing…", p.danger);
                stop.setPadding(dp(6), 0, dp(6), 0);
                stop.setOnClickListener(v -> confirmStopSharing());
                actions.addView(stop, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(43)));
                actions.addView(new View(ctx), new LinearLayout.LayoutParams(0, 1, 1f));
            }
            primary("Done", v -> dialog.dismiss());
            return;
        }
        Button close = textButton("Cancel", p.foreground);
        close.setTypeface(fonts.regular);
        close.setPadding(dp(20), 0, dp(20), 0);
        close.setOnClickListener(v -> dialog.dismiss());
        actions.addView(close, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(43)));
        Button submit = primary("Share", v -> submit());
        submit.setEnabled(!busy);
        submit.setAlpha(busy ? .6f : 1f);
    }

    private int activeMemberCount() {
        if (people == null) return 0;
        int count = 0;
        for (int i = 0; i < people.length(); i++) {
            JSONObject m = people.optJSONObject(i);
            if (m != null && !"removing".equals(m.optString("state"))) count++;
        }
        return count;
    }

    private void addCaveatBox() {
        LinearLayout box = new LinearLayout(ctx);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(12), dp(10), dp(12), dp(10));
        box.setBackground(UiStyle.sharpBox(p.surface, p.line, dp(1)));
        TextView heading = text("Before you share", 13, p.foreground);
        heading.setTypeface(fonts.semiBold);
        box.addView(heading);
        TextView b1 = text("• Repeating reminders in it stop repeating.", 12, p.muted);
        UiStyle.cssLines(b1, 12 * 1.45f);
        LinearLayout.LayoutParams l1 = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        l1.topMargin = dp(4);
        box.addView(b1, l1);
        TextView b2 = text("• Its lists can no longer change between tasks and notes.", 12, p.muted);
        UiStyle.cssLines(b2, 12 * 1.45f);
        LinearLayout.LayoutParams l2 = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        l2.topMargin = dp(2);
        box.addView(b2, l2);
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        blp.topMargin = dp(12);
        body.addView(box, blp);
    }

    private EditText inlineInviteField(String value) {
        TextView l = text("Their email address", 13, p.foreground);
        UiStyle.cssLines(l, 13 * 1.3f);
        LinearLayout.LayoutParams ll = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ll.topMargin = dp(12);
        body.addView(l, ll);

        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);

        EditText e = new EditText(ctx);
        e.setSingleLine(true);
        e.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        e.setTypeface(fonts.regular);
        e.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        e.setTextColor(p.foreground);
        e.setHint("name@example.com");
        e.setHintTextColor(p.subtle);
        e.setBackground(UiStyle.sharpBox(p.surface, p.fieldLine, dp(1)));
        e.setPadding(dp(12), 0, dp(12), 0);
        e.setText(value);
        e.setContentDescription("Their email address");
        e.setImeOptions(EditorInfo.IME_ACTION_DONE);
        row.addView(e, new LinearLayout.LayoutParams(0, dp(45), 1f));

        Button inviteBtn = new Button(ctx);
        inviteBtn.setText("Invite");
        UiStyle.stylePrimaryButton(inviteBtn, ctx, p, fonts);
        inviteBtn.setPadding(dp(16), 0, dp(16), 0);
        inviteBtn.setMinWidth(0);
        inviteBtn.setMinimumWidth(0);
        inviteBtn.setOnClickListener(v -> submit());
        Runnable syncEnabled = () -> {
            boolean ok = !busy && !e.getText().toString().trim().isEmpty();
            inviteBtn.setEnabled(ok);
            inviteBtn.setAlpha(ok ? 1f : .5f);
        };
        syncEnabled.run();
        e.addTextChangedListener(new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) { syncEnabled.run(); }
            @Override public void afterTextChanged(android.text.Editable s) {}
        });
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(45));
        blp.leftMargin = dp(8);
        row.addView(inviteBtn, blp);

        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rlp.topMargin = dp(8);
        rlp.bottomMargin = dp(8);
        body.addView(row, rlp);
        return e;
    }

    private LinearLayout actionRow(int top) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(top);
        actionBar.addView(row, lp);
        return row;
    }

    private void addPeople() {
        LinearLayout list = new LinearLayout(ctx);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setContentDescription(category ? "People in this category" : "People on this list");
        list.addView(personRow("You", null, "Owner", null, false, true));
        if (people == null || people.length() == 0) {
            list.addView(personRow(null, null, people == null ? "Loading…" : "Nobody else yet.", null, false, false));
        } else {
            for (int i = 0; i < people.length(); i++) {
                JSONObject m = people.optJSONObject(i);
                if (m == null) continue;
                String state = m.optString("state");
                String label;
                switch (state) {
                    case "accepted": label = category ? "In the category" : "On the list"; break;
                    case "invited": label = "Invited"; break;
                    case "missing": label = category ? "Not in the category" : "Not on the list"; break;
                    case "removing": label = "Being removed…"; break;
                    case "pending": label = "Not on Noticas yet"; break;
                    default: label = "";
                }
                String name = m.optString("name"), mail = m.optString("email");
                boolean lit = !highlight.isEmpty() && highlight.equalsIgnoreCase(mail);
                LinearLayout.LayoutParams rl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                if (lit) rl.leftMargin = rl.rightMargin = -dp(8);
                list.addView(personRow(name.isEmpty() ? mail : name, name.isEmpty() ? null : mail, label,
                        ("removing".equals(state) || removing) ? null : m, lit, false), rl);
            }
        }
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(12);
        lp.bottomMargin = dp(12);
        body.addView(list, lp);
    }

    /** .share-person: the name over its address, the state pill on the right and Remove after it, a rule under it. */
    private View personRow(String who, String address, String state, JSONObject person, boolean highlighted, boolean isOwnerRow) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(highlighted ? dp(8) : 0, dp(8), highlighted ? dp(8) : 0, dp(8));
        android.graphics.drawable.LayerDrawable bg = new android.graphics.drawable.LayerDrawable(new android.graphics.drawable.Drawable[] {
                new ColorDrawable(highlighted ? p.hoverHighlight : 0), new ColorDrawable(p.line)});
        bg.setLayerInsetTop(1, 0);
        bg.setLayerGravity(1, Gravity.BOTTOM | Gravity.FILL_HORIZONTAL);
        bg.setLayerHeight(1, dp(1));
        row.setBackground(bg);
        if (who != null) {
            LinearLayout names = new LinearLayout(ctx);
            names.setOrientation(LinearLayout.VERTICAL);
            TextView n = text(who, 13, p.foreground);
            if (isOwnerRow) n.setTypeface(fonts.semiBold);
            names.addView(n);
            if (address != null) names.addView(text(address, 12, p.muted));
            row.addView(names, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        } else {
            row.addView(new View(ctx), new LinearLayout.LayoutParams(0, 1, 1f));
        }
        TextView s = text(state, 13, p.muted);
        s.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        if (who != null && !state.isEmpty()) {
            s.setBackground(UiStyle.sharpBox(p.surface, p.line, dp(1)));
            s.setPadding(dp(6), dp(2), dp(6), dp(2));
        }
        LinearLayout.LayoutParams sl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        sl.leftMargin = dp(10);
        row.addView(s, sl);
        if (person != null) {
            Button remove = textButton("Remove", p.foreground);
            remove.setTypeface(fonts.regular);
            remove.setPaintFlags(remove.getPaintFlags() | android.graphics.Paint.UNDERLINE_TEXT_FLAG);
            remove.setPadding(dp(6), 0, dp(6), 0);
            remove.setContentDescription("Remove " + (who != null ? who : ""));
            remove.setOnClickListener(v -> confirmRemove(person));
            LinearLayout.LayoutParams rl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(32));
            rl.leftMargin = dp(6);
            rl.rightMargin = -dp(6);
            row.addView(remove, rl);
        }
        return row;
    }

    private void loadPeople() {
        try {
            JSONObject load = category
                    ? new JSONObject().put("type", "category_members").put("sharedCategoryId", sharedId)
                    : new JSONObject().put("type", "list_members").put("sharedId", sharedId);
            host.runShareAction(load, r -> {
                if (!dialog.isShowing()) return;
                if (!r.optBoolean("ok")) {
                    people = new JSONArray();
                    render();
                    showError(r.optString("error", "Couldn’t reach Noticas. Check your connection and try again."));
                    return;
                }
                owner = r.optBoolean("isOwner", owner);
                if (!owner) {
                    String who = person(r.optString("ownerName"), r.optString("ownerEmail"));
                    boolean handedOver = r.optBoolean("handedOver", false);
                    from = category || who.isEmpty() ? who
                            : (handedOver ? who + " took over this list." : who + " shared this list with you.");
                }
                people = r.optJSONArray("members");
                if (people == null) people = new JSONArray();
                render();
            });
        } catch (JSONException ignored) {}
    }

    private void submit() {
        if (busy || email == null) return;
        String address = email.getText().toString().trim();
        if (address.isEmpty() || !address.contains("@")) {
            showError("Enter an email address.");
            email.requestFocus();
            return;
        }
        if (people != null) {
            for (int i = 0; i < people.length(); i++) {
                JSONObject m = people.optJSONObject(i);
                if (m == null || !address.equalsIgnoreCase(m.optString("email"))) continue;
                String who = person(m.optString("name"), m.optString("email"));
                String st = m.optString("state");
                highlight = address;
                notice = "accepted".equals(st) ? who + " is already on this " + (category ? "category." : "list.")
                        : "pending".equals(st) ? who + " is already invited. They are not on Noticas yet: once they sign up with this address, the " + (category ? "category" : "list") + " reaches them."
                        : who + " is already invited. The " + (category ? "category" : "list") + " reaches them once they accept.";
                render();
                return;
            }
        }
        busy = true;
        String name = ownName != null ? ownName.getText().toString().trim() : "";
        Runnable invite = () -> {
            try {
                JSONObject a = category
                        ? (shared() ? new JSONObject().put("type", "invite_category").put("sharedCategoryId", sharedId)
                                : new JSONObject().put("type", "share_category").put("categoryId", listId))
                        : shared()
                        ? new JSONObject().put("type", "invite_list").put("sharedId", sharedId)
                        : new JSONObject().put("type", "share_list").put("listId", listId);
                a.put("email", address);
                if (!category) a.put("role", "editor");
                host.runShareAction(a, r -> {
                    busy = false;
                    if (!dialog.isShowing()) return;
                    if (!r.optBoolean("ok")) {
                        render();
                        showError(r.optString("error", "Couldn’t reach Noticas. Check your connection and try again."));
                        return;
                    }
                    if (!shared()) sharedId = r.optString(category ? "sharedCategoryId" : "sharedId", sharedId);
                    owner = true;
                    String st = r.optString("inviteStatus", "invited");
                    notice = "pending".equals(st)
                            ? "Invited. They are not on Noticas yet: once they sign up with this address, the " + (category ? "category" : "list") + " reaches them."
                            : "Invite sent.";
                    highlight = address;
                    if (email != null) email.setText("");
                    render();
                    loadPeople();
                });
            } catch (JSONException ignored) { busy = false; }
        };
        if (!name.isEmpty()) {
            try {
                host.runShareAction(new JSONObject().put("type", "account_set_name").put("name", name), r -> invite.run());
            } catch (JSONException e) { invite.run(); }
        } else {
            invite.run();
        }
        render();
    }

    private void confirmRemove(JSONObject person) {
        String who = person(person.optString("name"), person.optString("email"));
        boolean pending = "pending".equals(person.optString("state"));
        if (category) {
            // Taking someone off the category takes every list in it from them, so it is asked first, as the web's is.
            UiStyle.showConfirmDialog(ctx, p, fonts, "Remove this person?",
                    pending ? "The invite to “" + listName + "” for " + person.optString("email") + " will be cancelled. They are not told."
                            : who + " will lose access to “" + listName + "” and every list in it, and they will go from their board.",
                    "Cancel", "Remove", true, () -> {
                        try {
                            removing = true;
                            render();
                            host.runShareAction(new JSONObject().put("type", "remove_category_member")
                                    .put("sharedCategoryId", sharedId).put("memberId", person.optString("id")), r -> {
                                removing = false;
                                if (!dialog.isShowing()) return;
                                if (!r.optBoolean("ok")) {
                                    render();
                                    showError(r.optString("error", "Couldn’t reach Noticas. Check your connection and try again."));
                                    return;
                                }
                                highlight = "";
                                boolean last = people != null && people.length() <= 1;
                                notice = last
                                        ? "Removed. The category is no longer shared with anyone."
                                        : "Removed from the category.";
                                people = null;
                                if (last) sharedId = "";
                                render();
                                if (shared()) loadPeople();
                            });
                        } catch (JSONException ignored) {}
                    });
            return;
        }
        UiStyle.showConfirmDialog(ctx, p, fonts, "Remove this person?",
                pending ? "The invite to “" + listName + "” for " + person.optString("email") + " will be cancelled. They are not told."
                        : who + " will lose access to “" + listName + "”, and it will go from their board. They are told that it is no longer shared with them.",
                "Cancel", "Remove", true, () -> {
                    try {
                        removing = true;
                        render();
                        host.runShareAction(new JSONObject().put("type", "remove_list_member")
                                .put("sharedId", sharedId).put("memberId", person.optString("id")), r -> {
                            removing = false;
                            if (!dialog.isShowing()) return;
                            if (!r.optBoolean("ok")) {
                                render();
                                showError(r.optString("error", "Couldn’t reach Noticas. Check your connection and try again."));
                                return;
                            }
                            highlight = "";
                            boolean last = people != null && people.length() <= 1;
                            notice = last
                                    ? "Removed. The list is no longer shared with anyone." : "Removed from the list.";
                            if (last) sharedId = "";
                            people = null;
                            render();
                            if (shared()) loadPeople();
                        });
                    } catch (JSONException ignored) {}
                });
    }

    private void confirmStopSharing() {
        String bodyText = category
                ? "Everyone else will lose access to “" + listName + "” and every list in it, and it will become your own category again."
                : "Everyone else will lose access to “" + listName + "”, and it will become your own list again.";
        UiStyle.showConfirmDialog(ctx, p, fonts, "Stop sharing?", bodyText, "Cancel", "Stop sharing", true, () -> {
            if (people == null || removing) return;
            java.util.List<String> memberIds = new java.util.ArrayList<>();
            for (int i = 0; i < people.length(); i++) {
                JSONObject m = people.optJSONObject(i);
                if (m != null && !"removing".equals(m.optString("state"))) {
                    String mid = m.optString("id");
                    if (!mid.isEmpty()) memberIds.add(mid);
                }
            }
            if (memberIds.isEmpty()) return;
            removing = true;
            render();
            removeSequentially(memberIds, 0);
        });
    }

    private void removeSequentially(java.util.List<String> memberIds, int index) {
        if (index >= memberIds.size() || !shared()) {
            removing = false;
            if (!dialog.isShowing()) return;
            highlight = "";
            sharedId = "";
            people = null;
            notice = category
                    ? "Removed. The category is no longer shared with anyone."
                    : "Removed. The list is no longer shared with anyone.";
            render();
            return;
        }
        try {
            JSONObject req = category
                    ? new JSONObject().put("type", "remove_category_member").put("sharedCategoryId", sharedId).put("memberId", memberIds.get(index))
                    : new JSONObject().put("type", "remove_list_member").put("sharedId", sharedId).put("memberId", memberIds.get(index));
            host.runShareAction(req, r -> {
                if (!r.optBoolean("ok")) {
                    removing = false;
                    if (dialog.isShowing()) {
                        render();
                        showError(r.optString("error", "Couldn’t reach Noticas. Check your connection and try again."));
                        loadPeople();
                    }
                    return;
                }
                removeSequentially(memberIds, index + 1);
            });
        } catch (JSONException ignored) {
            removing = false;
        }
    }

    private void showError(String message) {
        if (error == null) return;
        error.setText(message);
        error.setVisibility(View.VISIBLE);
    }

    private static String person(String name, String email) {
        return !name.isEmpty() && !email.isEmpty() ? name + " (" + email + ")" : !name.isEmpty() ? name : email;
    }

    // ---- views ----

    private TextView addText(String s, int top) {
        TextView t = text(s, 13, p.muted);
        UiStyle.cssLines(t, 13 * 1.45f);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(top);
        body.addView(t, lp);
        return t;
    }

    private EditText field(String label, String hint, int type, String value) {
        TextView l = text(label, 13, p.foreground);
        UiStyle.cssLines(l, 13 * 1.3f);
        LinearLayout.LayoutParams ll = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ll.topMargin = dp(12);
        body.addView(l, ll);
        EditText e = new EditText(ctx);
        e.setSingleLine(true);
        e.setInputType(type);
        e.setTypeface(fonts.regular);
        e.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        e.setTextColor(p.foreground);
        if (hint != null) e.setHint(hint);
        e.setHintTextColor(p.subtle);
        e.setBackground(UiStyle.sharpBox(p.surface, p.fieldLine, dp(1)));
        e.setPadding(dp(12), 0, dp(12), 0);
        e.setText(value);
        e.setContentDescription(label);
        e.setImeOptions(EditorInfo.IME_ACTION_NEXT);
        LinearLayout.LayoutParams el = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(49));
        el.topMargin = dp(8);
        el.bottomMargin = dp(12);
        body.addView(e, el);
        return e;
    }

    private TextView text(String s, int size, int color) {
        TextView t = new TextView(ctx);
        t.setText(s);
        t.setTypeface(fonts.regular);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, size);
        t.setTextColor(color);
        return t;
    }

    private Button textButton(String label, int color) {
        Button b = new Button(ctx);
        b.setText(label);
        UiStyle.styleTextButton(b, ctx, color, fonts);
        b.setTypeface(fonts.regular);
        b.setPadding(0, 0, 0, 0);
        b.setMinHeight(0);
        b.setMinimumHeight(0);
        return b;
    }

    private Button primary(String label, View.OnClickListener l) {
        Button b = new Button(ctx);
        b.setText(label);
        UiStyle.stylePrimaryButton(b, ctx, p, fonts);
        b.setPadding(dp(20), 0, dp(20), 0);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setOnClickListener(l);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(43));
        lp.leftMargin = dp(8);
        actions.addView(b, lp);
        return b;
    }

    private int dp(float v) { return UiStyle.dp(ctx, v); }
}
