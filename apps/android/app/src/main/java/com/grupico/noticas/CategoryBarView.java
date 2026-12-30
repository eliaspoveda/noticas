package com.grupico.noticas;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.Choreographer;
import android.widget.FrameLayout;
import android.widget.LinearLayout;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Thumb-friendly bottom category icon bar (`nav.category-bar` from `packages/board/src/category-bar.js`):
 * - Hidden when there are fewer than 2 categories or on wide tablet screens.
 * - 56dp height (+ system bottom gesture-bar inset) in `--paper`, 1dp top hairline in `--panel-line`.
 * - Icon-only 22x22dp slots (min 56dp/slot); overflow categories move behind `⋯` while keeping the active category visible.
 * - Active tab shows a sharp 46x40dp `--selected` fill; long-pressing any tab opens Manage categories.
 */
final class CategoryBarView extends LinearLayout {
    interface Listener {
        void onSelectCategory(String categoryId);
        void onMoreCategories(View anchor, List<JSONObject> overflowCategories);
        void onManageCategories();
    }

    private final float density;
    private final Listener listener;
    private final LinearLayout row;
    private final Paint hairlinePaint = new Paint();

    private ThemePalette palette;
    private boolean hapticsEnabled = true;
    private int bottomInsetPx = 0;
    private String lastSelectedId = "";
    // What the tabs were last drawn from: a render that changes none of it leaves them, and a pulse playing on them,
    // alone.
    private String shownSignature;
    // The categories behind More, as the last render had them.
    private List<JSONObject> overflowCategories = new ArrayList<>();
    // The icon's pulse, kept apart from the view it plays on so a redraw of the tabs carries it on: the category it
    // plays for, when it started (-1 while waiting for its first frame), whether it waits for a frame to be drawn
    // first, and the icon it plays on now.
    private String pulseId;
    private long pulseStartNanos = -1;
    private boolean pulseAfterDraw;
    private View pulseIcon;
    private boolean pulseFrameQueued;

    CategoryBarView(Context ctx, ThemePalette palette, Listener listener) {
        super(ctx);
        this.density = ctx.getResources().getDisplayMetrics().density;
        this.palette = palette;
        this.listener = listener;

        setOrientation(VERTICAL);
        setWillNotDraw(false);
        hairlinePaint.setStyle(Paint.Style.FILL);
        hairlinePaint.setColor(palette.selection);

        row = new LinearLayout(ctx);
        row.setOrientation(HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        int sidePad = UiStyle.dp(ctx, 4);
        row.setPadding(sidePad, 0, sidePad, 0);
        addView(row, new LayoutParams(LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 56)));
    }

    void setBottomInset(int insetPx) {
        if (this.bottomInsetPx != insetPx) {
            this.bottomInsetPx = insetPx;
            setPadding(0, 0, 0, insetPx);
        }
    }

    // ---- A task dragged over a category (category-carry.js categoryTargetAt, .task-drop-target) ----
    private final java.util.Map<String, FrameLayout> dropPills = new java.util.HashMap<>();
    private String dropTargetId;

    /** The id of the category whose tab is under the screen point, or null. */
    String categoryIdAt(float rawX, float rawY) {
        if (getVisibility() != VISIBLE) return null;
        int[] loc = new int[2];
        for (int i = 0; i < row.getChildCount(); i++) {
            View t = row.getChildAt(i);
            if (!(t.getTag() instanceof String)) continue;
            t.getLocationOnScreen(loc);
            if (rawX >= loc[0] && rawX < loc[0] + t.getWidth() && rawY >= loc[1] && rawY < loc[1] + t.getHeight()) {
                return (String) t.getTag();
            }
        }
        return null;
    }

    /** Lights the tab of the category a dragged task is held over. Null clears it. */
    void setDropTarget(String categoryId) {
        if (java.util.Objects.equals(categoryId, dropTargetId)) return;
        String was = dropTargetId;
        dropTargetId = categoryId;
        FrameLayout off = was != null ? dropPills.get(was) : null;
        if (off != null) off.setBackground(UiStyle.pressedControl(getContext(), palette));
        FrameLayout on = categoryId != null ? dropPills.get(categoryId) : null;
        if (on != null) on.setBackground(UiStyle.controlBox(getContext(), palette, palette.hoverHighlight, 0, 0f));
    }

    void setHapticsEnabled(boolean haptics) {
        this.hapticsEnabled = haptics;
    }

    boolean isShownOnPhone(JSONArray categories, boolean tabletMode) {
        return !tabletMode && categories != null && categories.length() >= 2;
    }

    void update(
            JSONArray categories, String selectedId, int screenWidthDp, boolean tabletMode,
            ThemePalette palette, boolean haptics, long nowMs) {
        this.palette = palette;
        this.hapticsEnabled = haptics;
        this.hairlinePaint.setColor(palette.selection);
        setBackgroundColor(palette.page);

        if (!isShownOnPhone(categories, tabletMode)) {
            setVisibility(GONE);
            row.removeAllViews();
            tabSlots.clear();
            shownSignature = null;
            stopPulse();
            return;
        }
        setVisibility(VISIBLE);

        int total = categories.length();
        int slots = Math.max(2, (screenWidthDp - 8) / 56);
        boolean overflow = total > slots;
        int visibleCount = overflow ? Math.max(1, slots - 1) : total;

        int selectedIdx = 0;
        for (int i = 0; i < total; i++) {
            JSONObject c = categories.optJSONObject(i);
            if (c != null && selectedId != null && selectedId.equals(c.optString("id"))) {
                selectedIdx = i;
                break;
            }
        }

        List<JSONObject> visible = new ArrayList<>();
        List<JSONObject> hidden = new ArrayList<>();
        for (int i = 0; i < total; i++) {
            JSONObject c = categories.optJSONObject(i);
            if (c == null) continue;
            if (i < visibleCount) visible.add(c);
            else hidden.add(c);
        }
        // Keep the active category visible in the last slot when overflowed.
        if (overflow && selectedIdx >= visibleCount && !visible.isEmpty()) {
            JSONObject active = categories.optJSONObject(selectedIdx);
            if (active != null) {
                JSONObject displaced = visible.set(visible.size() - 1, active);
                hidden.remove(active);
                hidden.add(0, displaced);
            }
        }

        boolean selectionChanged = selectedId != null && !selectedId.equals(lastSelectedId);
        lastSelectedId = selectedId != null ? selectedId : "";
        overflowCategories = new ArrayList<>(hidden);

        boolean[] visibleOverdue = new boolean[visible.size()];
        StringBuilder sig = new StringBuilder()
                .append(overflow).append('|')
                .append(palette.page).append(',').append(palette.selection).append(',').append(palette.openCategory).append(',')
                .append(palette.foreground).append(',').append(palette.accentText).append(',').append(palette.quietIcon).append(',')
                .append(palette.danger).append(',').append(palette.hoverHighlight).append(',')
                .append(palette.surfaceStyle.radiusControlDp).append(',')
                .append(palette.surfaceStyle.radiusCheckDp);
        for (int i = 0; i < visible.size(); i++) {
            JSONObject c = visible.get(i);
            visibleOverdue[i] = ReminderFormatter.categoryHasOverdue(c, nowMs);
            sig.append('|').append(signatureOf(c, visibleOverdue[i]));
        }
        sig.append("|more");
        for (JSONObject c : hidden) sig.append('|').append(signatureOf(c, ReminderFormatter.categoryHasOverdue(c, nowMs)));
        String signature = sig.toString();
        if (signature.equals(shownSignature) && tabSlots.size() == visible.size()) {
            if (selectionChanged) {
                dropPills.clear();
                dropTargetId = null;
                if (!lastSelectedId.equals(pulseId)) stopPulse();
                for (TabSlot ts : tabSlots) {
                    boolean isActive = ts.id.equals(lastSelectedId);
                    ts.highlight.setVisibility(isActive ? VISIBLE : GONE);
                    if (isActive) {
                        ts.pill.setDuplicateParentStateEnabled(false);
                        ts.pill.setBackground(null);
                        ts.icon.setTint(palette.openCategoryIcon(ts.archived));
                        startPulse(ts.icon, true);
                    } else {
                        ts.pill.setDuplicateParentStateEnabled(true);
                        ts.pill.setBackground(UiStyle.pressedControl(getContext(), palette));
                        ts.icon.setTint(palette.quietIcon);
                        dropPills.put(ts.id, ts.pill);
                    }
                }
            }
            return;
        }
        shownSignature = signature;
        row.removeAllViews();
        tabSlots.clear();
        dropPills.clear();
        dropTargetId = null;
        if (!lastSelectedId.equals(pulseId)) stopPulse();

        Context ctx = getContext();
        int slotH = UiStyle.dp(ctx, 56);
        int pillW = UiStyle.dp(ctx, 48);
        int pillH = UiStyle.dp(ctx, 40);

        for (int i = 0; i < visible.size(); i++) {
            JSONObject cat = visible.get(i);
            final String cid = cat.optString("id");
            final String cname = cat.optString("name", "Category");
            boolean isActive = cid.equals(lastSelectedId);
            boolean overdue = visibleOverdue[i];

            FrameLayout slot = new FrameLayout(ctx);
            slot.setClickable(true);
            slot.setFocusable(true);
            boolean archived = ArchivedCategories.isArchived(cat);
            slot.setContentDescription(archived ? cname + ", Archived" : cname);

            FrameLayout pill = new FrameLayout(ctx);
            View highlight = new View(ctx);
            highlight.setBackground(UiStyle.controlBox(ctx, palette, palette.openCategory, 0, 0f));
            highlight.setVisibility(isActive ? VISIBLE : GONE);
            pill.addView(highlight, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
            if (!isActive) {
                // Another category's tab lights --hover-highlight while pressed.
                pill.setDuplicateParentStateEnabled(true);
                pill.setBackground(UiStyle.pressedControl(ctx, palette));
            }
            NoticasIcons.IconView icon = new NoticasIcons.IconView(
                    ctx, NoticasIcons.resolveCategoryIcon(cat), 24f,
                    isActive ? palette.openCategoryIcon(archived) : palette.quietIcon);
            if (archived) icon.setAlpha(.8f);
            FrameLayout.LayoutParams ilp = new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
            pill.addView(icon, ilp);
            tabSlots.add(new TabSlot(cid, archived, pill, highlight, icon));

            if (overdue) {
                View dot = new View(ctx);
                dot.setBackground(UiStyle.overdueDot(ctx, palette));
                FrameLayout.LayoutParams dlp = new FrameLayout.LayoutParams(UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 6), Gravity.CENTER);
                float dir = getLayoutDirection() == LAYOUT_DIRECTION_RTL ? 1f : -1f;
                dot.setTranslationX(dir * UiStyle.dp(ctx, 13));
                dot.setTranslationY(-UiStyle.dp(ctx, 11));
                pill.addView(dot, dlp);
            }

            slot.addView(pill, new FrameLayout.LayoutParams(pillW, pillH, Gravity.CENTER));
            slot.setTag(cid);
            if (!isActive) dropPills.put(cid, pill);

            if (isActive) {
                if (selectionChanged) startPulse(icon, true);
                else if (lastSelectedId.equals(pulseId)) followPulse(icon);
            }

            slot.setOnClickListener(v -> {
                if (hapticsEnabled) v.performHapticFeedback(UiStyle.haptic("step"));
                // The open category has nothing to open, but its icon still answers the tap.
                if (cid.equals(lastSelectedId)) startPulse(icon, false);
                listener.onSelectCategory(cid);
            });
            slot.setOnLongClickListener(v -> {
                if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
                listener.onManageCategories();
                return true;
            });

            row.addView(slot, new LayoutParams(0, slotH, 1f));
        }

        if (overflow) {
            boolean hiddenOverdue = false;
            for (JSONObject hc : hidden) {
                if (ReminderFormatter.categoryHasOverdue(hc, nowMs)) {
                    hiddenOverdue = true;
                    break;
                }
            }
            FrameLayout moreSlot = new FrameLayout(ctx);
            moreSlot.setClickable(true);
            moreSlot.setFocusable(true);
            moreSlot.setBackground(UiStyle.pressedToolbarSquare(ctx, palette));
            moreSlot.setContentDescription("More categories");

            NoticasIcons.IconView dots = new NoticasIcons.IconView(ctx, "dots", 24f, palette.quietIcon);
            moreSlot.addView(dots, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER));

            if (hiddenOverdue) {
                View dot = new View(ctx);
                dot.setBackground(UiStyle.overdueDot(ctx, palette));
                FrameLayout.LayoutParams dlp = new FrameLayout.LayoutParams(UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 6), Gravity.CENTER);
                float dir = getLayoutDirection() == LAYOUT_DIRECTION_RTL ? 1f : -1f;
                dot.setTranslationX(dir * UiStyle.dp(ctx, 13));
                dot.setTranslationY(-UiStyle.dp(ctx, 11));
                moreSlot.addView(dot, dlp);
            }

            moreSlot.setOnClickListener(v -> {
                if (hapticsEnabled) v.performHapticFeedback(UiStyle.haptic("step"));
                dots.animate().scaleX(1.16f).scaleY(1.16f).setDuration(90)
                        .setInterpolator(UiStyle.EASE)
                        .withEndAction(() -> dots.animate().scaleX(1f).scaleY(1f).setDuration(250)
                                .setInterpolator(UiStyle.EASE).start()).start();
                listener.onMoreCategories(v, overflowCategories);
            });
            moreSlot.setOnLongClickListener(v -> {
                if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
                listener.onManageCategories();
                return true;
            });

            row.addView(moreSlot, new LayoutParams(0, slotH, 1f));
        }

        invalidate();
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        float h = Math.max(1f, density);
        canvas.drawRect(0, 0, getWidth(), h, hairlinePaint);
    }

    // category-bar.js select: the newly opened tab's icon, or the open one's when it is tapped again, grows
    // (1 → 1.16 → 1), peaking at 90ms of 340ms, then settling; the highlight under it shows at once.
    private static final android.view.animation.Interpolator PULSE_OUT =
            new android.view.animation.PathInterpolator(.2f, .7f, .3f, 1f);
    private static final android.view.animation.Interpolator PULSE_SETTLE =
            new android.view.animation.PathInterpolator(.4f, 0f, .2f, 1f);

    private static final long PULSE_NANOS = 340_000_000L;

    private static final class TabSlot {
        final String id;
        final boolean archived;
        final FrameLayout pill;
        final View highlight;
        final NoticasIcons.IconView icon;

        TabSlot(String id, boolean archived, FrameLayout pill, View highlight, NoticasIcons.IconView icon) {
            this.id = id;
            this.archived = archived;
            this.pill = pill;
            this.highlight = highlight;
            this.icon = icon;
        }
    }

    private final List<TabSlot> tabSlots = new ArrayList<>();

    private static String signatureOf(JSONObject c, boolean overdue) {
        return c.optString("id") + ',' + c.optString("name") + ',' + NoticasIcons.resolveCategoryIcon(c) + ','
                + overdue + ',' + ArchivedCategories.isArchived(c);
    }

    // A new selection pulses from its first frame on screen, as the web's does once the switched board is drawn: the
    // frame that draws the new category can take a while, and a clock started before it would skip the swell. A tap
    // on the open category pulses from the next frame.
    private void startPulse(View icon, boolean afterDraw) {
        if (icon == null) return;
        if (pulseIcon != null && pulseIcon != icon) applyPulse(1f);
        pulseId = lastSelectedId;
        pulseStartNanos = -1;
        pulseAfterDraw = afterDraw;
        pulseIcon = icon;
        applyPulse(0f);
        queuePulseFrame();
    }

    // The tabs drawn again mid-pulse: the new icon takes it on where it is.
    private void followPulse(View icon) {
        if (pulseId == null) return;
        pulseIcon = icon;
        applyPulse(pulseStartNanos < 0 ? 0f : Math.min(1f, (System.nanoTime() - pulseStartNanos) / (float) PULSE_NANOS));
    }

    private void stopPulse() {
        if (pulseId != null) applyPulse(1f);
        pulseId = null;
        pulseIcon = null;
    }

    private void queuePulseFrame() {
        if (pulseFrameQueued) return;
        pulseFrameQueued = true;
        Choreographer.getInstance().postFrameCallback(pulseFrame);
    }

    private final Choreographer.FrameCallback pulseFrame = new Choreographer.FrameCallback() {
        // The frame after the one that first draws the new selection: until then the clock waits.
        private boolean drawn;

        @Override public void doFrame(long frameTimeNanos) {
            pulseFrameQueued = false;
            if (pulseId == null) { drawn = false; return; }
            if (pulseStartNanos < 0) {
                if (pulseAfterDraw && !drawn) {
                    drawn = true;
                    queuePulseFrame();
                    return;
                }
                drawn = false;
                pulseStartNanos = frameTimeNanos;
            }
            float t = Math.min(1f, (frameTimeNanos - pulseStartNanos) / (float) PULSE_NANOS);
            applyPulse(t);
            if (t < 1f) queuePulseFrame();
            else {
                pulseId = null;
                pulseIcon = null;
            }
        }
    };

    private void applyPulse(float t) {
        if (pulseIcon == null) return;
        final float peak = 90f / 340f;
        float scale = t < peak
                ? 1f + .16f * PULSE_OUT.getInterpolation(t / peak)
                : 1.16f - .16f * PULSE_SETTLE.getInterpolation((t - peak) / (1f - peak));
        pulseIcon.setScaleX(scale);
        pulseIcon.setScaleY(scale);
    }
}
