package com.grupico.noticas;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.animation.OvershootInterpolator;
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
        if (off != null) off.setBackground(UiStyle.pressedSquare(palette));
        FrameLayout on = categoryId != null ? dropPills.get(categoryId) : null;
        if (on != null) on.setBackgroundColor(palette.hoverHighlight);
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
        setBackgroundColor(palette.background);

        if (!isShownOnPhone(categories, tabletMode)) {
            setVisibility(GONE);
            row.removeAllViews();
            return;
        }
        setVisibility(VISIBLE);
        row.removeAllViews();
        dropPills.clear();
        dropTargetId = null;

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

        Context ctx = getContext();
        int slotH = UiStyle.dp(ctx, 56);
        int pillW = UiStyle.dp(ctx, 46);
        int pillH = UiStyle.dp(ctx, 40);

        for (JSONObject cat : visible) {
            final String cid = cat.optString("id");
            final String cname = cat.optString("name", "Category");
            boolean isActive = cid.equals(lastSelectedId);
            boolean overdue = ReminderFormatter.categoryHasOverdue(cat, nowMs);

            FrameLayout slot = new FrameLayout(ctx);
            slot.setClickable(true);
            slot.setFocusable(true);
            slot.setContentDescription(cname);

            FrameLayout pill = new FrameLayout(ctx);
            View highlight = new View(ctx);
            if (isActive) {
                highlight.setBackgroundColor(palette.selection);
                pill.addView(highlight, new FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
            } else {
                // Another category's tab lights --hover while pressed.
                pill.setDuplicateParentStateEnabled(true);
                pill.setBackground(UiStyle.pressedSquare(palette));
            }
            NoticasIcons.IconView icon = new NoticasIcons.IconView(
                    ctx, NoticasIcons.resolveCategoryIcon(cat), 22f,
                    isActive ? palette.foreground : palette.muted);
            FrameLayout.LayoutParams ilp = new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
            pill.addView(icon, ilp);

            if (overdue) {
                View dot = new View(ctx);
                dot.setBackgroundColor(palette.danger);
                FrameLayout.LayoutParams dlp = new FrameLayout.LayoutParams(UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 6));
                dlp.gravity = Gravity.TOP | Gravity.START;
                dlp.leftMargin = UiStyle.dp(ctx, 4);
                dlp.topMargin = UiStyle.dp(ctx, 4);
                pill.addView(dot, dlp);
            }

            slot.addView(pill, new FrameLayout.LayoutParams(pillW, pillH, Gravity.CENTER));
            slot.setTag(cid);
            if (!isActive) dropPills.put(cid, pill);

            if (isActive && selectionChanged) pulse(highlight, icon);

            slot.setOnClickListener(v -> {
                if (hapticsEnabled) v.performHapticFeedback(UiStyle.haptic("step"));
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
            moreSlot.setContentDescription("More categories");

            NoticasIcons.IconView dots = new NoticasIcons.IconView(ctx, "dots", 22f, palette.muted);
            moreSlot.addView(dots, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER));

            if (hiddenOverdue) {
                View dot = new View(ctx);
                dot.setBackgroundColor(palette.danger);
                FrameLayout.LayoutParams dlp = new FrameLayout.LayoutParams(UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 6));
                dlp.gravity = Gravity.TOP | Gravity.START;
                dlp.leftMargin = UiStyle.dp(ctx, 12);
                dlp.topMargin = UiStyle.dp(ctx, 12);
                moreSlot.addView(dot, dlp);
            }

            final List<JSONObject> overflowCopy = new ArrayList<>(hidden);
            moreSlot.setOnClickListener(v -> {
                if (hapticsEnabled) v.performHapticFeedback(UiStyle.haptic("step"));
                listener.onMoreCategories(v, overflowCopy);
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

    // category-bar.js select: the new tab's highlight swells in from the middle (.6 → 1.08 → 1, fading in) while its
    // icon grows (1 → 1.16 → 1), both peaking at 90ms of 340ms, then settling.
    private static final android.view.animation.Interpolator PULSE_OUT =
            new android.view.animation.PathInterpolator(.2f, .7f, .3f, 1f);
    private static final android.view.animation.Interpolator PULSE_SETTLE =
            new android.view.animation.PathInterpolator(.4f, 0f, .2f, 1f);

    private static void pulse(View highlight, View icon) {
        final float peak = 90f / 340f;
        android.animation.ValueAnimator a = android.animation.ValueAnimator.ofFloat(0f, 1f);
        a.setDuration(340);
        a.setInterpolator(null);
        a.addUpdateListener(v -> {
            float t = (float) v.getAnimatedValue();
            float hs, is, alpha;
            if (t < peak) {
                float k = PULSE_OUT.getInterpolation(t / peak);
                hs = .6f + (1.08f - .6f) * k;
                is = 1f + .16f * k;
                alpha = k;
            } else {
                float k = PULSE_SETTLE.getInterpolation((t - peak) / (1f - peak));
                hs = 1.08f + (1f - 1.08f) * k;
                is = 1.16f + (1f - 1.16f) * k;
                alpha = 1f;
            }
            highlight.setScaleX(hs);
            highlight.setScaleY(hs);
            highlight.setAlpha(alpha);
            icon.setScaleX(is);
            icon.setScaleY(is);
        });
        a.start();
    }
}
