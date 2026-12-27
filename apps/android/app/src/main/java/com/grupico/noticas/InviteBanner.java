package com.grupico.noticas;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.PathInterpolator;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/**
 * The web's #share-invite: one invite at a time floats at the top of the board, under the list tabs, with Accept and
 * Decline (Take over / No thanks for a list someone hands over). An arriving invite slides down, pulses twice on
 * its accent halo and chimes. What the answer did then shows in its place for six seconds, with Show to open an
 * accepted list.
 */
final class InviteBanner extends LinearLayout {
    interface Host {
        JSONObject currentBoard();
        void runShareAction(JSONObject action, Consumer<JSONObject> onResult);
        void showList(String categoryId, String listId);
        void actionError(String message);
        boolean haptics();
        /** Asked after an answer, so the board checks for the next invite. */
        void recheck();
        /** Once an accepted invite's answer has been seen: the web's offerAccountName. */
        void offerAccountName();
    }

    private static final int ANSWER_MS = 6000;
    private static final int ENTER_MS = 260;

    private final Host host;
    private ThemePalette p;
    private UiStyle.Fonts fonts;
    private final TextView text;
    private final LinearLayout buttons;
    private final List<JSONObject> offers = new ArrayList<>();
    private String[] answer;            // message, sharedId (or null)
    private String key = "";
    private boolean busy;
    // Whether the answer showing accepted a list or category (not a handover): the name is offered after it.
    private boolean answerAccepted;
    private final Runnable endAnswer = this::endAnswer;

    private void endAnswer() {
        boolean offer = answer != null && answerAccepted;
        answer = null;
        refresh();
        if (offer) host.offerAccountName();
    }

    // The pulse (share-invite-pulse): a ring's spread and opacity and a tint over the banner.
    private final Paint ring = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint tint = new Paint();
    private float pulseSpread, pulseRing, pulseTint;
    private ValueAnimator pulse;

    InviteBanner(Context ctx, ThemePalette palette, UiStyle.Fonts fonts, Host host) {
        super(ctx);
        this.host = host;
        setOrientation(VERTICAL);
        setWillNotDraw(false);
        setVisibility(GONE);
        setClickable(true);
        setPadding(dp(16), 0, dp(16), dp(12));
        text = new TextView(ctx);
        text.setPadding(0, dp(10), 0, dp(10));
        addView(text, new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        buttons = new LinearLayout(ctx);
        buttons.setOrientation(HORIZONTAL);
        LayoutParams bl = new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        addView(buttons, bl);
        ring.setStyle(Paint.Style.STROKE);
        setTheme(palette, fonts);
    }

    void setTheme(ThemePalette palette, UiStyle.Fonts fonts) {
        this.p = palette;
        this.fonts = fonts;
        // .banner-raised: the panel colour and the panel's 2px accent ring.
        setBackground(UiStyle.surfaceBox(p.background, 0, 0, 0, dp(p.surfaceStyle.radiusPanelDp)));
        setElevation(dp(p.surfaceStyle.panelElevationDp));
        text.setTypeface(fonts.regular);
        text.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        text.setTextColor(p.foreground);
        UiStyle.cssLines(text, 13 * 1.4f);
        text.setPadding(0, text.getPaddingTop(), 0, text.getPaddingBottom());
        ((LayoutParams) text.getLayoutParams()).topMargin = dp(10);
        ((LayoutParams) text.getLayoutParams()).bottomMargin = dp(10);
        rebuildButtons();
        invalidate();
    }

    /** The invites waiting, as the core's "offers" gives them: lists, categories and lists handed over. */
    void setOffers(JSONObject resp) {
        offers.clear();
        add(resp.optJSONArray("listOffers"), "list");
        add(resp.optJSONArray("categoryOffers"), "category");
        add(resp.optJSONArray("handoverOffers"), "handover");
        refresh();
    }

    void clear() {
        offers.clear();
        answer = null;
        removeCallbacks(endAnswer);
        refresh();
    }

    private void add(JSONArray a, String kind) {
        if (a == null) return;
        for (int i = 0; i < a.length(); i++) {
            JSONObject o = a.optJSONObject(i);
            if (o == null) continue;
            try { o.put("_kind", kind); } catch (JSONException ignored) {}
            offers.add(o);
        }
    }

    private void refresh() {
        String next;
        if (answer != null) {
            next = "answer:" + (answer[1] == null ? "" : answer[1]);
            text.setText(answer[0]);
        } else if (!offers.isEmpty()) {
            JSONObject o = offers.get(0);
            next = "offer:" + o.optString("_kind") + ":" + o.optString("sharedId", o.optString("categoryId"));
            String said = offerText(o);
            if (offers.size() > 1) {
                int n = offers.size() - 1;
                said += " " + n + " more " + (n == 1 ? "invite" : "invites") + " after this one.";
            }
            text.setText(said);
        } else {
            next = "";
        }
        rebuildButtons();
        if (next.isEmpty()) {
            if (getVisibility() == VISIBLE) leave();
            key = "";
            return;
        }
        boolean entering = getVisibility() != VISIBLE || !next.equals(key);
        key = next;
        if (entering) enter(next.startsWith("offer:"));
    }

    private String offerText(JSONObject o) {
        String from = person(o.optString("fromName"), o.optString("from"));
        switch (o.optString("_kind")) {
            case "category": {
                String name = o.optString("name");
                int lists = o.optInt("listCount", -1);
                String who = from.isEmpty() ? "Someone" : from;
                return name.isEmpty() ? who + " shared a category with you."
                        : who + " shared the category “" + name + "” with you"
                        + (lists >= 0 ? ", with " + lists + (lists == 1 ? " list" : " lists") : "") + ".";
            }
            case "handover":
                return (from.isEmpty() ? "Someone" : from) + " asks you to take over “" + o.optString("name")
                        + "”. If you say yes, it is yours, and you decide who it is shared with.";
            default:
                if (o.optBoolean("unnamed")) return (from.isEmpty() ? "Someone" : from) + " invited you to a shared list.";
                return from.isEmpty() ? "Someone shared “" + o.optString("name") + "” with you."
                        : from + " shared “" + o.optString("name") + "” with you.";
        }
    }

    private void rebuildButtons() {
        buttons.removeAllViews();
        if (answer != null) {
            String[] foundList = answer[1] != null ? findList(answer[1]) : null;
            String foundCat = foundList == null && answer.length > 2 && answer[2] != null ? findSharedCategory(answer[2]) : null;
            if (foundList != null || foundCat != null) {
                button("Show", v -> {
                    String[] fl = answer[1] != null ? findList(answer[1]) : null;
                    String fc = fl == null && answer.length > 2 && answer[2] != null ? findSharedCategory(answer[2]) : null;
                    boolean offer = answerAccepted;
                    removeCallbacks(endAnswer);
                    answer = null;
                    refresh();
                    if (fl != null) host.showList(fl[0], fl[1]);
                    else if (fc != null) host.showList(fc, null);
                    if (offer) host.offerAccountName();
                });
            }
        } else if (!offers.isEmpty()) {
            JSONObject first = offers.get(0);
            boolean handover = "handover".equals(first.optString("_kind"));
            JSONObject board = host.currentBoard();
            JSONArray cats = board != null ? ArchivedCategories.destinations(board.optJSONArray("categories"), null) : null;
            boolean picksCategory = "list".equals(first.optString("_kind")) && cats != null && cats.length() >= 2;
            button(handover ? "Take over" : picksCategory ? "Accept ▾" : "Accept", this::accept);
            button(handover ? "No thanks" : "Decline", v -> answer(false, null));
            if (!handover && !first.optString("fromId").isEmpty()) {
                button("Block", v -> blockSender());
            }
        }
        buttons.setVisibility(buttons.getChildCount() > 0 ? VISIBLE : GONE);
        setPadding(dp(16), 0, dp(12), buttons.getChildCount() > 0 ? dp(16) : 0);
    }

    private void button(String label, OnClickListener l) {
        TextView b = new TextView(getContext());
        b.setText(label);
        b.setTypeface(fonts.semiBold);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        b.setTextColor(p.foreground);
        b.setGravity(Gravity.CENTER);
        b.setPadding(dp(14), 0, dp(14), 0);
        int border = (p.foreground & 0x00FFFFFF) | 0x66000000;
        int pressedFill = (p.foreground & 0x00FFFFFF) | 0x24000000;
        android.graphics.drawable.StateListDrawable bg = new android.graphics.drawable.StateListDrawable();
        bg.addState(new int[]{android.R.attr.state_pressed}, UiStyle.controlBox(getContext(), p, pressedFill, border, 1f));
        bg.addState(new int[]{}, UiStyle.controlBox(getContext(), p, 0, border, 1f));
        b.setBackground(bg);
        b.setClickable(true);
        b.setFocusable(true);
        b.setAccessibilityDelegate(new View.AccessibilityDelegate() {
            @Override public void onInitializeAccessibilityNodeInfo(View host, android.view.accessibility.AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                info.setClassName(android.widget.Button.class.getName());
            }
        });
        b.setOnClickListener(v -> {
            if (host.haptics()) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            l.onClick(v);
        });
        LayoutParams lp = new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(40));
        if (buttons.getChildCount() > 0) lp.leftMargin = dp(12);
        buttons.addView(b, lp);
    }

    /** Accept asks which category the list goes in when there is more than one (the web's share-accept menu). */
    private void accept(View anchor) {
        if (busy || offers.isEmpty()) return;
        JSONObject o = offers.get(0);
        JSONObject board = host.currentBoard();
        JSONArray cats = board != null ? ArchivedCategories.destinations(board.optJSONArray("categories"), null) : null;
        if (!"list".equals(o.optString("_kind")) || cats == null || cats.length() < 2) {
            answer(true, null);
            return;
        }
        PopoverMenus.showAcceptToMenu(anchor, cats, board.optString("selectedId"), p, fonts, cid -> answer(true, cid));
    }

    private void blockSender() {
        if (busy || offers.isEmpty()) return;
        JSONObject o = offers.get(0);
        String senderId = o.optString("fromId");
        if (senderId.isEmpty() || "handover".equals(o.optString("_kind"))) return;
        busy = true;
        try {
            JSONObject a = new JSONObject().put("type", "block_sender").put("senderId", senderId);
            host.runShareAction(a, r -> {
                busy = false;
                if (!r.optBoolean("ok")) {
                    host.actionError(r.optString("error", "Couldn’t reach Noticas. Check your connection and try again."));
                    host.recheck();
                    return;
                }
                for (int i = offers.size() - 1; i >= 0; i--) {
                    if (senderId.equals(offers.get(i).optString("fromId"))) offers.remove(i);
                }
                answer = new String[]{"Sender blocked. They can no longer invite you.", null};
                answerAccepted = false;
                refresh();
                announceForAccessibility(answer[0]);
                removeCallbacks(endAnswer);
                postDelayed(endAnswer, ANSWER_MS);
                host.recheck();
            });
        } catch (Exception e) {
            busy = false;
            host.actionError("Couldn’t reach Noticas. Check your connection and try again.");
        }
    }

    private void answer(boolean accept, String categoryId) {
        if (busy || offers.isEmpty()) return;
        JSONObject o = offers.get(0);
        String kind = o.optString("_kind");
        JSONObject board = host.currentBoard();
        String selected = board != null ? board.optString("selectedId") : "";
        if (categoryId == null) categoryId = selected;
        final String into = categoryId;
        busy = true;
        try {
            JSONObject a = new JSONObject().put("type", accept ? "accept_offer" : "decline_offer").put("offerKind", kind);
            if ("category".equals(kind)) a.put("categoryId", o.optString("categoryId"));
            else a.put("sharedId", o.optString("sharedId")).put("unnamed", o.optBoolean("unnamed"));
            if (accept && "list".equals(kind) && !into.isEmpty()) a.put("categoryId", into);
            host.runShareAction(a, r -> {
                busy = false;
                if (!r.optBoolean("ok")) {
                    host.actionError(r.optString("error", "Couldn’t reach Noticas. Check your connection and try again."));
                    host.recheck();
                    return;
                }
                offers.remove(o);
                String name = o.optString("name");
                String message;
                String sid = null;
                String scid = null;
                if ("category".equals(kind)) {
                    boolean waiting = "waiting".equals(r.optString("status"));
                    message = !accept ? "Invite declined."
                            : waiting ? "Accepted. The category will appear on your board once the person who invited you next opens Noticas."
                            : "“" + name + "” is now on your board.";
                    if (accept && !waiting) scid = o.optString("categoryId");
                } else if ("handover".equals(kind)) {
                    message = !accept ? "Declined. The list stays with the person who asked."
                            : "waiting".equals(r.optString("handoverStatus")) ? "Thanks. The list becomes yours as soon as the person who asked opens Noticas."
                            : "“" + name + "” is yours now.";
                    if (accept) sid = o.optString("sharedId");
                } else if (!accept) {
                    message = "Invite declined.";
                } else {
                    sid = o.optString("sharedId");
                    String inName = !into.equals(selected) ? categoryName(into) : null;
                    message = o.optBoolean("unnamed")
                            ? "Accepted. The list will appear on your board once " + (person(o.optString("fromName"), o.optString("from")).isEmpty()
                                    ? "the person who invited you" : person(o.optString("fromName"), o.optString("from"))) + " next opens Noticas."
                            : inName != null ? "“" + name + "” is now in “" + inName + "”." : "“" + name + "” is now on your board.";
                }
                answer = new String[] {message, sid, scid};
                answerAccepted = accept && !"handover".equals(kind);
                removeCallbacks(endAnswer);
                postDelayed(endAnswer, ANSWER_MS);
                refresh();
                host.recheck();
            });
        } catch (JSONException e) {
            busy = false;
        }
    }

    private String categoryName(String id) {
        JSONObject board = host.currentBoard();
        JSONArray cats = board != null ? board.optJSONArray("categories") : null;
        if (cats == null) return null;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            if (c != null && id.equals(c.optString("id"))) return c.optString("name");
        }
        return null;
    }

    /** The board category ID for a shared category, once it is on the board. */
    private String findSharedCategory(String sharedCategoryId) {
        JSONObject board = host.currentBoard();
        JSONArray cats = board != null ? board.optJSONArray("categories") : null;
        if (cats == null) return null;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            if (c != null && sharedCategoryId.equals(c.optString("sharedCategoryId"))) return c.optString("id");
        }
        return null;
    }

    /** The category and list that hold a shared list, once it is on the board. */
    private String[] findList(String sharedId) {
        JSONObject board = host.currentBoard();
        JSONArray cats = board != null ? board.optJSONArray("categories") : null;
        if (cats == null) return null;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            JSONArray lists = c != null ? c.optJSONArray("lists") : null;
            if (lists == null) continue;
            for (int j = 0; j < lists.length(); j++) {
                JSONObject l = lists.optJSONObject(j);
                if (l != null && sharedId.equals(l.optString("sharedId"))) return new String[] {c.optString("id"), l.optString("id")};
            }
        }
        return null;
    }

    private static String person(String name, String email) {
        return UiStyle.formatPerson(name, email);
    }

    // ---- motion ----

    /** banner-enter from 12px above; an invite then pulses and chimes (share-invite-pulse with sounds.js shareInvite). */
    private void enter(boolean offer) {
        animate().cancel();
        setVisibility(VISIBLE);
        setAlpha(0f);
        setTranslationY(-dp(12));
        animate().alpha(1f).translationY(0f).setDuration(ENTER_MS)
                .setInterpolator(UiStyle.EASE).start();
        if (!offer) return;
        Sounds.play("shareInvite", ENTER_MS);
        if (pulse != null) pulse.cancel();
        pulse = ValueAnimator.ofFloat(0f, 1f);
        pulse.setDuration(800);
        pulse.setStartDelay(ENTER_MS);
        pulse.addUpdateListener(a -> {
            float t = (float) a.getAnimatedValue();
            // Keyframes 0, 5, 14, 22, 100%, each eased out: spread px, ring opacity, tint opacity.
            float[] at = {0f, .05f, .14f, .22f, 1f};
            float[][] v = {{2, 0, 0}, {6, .32f, .10f}, {3, .14f, .04f}, {9, .40f, .16f}, {2, 0, 0}};
            int k = 0;
            while (k < 3 && t > at[k + 1]) k++;
            float f = (t - at[k]) / (at[k + 1] - at[k]);
            f = 1f - (1f - f) * (1f - f); // ease-out
            pulseSpread = v[k][0] + (v[k + 1][0] - v[k][0]) * f;
            pulseRing = v[k][1] + (v[k + 1][1] - v[k][1]) * f;
            pulseTint = v[k][2] + (v[k + 1][2] - v[k][2]) * f;
            invalidate();
        });
        pulse.start();
    }

    private void leave() {
        animate().cancel();
        if (pulse != null) pulse.cancel();
        pulseRing = pulseTint = 0;
        animate().alpha(0f).translationY(-dp(12)).setDuration(200)
                .setInterpolator(UiStyle.SHEET_EXIT)
                .withEndAction(() -> {
                    setVisibility(GONE);
                    setAlpha(1f);
                    setTranslationY(0f);
                }).start();
    }

    @Override
    protected void onDraw(Canvas c) {
        super.onDraw(c);
        float w = getWidth(), h = getHeight();
        if (pulseTint > 0) {
            tint.setColor((p.accent & 0x00FFFFFF) | (Math.round(pulseTint * 255) << 24));
            float r = dp(p.surfaceStyle.radiusPanelDp);
            if (r > 0f) c.drawRoundRect(0, 0, w, h, r, r, tint);
            else c.drawRect(0, 0, w, h, tint);
        }
    }

    @Override
    public void draw(Canvas c) {
        // The panel's ring (--panel-shadow) and the pulse's halo, outside the banner.
        float density = getResources().getDisplayMetrics().density;
        float r = dp(p.surfaceStyle.radiusPanelDp);
        float bw = p.surfaceStyle.panelBorderDp * density;
        if (bw > 0f) {
            float half = bw * 0.5f;
            ring.setColor(p.panelBorder);
            ring.setStrokeWidth(bw);
            if (r > 0f) c.drawRoundRect(-half, -half, getWidth() + half, getHeight() + half, r + half, r + half, ring);
            else c.drawRect(-half, -half, getWidth() + half, getHeight() + half, ring);
        }
        if (pulseRing > 0) {
            float s = pulseSpread * density;
            ring.setColor((p.accent & 0x00FFFFFF) | (Math.round(pulseRing * 255) << 24));
            ring.setStrokeWidth(s);
            if (r > 0f) c.drawRoundRect(-s / 2, -s / 2, getWidth() + s / 2, getHeight() + s / 2, r + s / 2, r + s / 2, ring);
            else c.drawRect(-s / 2, -s / 2, getWidth() + s / 2, getHeight() + s / 2, ring);
        }
        super.draw(c);
    }

    private int dp(float v) { return UiStyle.dp(getContext(), v); }
}
