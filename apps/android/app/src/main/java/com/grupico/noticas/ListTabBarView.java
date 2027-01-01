package com.grupico.noticas;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Horizontal list navigation bar (`.list-navigation` from `packages/board/src/view.js` & `list-navigation.js`):
 * - Scrollable list tabs with live-interpolating 3dp solid accent underline indicator.
 * - Inline `+` button right after the last tab.
 * - Full-width 1dp bottom hairline in `--panel-line` (`palette.selection`).
 */
public final class ListTabBarView extends LinearLayout {
    interface Listener {
        void onSelectList(int index, String listId);
        void onOpenListMenu(View anchor, String listId);
        void onAddList();
        void onReorderLists();
    }

    private final float density;
    private final Listener listener;
    private final FadingTabScroll scrollView;
    private final TabStripLayout strip;
    private final Paint hairlinePaint = new Paint();

    private final List<FrameLayout> tabViews = new ArrayList<>();
    private final List<TextView> tabLabels = new ArrayList<>();
    private final List<String> tabIds = new ArrayList<>();
    private ThemePalette palette;
    private UiStyle.Fonts fonts;
    private boolean hapticsEnabled = true;
    private int activeIndex = 0;
    private String builtKey;

    ListTabBarView(Context ctx, ThemePalette palette, UiStyle.Fonts fonts, Listener listener) {
        super(ctx);
        this.density = ctx.getResources().getDisplayMetrics().density;
        this.palette = palette;
        this.fonts = fonts;
        this.listener = listener;

        setOrientation(HORIZONTAL);
        setGravity(Gravity.CENTER_VERTICAL);
        setWillNotDraw(false);
        hairlinePaint.setStyle(Paint.Style.FILL);
        hairlinePaint.setColor(palette.selection);

        scrollView = new FadingTabScroll(ctx);
        scrollView.setHorizontalScrollBarEnabled(false);
        scrollView.setOverScrollMode(OVER_SCROLL_NEVER);
        scrollView.setClipToPadding(false);
        scrollView.setPadding(UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 12), 0);

        strip = new TabStripLayout(ctx);
        scrollView.addView(strip, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT));

        addView(scrollView, new LayoutParams(0, UiStyle.dp(ctx, 48), 1f));
    }

    /**
     * Formats a list name for a tab label matching `listTabLabel()` in `packages/core/src/model.js`:
     * keeps the trimmed name as written, emojis included.
     */
    public static String listTabLabel(String rawName) {
        return rawName == null ? "" : rawName.trim();
    }

    void setHapticsEnabled(boolean haptics) {
        this.hapticsEnabled = haptics;
    }

    void update(
            JSONArray lists, int selectedIndex,
            ThemePalette palette, UiStyle.Fonts fonts, boolean haptics, long nowMs) {
        this.palette = palette;
        this.fonts = fonts;
        this.hapticsEnabled = haptics;
        this.hairlinePaint.setColor(palette.selection);
        setBackgroundColor(palette.page);

        // A redraw that changes nothing here (a task ticked, say) keeps the tabs as they are: rebuilding them showed a
        // frame of cut-short labels. Selection changes update label colors in place without rebuilding.
        StringBuilder key = new StringBuilder();
        key.append(palette.foreground)
                .append(',').append(palette.muted).append(',').append(palette.quietIcon)
                .append(',').append(palette.accent).append(',')
                .append(palette.danger).append(',').append(palette.hoverHighlight)
                .append(',').append(palette.surfaceStyle.radiusCheckDp)
                .append(',').append(palette.surfaceStyle.radiusControlDp)
                .append(',').append(palette.surfaceStyle.radiusChipDp).append('|')
                .append(System.identityHashCode(fonts));
        for (int i = 0; lists != null && i < lists.length(); i++) {
            JSONObject list = lists.optJSONObject(i);
            if (list == null) continue;
            key.append('\n').append(list.optString("id")).append('\t').append(list.optString("name", "List"))
                    .append('\t').append(ReminderFormatter.listHasOverdue(list, nowMs));
        }
        String built = key.toString();
        if (built.equals(builtKey) && !tabViews.isEmpty() && dropTargetId == null) {
            int nextActive = Math.max(0, Math.min(selectedIndex, tabViews.size() - 1));
            // While the lists are moving, the tabs follow them (setScrollPosition).
            if (nextActive != activeIndex && !betweenLists) {
                activeIndex = nextActive;
                syncActiveTabStyles();
                stripProgress = activeIndex;
                strip.setIndicatorState(activeIndex, 0f, palette.accent);
                glideTo(activeIndex, 250);
            }
            return;
        }
        builtKey = built;

        String prevDrop = dropTargetId;
        dropTargetId = null;
        strip.removeAllViews();
        tabViews.clear();
        tabLabels.clear();
        tabIds.clear();

        int count = lists != null ? lists.length() : 0;
        if (count == 0) {
            jumpPending = false;
            setVisibility(GONE);
            return;
        }
        setVisibility(VISIBLE);
        activeIndex = Math.max(0, Math.min(selectedIndex, count - 1));

        Context ctx = getContext();
        int padH = UiStyle.dp(ctx, 16);
        int screenW = ctx.getResources().getDisplayMetrics().widthPixels;
        int maxWholeTabW = Math.min(UiStyle.dp(ctx, 210), Math.round(screenW * 0.75f));
        int minTabW = UiStyle.dp(ctx, 48);
        int tabH = UiStyle.dp(ctx, 48);

        for (int i = 0; i < count; i++) {
            JSONObject list = lists.optJSONObject(i);
            if (list == null) continue;
            final int idx = tabViews.size();
            final String listId = list.optString("id");
            String label = listTabLabel(list.optString("name", "List"));
            boolean overdue = ReminderFormatter.listHasOverdue(list, nowMs);

            FrameLayout tab = new FrameLayout(ctx);
            tab.setMinimumWidth(minTabW);
            tab.setClickable(true);
            tab.setFocusable(true);
            tab.setBackground(UiStyle.pressedControl(ctx, palette));

            TextView tv = new TextView(ctx);
            tv.setText(label);
            tv.setTypeface(fonts.bold);
            tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            tv.setSingleLine(true);
            tv.setEllipsize(TextUtils.TruncateAt.END);
            tv.setMaxWidth(maxWholeTabW);
            tv.setPadding(padH, 0, padH, 0);
            tv.setGravity(Gravity.CENTER_VERTICAL);
            tv.setTextColor(idx == activeIndex ? palette.foreground : palette.muted);
            tab.addView(tv, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT,
                    Gravity.CENTER_HORIZONTAL));

            if (overdue) {
                View dot = new View(ctx);
                dot.setBackground(UiStyle.overdueDot(ctx, palette));
                FrameLayout.LayoutParams dlp = new FrameLayout.LayoutParams(UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 6));
                dlp.gravity = Gravity.TOP | Gravity.START;
                dlp.setMarginStart(UiStyle.dp(ctx, 4));
                dlp.topMargin = UiStyle.dp(ctx, 10);
                tab.addView(dot, dlp);
            }

            tab.setOnClickListener(v -> {
                if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                if (idx == activeIndex) listener.onOpenListMenu(v, listId);
                else listener.onSelectList(idx, listId);
            });
            tab.setOnLongClickListener(v -> {
                if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
                listener.onReorderLists();
                return true;
            });

            strip.addView(tab, new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, tabH));
            tabViews.add(tab);
            tabLabels.add(tv);
            tabIds.add(listId);
        }

        // Inline '+' button immediately after the last list tab
        NoticasIcons.IconView addBtn = new NoticasIcons.IconView(ctx, "plus", 20f, palette.quietIcon);
        addBtn.setContentDescription("Add list");
        addBtn.setBackground(UiStyle.pressedToolbarSquare(ctx, palette));
        addBtn.setOnClickListener(v -> {
            if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            listener.onAddList();
        });
        strip.addView(addBtn, new LayoutParams(UiStyle.dp(ctx, 48), tabH));

        strip.setIndicatorState(activeIndex, 0f, palette.accent);
        if (prevDrop != null) setDropTarget(prevDrop);
        invalidate();
        post(() -> {
            if (!jumpPending && !betweenLists) glideTo(activeIndex, 250);
        });
    }

    /** The scrolling tabs alone, without the options button and the hairline, which stay put between categories. */
    View tabs() { return scrollView; }

    private void syncActiveTabStyles() {
        for (int i = 0; i < tabLabels.size(); i++) {
            tabLabels.get(i).setTextColor(i == activeIndex ? palette.foreground : palette.muted);
        }
    }

    /** Puts the indicator under the tab and the strip where it shows it, at once, as a new category opens. */
    void jumpTo(int index) {
        if (index < 0 || index >= tabViews.size()) return;
        activeIndex = index;
        syncActiveTabStyles();
        strip.setIndicatorState(index, 0f, palette.accent);
        stopScrolling();
        betweenLists = false;
        stripProgress = index;
        jumpPending = true;
        Runnable place = () -> {
            if (!jumpPending) return;
            jumpPending = false;
            if (activeIndex >= tabViews.size()) return;
            scrollView.scrollTo(centeredScroll(activeIndex), 0);
        };
        // Before the first frame draws: the new tabs have their places once laid out.
        scrollView.getViewTreeObserver().addOnPreDrawListener(new android.view.ViewTreeObserver.OnPreDrawListener() {
            @Override public boolean onPreDraw() {
                scrollView.getViewTreeObserver().removeOnPreDrawListener(this);
                place.run();
                return true;
            }
        });
    }
    private boolean jumpPending;

    // ---- A task dragged over a list tab (task-drag.js listTabAt / .list-tab.task-drop-target) ----
    private String dropTargetId;

    /** The id of the list whose tab is under the screen point, or null. */
    String tabIdAt(float rawX, float rawY) {
        int[] loc = new int[2];
        for (int i = 0; i < tabViews.size(); i++) {
            View t = tabViews.get(i);
            t.getLocationOnScreen(loc);
            if (rawX >= loc[0] && rawX < loc[0] + t.getWidth() && rawY >= loc[1] && rawY < loc[1] + t.getHeight()) {
                return tabIds.get(i);
            }
        }
        return null;
    }

    /** Lights the tab a dragged task would go to: ink text on the hover highlight. Null clears it. */
    void setDropTarget(String listId) {
        if (java.util.Objects.equals(listId, dropTargetId)) return;
        dropTargetId = listId;
        for (int i = 0; i < tabViews.size(); i++) {
            boolean on = tabIds.get(i).equals(listId);
            tabViews.get(i).setBackground(on
                    ? UiStyle.controlBox(getContext(), palette, palette.hoverHighlight, 0, 0f)
                    : UiStyle.pressedControl(getContext(), palette));
            tabLabels.get(i).setTextColor(on || i == activeIndex ? palette.foreground : palette.muted);
        }
    }

    private android.animation.ValueAnimator stripGlide;
    private boolean betweenLists;
    private float stripProgress = -1f;

    /**
     * Called continuously from horizontal pager scroll: the 3dp accent indicator and the strip itself move in step
     * with the lists, so the next tab reaches the middle just as its list lands (list-navigation.js syncPosition).
     */
    void setScrollPosition(int position, float offset) {
        // A new category's tabs wait for their first frame in place: the pages' scroll then still reports the old one.
        if (tabViews.isEmpty() || jumpPending) return;
        int clamped = Math.max(0, Math.min(position, tabViews.size() - 1));
        int nearest = Math.max(0, Math.min(Math.round(clamped + offset), tabViews.size() - 1));
        if (nearest != activeIndex) {
            activeIndex = nearest;
            syncActiveTabStyles();
        }
        strip.setIndicatorState(clamped, offset, palette.accent);
        betweenLists = offset > 0.001f;
        // A layout reports the same place again: the strip stays where a finger may have scrolled it.
        float progress = clamped + offset;
        if (progress == stripProgress) return;
        stripProgress = progress;
        if (stripGlide != null) return;
        int from = centeredScroll(clamped);
        int to = centeredScroll(Math.min(clamped + 1, tabViews.size() - 1));
        scrollView.scrollTo(Math.round(from + (to - from) * offset), 0);
    }

    /** Where the strip scrolls to show the tab in the middle, or as near as its ends allow. */
    private int centeredScroll(int index) {
        View tab = tabViews.get(index);
        int range = strip.getWidth() + scrollView.getPaddingLeft() + scrollView.getPaddingRight() - scrollView.getWidth();
        int target = tab.getLeft() - (scrollView.getWidth() - tab.getWidth()) / 2;
        return Math.max(0, Math.min(target, Math.max(0, range)));
    }

    /** Brings a tab to the middle over duration ms, easing as the board's glide to a tapped tab's list does. */
    void glideTo(int index, int duration) {
        if (index < 0 || index >= tabViews.size()) return;
        stopScrolling();
        int from = scrollView.getScrollX(), to = centeredScroll(index);
        if (from == to) return;
        stripGlide = android.animation.ValueAnimator.ofInt(from, to);
        stripGlide.setDuration(duration);
        stripGlide.setInterpolator(ListSnapHelper.EASE_OUT_CUBIC);
        stripGlide.addUpdateListener(a -> scrollView.scrollTo((int) a.getAnimatedValue(), 0));
        stripGlide.addListener(new android.animation.AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(android.animation.Animator a) {
                if (stripGlide == a) stripGlide = null;
            }
        });
        stripGlide.start();
    }

    /** Stops the strip where it is, for the board or a finger to move it from there. */
    void stopScrolling() {
        if (stripGlide != null) stripGlide.cancel();
        stripGlide = null;
        scrollView.stopFling();
    }

    /** Smoothly slides an off-center tab strip back to the active tab when the user scrolls the list vertically. */
    void recenterIfNeeded() {
        if (betweenLists || jumpPending || tabViews.isEmpty() || stripGlide != null) return;
        if (activeIndex < 0 || activeIndex >= tabViews.size()) return;
        int from = scrollView.getScrollX(), to = centeredScroll(activeIndex);
        if (Math.abs(to - from) <= Math.max(1f, density)) return;
        glideTo(activeIndex, 250);
    }

    @Override
    public boolean dispatchTouchEvent(android.view.MotionEvent ev) {
        if (ev.getActionMasked() == android.view.MotionEvent.ACTION_DOWN && stripGlide != null) {
            stripGlide.cancel();
        }
        return super.dispatchTouchEvent(ev);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        float h = Math.max(1f, density);
        canvas.drawRect(0, getHeight() - h, getWidth(), getHeight(), hairlinePaint);
    }

    private final class TabStripLayout extends LinearLayout {
        private final Paint indicatorPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final android.graphics.Path indicatorPath = new android.graphics.Path();
        private final float[] indicatorRadii = new float[8];
        private int pos = 0;
        private float offset = 0f;

        TabStripLayout(Context ctx) {
            super(ctx);
            setOrientation(HORIZONTAL);
            setGravity(Gravity.CENTER_VERTICAL);
            indicatorPaint.setStyle(Paint.Style.FILL);
        }

        void setIndicatorState(int pos, float offset, int color) {
            this.pos = pos;
            this.offset = offset;
            this.indicatorPaint.setColor(color);
            invalidate();
        }

        @Override
        protected void dispatchDraw(Canvas canvas) {
            super.dispatchDraw(canvas);
            if (tabViews.isEmpty()) return;
            int idx = Math.max(0, Math.min(pos, tabViews.size() - 1));
            View cur = tabViews.get(idx);
            int inset = Math.round(16f * density);
            float left = cur.getLeft() + inset;
            float right = cur.getRight() - inset;

            if (offset > 0.001f && idx + 1 < tabViews.size()) {
                View next = tabViews.get(idx + 1);
                float nextLeft = next.getLeft() + inset;
                float nextRight = next.getRight() - inset;
                left = left + (nextLeft - left) * offset;
                right = right + (nextRight - right) * offset;
            }
            if (right > left) {
                float barH = 3f * density;
                float r = palette.surfaceStyle.radiusChipDp > 0f
                        ? Math.min(palette.surfaceStyle.radiusChipDp * density, barH) : 0f;
                if (r > 0f) {
                    indicatorRadii[0] = indicatorRadii[1] = indicatorRadii[2] = indicatorRadii[3] = r;
                    indicatorRadii[4] = indicatorRadii[5] = indicatorRadii[6] = indicatorRadii[7] = 0f;
                    indicatorPath.reset();
                    indicatorPath.addRoundRect(left, getHeight() - barH, right, getHeight(),
                            indicatorRadii, android.graphics.Path.Direction.CW);
                    canvas.drawPath(indicatorPath, indicatorPaint);
                } else {
                    canvas.drawRect(left, getHeight() - barH, right, getHeight(), indicatorPaint);
                }
            }
        }
    }

    /**
     * The tab strip, masked at its edges as `.list-tabs` is (styles.css mask-image): the whole strip, padding
     * included, fades out over 24px (--tab-fade-width) at an edge it can scroll past, and each fade comes in over
     * the first 36px scrolled (list-navigation.js updateEdges), so a strip at rest at its start shows no fade there.
     * Only the strip fades: the hairline the bar draws behind it runs whole from edge to edge.
     */
    private static final class FadingTabScroll extends HorizontalScrollView {
        private final Paint fadePaint = new Paint();
        private final float fadeWidth;
        private final float fadeDistance;
        private final float onePx;
        private final android.graphics.LinearGradient leftShader;
        private final android.graphics.LinearGradient rightShader;

        FadingTabScroll(Context ctx) {
            super(ctx);
            float d = ctx.getResources().getDisplayMetrics().density;
            fadeWidth = 24f * d;
            fadeDistance = 36f * d;
            onePx = d;
            leftShader = new android.graphics.LinearGradient(
                    0, 0, fadeWidth, 0, 0xFF000000, 0, android.graphics.Shader.TileMode.CLAMP);
            rightShader = new android.graphics.LinearGradient(
                    0, 0, fadeWidth, 0, 0, 0xFF000000, android.graphics.Shader.TileMode.CLAMP);
            // The gradients take away what the strip drew in its own layer, instead of painting over what is behind it.
            fadePaint.setXfermode(new android.graphics.PorterDuffXfermode(android.graphics.PorterDuff.Mode.DST_OUT));
        }

        /** Ends a fling where it is: the scroll view offers no call for it, but a finger landing on it does that. */
        void stopFling() {
            long now = android.os.SystemClock.uptimeMillis();
            android.view.MotionEvent touch = android.view.MotionEvent.obtain(
                    now, now, android.view.MotionEvent.ACTION_DOWN, 0, 0, 0);
            onTouchEvent(touch);
            touch.setAction(android.view.MotionEvent.ACTION_CANCEL);
            onTouchEvent(touch);
            touch.recycle();
        }

        // How much of the content shows at an edge `distance` from the end of scrolling: 1 at the end, 0 past 36px.
        private float edgeAlpha(float distance) {
            return 1f - Math.min(1f, Math.max(0f, distance - onePx) / (fadeDistance - onePx));
        }

        @Override
        public void draw(Canvas canvas) {
            int w = getWidth();
            int h = getHeight();
            View child = getChildCount() > 0 ? getChildAt(0) : null;
            int scrollRange = child == null ? 0
                    : Math.max(0, child.getWidth() + getPaddingLeft() + getPaddingRight() - w);
            int sx = getScrollX();
            float left = edgeAlpha(sx);
            float right = edgeAlpha(scrollRange - sx);
            if (w == 0 || h == 0 || (left >= 1f && right >= 1f)) {
                super.draw(canvas);
                return;
            }
            int layer = canvas.saveLayer(sx, 0, sx + w, h, null);
            super.draw(canvas);
            if (left < 1f) fadeEdge(canvas, leftShader, left, sx, h);
            if (right < 1f) fadeEdge(canvas, rightShader, right, sx + w - fadeWidth, h);
            canvas.restoreToCount(layer);
        }

        private void fadeEdge(Canvas canvas, android.graphics.Shader shader, float shown, float x, int h) {
            fadePaint.setShader(shader);
            fadePaint.setAlpha(Math.round(255 * (1f - shown)));
            canvas.save();
            canvas.translate(x, 0);
            canvas.drawRect(0, 0, fadeWidth, h, fadePaint);
            canvas.restore();
        }
    }
}
