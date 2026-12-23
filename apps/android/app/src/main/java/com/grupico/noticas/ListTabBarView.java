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
        /** Moves a list among the category's lists: after afterListId, or first when it is null. */
        void onMoveList(String listId, String afterListId);
    }

    private final float density;
    private final Listener listener;
    private final FadingTabScroll scrollView;
    private final TabStripLayout strip;
    private final Paint hairlinePaint = new Paint();

    private final List<FrameLayout> tabViews = new ArrayList<>();
    private final List<TextView> tabLabels = new ArrayList<>();
    private final List<View> tabMenuIcons = new ArrayList<>();
    private final List<Float> tabMenuProgress = new ArrayList<>();
    private final List<String> tabIds = new ArrayList<>();
    private android.animation.ValueAnimator menuIconAnimator;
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
        setBackgroundColor(palette.background);

        // A redraw that changes nothing here (a task ticked, say) keeps the tabs as they are: rebuilding them showed a
        // frame of cut-short labels. Selection changes update label colors in place without rebuilding.
        StringBuilder key = new StringBuilder();
        key.append(palette.foreground)
                .append(',').append(palette.muted).append(',').append(palette.quietIcon)
                .append(',').append(palette.accent).append(',')
                .append(palette.danger).append(',').append(palette.hoverHighlight).append('|')
                .append(System.identityHashCode(fonts));
        for (int i = 0; lists != null && i < lists.length(); i++) {
            JSONObject list = lists.optJSONObject(i);
            if (list == null) continue;
            key.append('\n').append(list.optString("id")).append('\t').append(list.optString("name", "List"))
                    .append('\t').append(ReminderFormatter.listHasOverdue(list, nowMs));
        }
        String built = key.toString();
        if (built.equals(builtKey) && !tabViews.isEmpty() && dropTargetId == null && !strip.dragging) {
            int nextActive = Math.max(0, Math.min(selectedIndex, tabViews.size() - 1));
            // While the lists are moving, the tabs follow them (setScrollPosition).
            if (nextActive != activeIndex && !betweenLists) {
                activeIndex = nextActive;
                syncActiveTabStyles(true);
                stripProgress = activeIndex;
                strip.setIndicatorState(activeIndex, 0f, palette.accent);
                glideTo(activeIndex, 250);
            }
            return;
        }
        builtKey = built;

        if (menuIconAnimator != null) {
            menuIconAnimator.cancel();
            menuIconAnimator = null;
        }
        strip.removeAllViews();
        tabViews.clear();
        tabLabels.clear();
        tabMenuIcons.clear();
        tabMenuProgress.clear();
        tabIds.clear();

        int count = lists != null ? lists.length() : 0;
        if (count == 0) {
            setVisibility(GONE);
            return;
        }
        setVisibility(VISIBLE);
        activeIndex = Math.max(0, Math.min(selectedIndex, count - 1));

        Context ctx = getContext();
        int padH = UiStyle.dp(ctx, 16);
        int iconW = UiStyle.dp(ctx, 16);
        int iconMargin = UiStyle.dp(ctx, 2);
        int screenW = ctx.getResources().getDisplayMetrics().widthPixels;
        int maxWholeTabW = Math.min(UiStyle.dp(ctx, 210), Math.round(screenW * 0.75f));
        int maxLabelW = Math.max(UiStyle.dp(ctx, 48), maxWholeTabW - padH * 2 - iconW - iconMargin);
        int minTabW = UiStyle.dp(ctx, 48);
        int tabH = UiStyle.dp(ctx, 48);

        for (int i = 0; i < count; i++) {
            JSONObject list = lists.optJSONObject(i);
            if (list == null) continue;
            final int idx = tabViews.size();
            final String listId = list.optString("id");
            String label = listTabLabel(list.optString("name", "List"));
            boolean overdue = ReminderFormatter.listHasOverdue(list, nowMs);
            boolean archivedList = ArchivedCategories.isArchivedList(list);

            FrameLayout tab = new FrameLayout(ctx);
            tab.setMinimumWidth(minTabW);
            tab.setClickable(true);
            tab.setFocusable(true);
            tab.setBackground(UiStyle.pressedControl(ctx, palette));

            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(padH, 0, padH, 0);

            TextView tv = new TextView(ctx);
            tv.setText(label);
            tv.setTypeface(fonts.bold);
            tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            tv.setSingleLine(true);
            tv.setEllipsize(TextUtils.TruncateAt.END);
            tv.setMaxWidth(maxLabelW);
            tv.setGravity(Gravity.CENTER_VERTICAL);
            tv.setTextColor(idx == activeIndex ? palette.foreground : palette.muted);
            if (archivedList) tv.setAlpha(0.7f);
            row.addView(tv, new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT));

            boolean isActive = idx == activeIndex;
            NoticasIcons.IconView menuIcon = new NoticasIcons.IconView(ctx, "dots-vertical", 16f, palette.quietIcon);
            LayoutParams clp = new LayoutParams(isActive ? iconW : 0, iconW);
            clp.leftMargin = isActive ? iconMargin : 0;
            menuIcon.setAlpha(isActive ? 1f : 0f);
            menuIcon.setScaleX(isActive ? 1f : 0.75f);
            menuIcon.setScaleY(isActive ? 1f : 0.75f);
            row.addView(menuIcon, clp);

            tab.addView(row, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT,
                    Gravity.CENTER_HORIZONTAL));

            if (overdue) {
                View dot = new View(ctx);
                dot.setBackgroundColor(palette.danger);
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

            strip.addView(tab, new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, tabH));
            tabViews.add(tab);
            tabLabels.add(tv);
            tabMenuIcons.add(menuIcon);
            tabMenuProgress.add(isActive ? 1f : 0f);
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
        invalidate();
        post(() -> {
            if (!jumpPending && !betweenLists) glideTo(activeIndex, 250);
        });
    }

    /** The scrolling tabs alone, without the options button and the hairline, which stay put between categories. */
    View tabs() { return scrollView; }

    private void applyMenuIconProgress(int i, float p) {
        if (i < 0 || i >= tabMenuIcons.size()) return;
        float clamped = Math.max(0f, Math.min(1f, p));
        if (Math.abs(tabMenuProgress.get(i) - clamped) < 0.001f) return;
        tabMenuProgress.set(i, clamped);
        View icon = tabMenuIcons.get(i);
        Context ctx = getContext();
        int targetW = UiStyle.dp(ctx, 16);
        int targetMargin = UiStyle.dp(ctx, 2);
        LayoutParams lp = (LayoutParams) icon.getLayoutParams();
        int nextW = Math.round(targetW * clamped);
        int nextM = Math.round(targetMargin * clamped);
        if (lp.width != nextW || lp.leftMargin != nextM) {
            lp.width = nextW;
            lp.leftMargin = nextM;
            icon.setLayoutParams(lp);
        }
        icon.setAlpha(clamped);
        float s = 0.75f + 0.25f * clamped;
        icon.setScaleX(s);
        icon.setScaleY(s);
    }

    private void syncActiveTabStyles(boolean animate) {
        for (int i = 0; i < tabLabels.size(); i++) {
            tabLabels.get(i).setTextColor(i == activeIndex ? palette.foreground : palette.muted);
        }
        if (menuIconAnimator != null) {
            menuIconAnimator.cancel();
            menuIconAnimator = null;
        }
        if (!animate) {
            for (int i = 0; i < tabMenuIcons.size(); i++) {
                applyMenuIconProgress(i, i == activeIndex ? 1f : 0f);
            }
            return;
        }
        final float[] starts = new float[tabMenuIcons.size()];
        for (int i = 0; i < starts.length; i++) starts[i] = tabMenuProgress.get(i);
        menuIconAnimator = android.animation.ValueAnimator.ofFloat(0f, 1f);
        menuIconAnimator.setDuration(200);
        menuIconAnimator.setInterpolator(UiStyle.EASE);
        menuIconAnimator.addUpdateListener(a -> {
            float f = (float) a.getAnimatedValue();
            for (int i = 0; i < starts.length; i++) {
                float target = i == activeIndex ? 1f : 0f;
                applyMenuIconProgress(i, starts[i] + (target - starts[i]) * f);
            }
        });
        menuIconAnimator.addListener(new android.animation.AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(android.animation.Animator a) {
                if (menuIconAnimator == a) menuIconAnimator = null;
            }
        });
        menuIconAnimator.start();
    }

    /** Puts the indicator under the tab and the strip where it shows it, at once, as a new category opens. */
    void jumpTo(int index) {
        if (index < 0 || index >= tabViews.size()) return;
        activeIndex = index;
        syncActiveTabStyles(false);
        strip.setIndicatorState(index, 0f, palette.accent);
        stopScrolling();
        betweenLists = false;
        stripProgress = index;
        jumpPending = true;
        Runnable place = () -> {
            if (!jumpPending || activeIndex >= tabViews.size()) return;
            jumpPending = false;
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

    /** A list tab is lifted and following the finger. */
    boolean isTabDragging() { return strip.dragging; }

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
            tabViews.get(i).setBackgroundColor(on ? palette.hoverHighlight : 0x00000000);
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
            for (int i = 0; i < tabLabels.size(); i++) {
                tabLabels.get(i).setTextColor(i == activeIndex ? palette.foreground : palette.muted);
            }
        }
        if (menuIconAnimator != null) {
            menuIconAnimator.cancel();
            menuIconAnimator = null;
        }
        for (int i = 0; i < tabMenuIcons.size(); i++) {
            float p = 0f;
            if (i == clamped) p = 1f - offset;
            else if (offset > 0.001f && i == clamped + 1) p = offset;
            applyMenuIconProgress(i, p);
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

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        float h = Math.max(1f, density);
        canvas.drawRect(0, getHeight() - h, getWidth(), getHeight(), hairlinePaint);
    }

    private final class TabStripLayout extends LinearLayout {
        private final Paint indicatorPaint = new Paint();
        private int pos = 0;
        private float offset = 0f;

        TabStripLayout(Context ctx) {
            super(ctx);
            setOrientation(HORIZONTAL);
            setGravity(Gravity.CENTER_VERTICAL);
            indicatorPaint.setStyle(Paint.Style.FILL);
        }

        // drag.js list tabs: a tab held still for 350ms lifts and slides along the strip, the others making way in
        // 190ms; let go where it is, a hold that never moved opens Reorder lists instead (onTabHold).
        private final android.view.animation.Interpolator ease =
                UiStyle.EASE;
        private float downX, downY;
        private int pressed = -1, dragTo = -1;
        private boolean dragging, moved;
        private Runnable hold;
        private final float slop = android.view.ViewConfiguration.get(getContext()).getScaledTouchSlop();

        private int tabAt(float x, float y) {
            for (int i = 0; i < tabViews.size(); i++) {
                View t = tabViews.get(i);
                if (x >= t.getLeft() && x < t.getRight() && y >= t.getTop() && y < t.getBottom()) return i;
            }
            return -1;
        }

        private void cancelHold() {
            if (hold != null) removeCallbacks(hold);
            hold = null;
        }

        private float shiftFor(int i, int from, int to, float w) {
            if (i == from) return 0;
            if (to > from && i > from && i <= to) return -w;
            if (to < from && i < from && i >= to) return w;
            return 0;
        }

        @Override
        public boolean dispatchTouchEvent(android.view.MotionEvent ev) {
            switch (ev.getActionMasked()) {
                case android.view.MotionEvent.ACTION_DOWN:
                    if (stripGlide != null) stripGlide.cancel();
                    cancelHold();
                    dragging = false;
                    moved = false;
                    downX = ev.getX();
                    downY = ev.getY();
                    pressed = tabAt(ev.getX(), ev.getY());
                    if (pressed >= 0) {
                        hold = () -> {
                            hold = null;
                            // The tab under the finger stops being pressed; from here the strip has the touch.
                            android.view.MotionEvent cancel = android.view.MotionEvent.obtain(ev);
                            cancel.setAction(android.view.MotionEvent.ACTION_CANCEL);
                            super.dispatchTouchEvent(cancel);
                            cancel.recycle();
                            dragging = true;
                            dragTo = pressed;
                            getParent().requestDisallowInterceptTouchEvent(true);
                            View t = tabViews.get(pressed);
                            if (hapticsEnabled) t.performHapticFeedback(UiStyle.haptic("pickup"));
                            t.setElevation(0f);
                            t.setBackground(UiStyle.controlBox(getContext(), palette, palette.surface, palette.accent, 2f));
                            invalidate();
                            t.animate().scaleX(1.06f).scaleY(1.06f).setDuration(160).setInterpolator(ease).start();
                        };
                        postDelayed(hold, 350);
                    }
                    break;
                case android.view.MotionEvent.ACTION_MOVE: {
                    if (!dragging) {
                        if (Math.abs(ev.getX() - downX) > slop || Math.abs(ev.getY() - downY) > slop) cancelHold();
                        break;
                    }
                    if (Math.abs(ev.getX() - downX) > slop) moved = true;
                    View t = tabViews.get(pressed);
                    float dx = ev.getX() - downX;
                    t.setTranslationX(dx);
                    float center = (t.getLeft() + t.getRight()) / 2f + dx;
                    int to = pressed;
                    for (int i = 0; i < tabViews.size(); i++) {
                        if (i == pressed) continue;
                        View o = tabViews.get(i);
                        float oc = (o.getLeft() + o.getRight()) / 2f;
                        if (i > pressed && center > oc) to = Math.max(to, i);
                        if (i < pressed && center < oc) to = Math.min(to, i);
                    }
                    if (to != dragTo) {
                        dragTo = to;
                        if (hapticsEnabled) performHapticFeedback(UiStyle.haptic("slot"));
                        for (int i = 0; i < tabViews.size(); i++) {
                            if (i == pressed) continue;
                            tabViews.get(i).animate().translationX(shiftFor(i, pressed, to, t.getWidth()))
                                    .setDuration(190).setInterpolator(ease).start();
                        }
                    }
                    return true;
                }
                case android.view.MotionEvent.ACTION_UP:
                case android.view.MotionEvent.ACTION_CANCEL: {
                    cancelHold();
                    if (!dragging) break;
                    dragging = false;
                    final int from = pressed, to = dragTo;
                    View t = tabViews.get(from);
                    t.setElevation(0);
                    boolean up = ev.getActionMasked() == android.view.MotionEvent.ACTION_UP;
                    if (!moved || from == to || !up) {
                        for (View o : tabViews) o.animate().translationX(0).setDuration(190).setInterpolator(ease).start();
                        t.animate().scaleX(1f).scaleY(1f).translationX(0).setDuration(190).setInterpolator(ease)
                                .withEndAction(() -> {
                                    t.setBackground(null);
                                    invalidate();
                                }).start();
                        if (!moved && up) listener.onReorderLists();
                        return true;
                    }
                    float landing = to > from ? tabViews.get(to).getRight() - t.getRight()
                            : tabViews.get(to).getLeft() - t.getLeft();
                    if (hapticsEnabled) t.performHapticFeedback(HapticFeedbackConstants.GESTURE_END);
                    String id = tabIds.get(from);
                    // Its new neighbour on the left, counted without the moved tab.
                    List<String> order = new ArrayList<>(tabIds);
                    order.remove(from);
                    order.add(to, id);
                    String after = to > 0 ? order.get(to - 1) : null;
                    t.animate().scaleX(1f).scaleY(1f).translationX(landing).setDuration(190).setInterpolator(ease)
                            .withEndAction(() -> {
                                t.setBackground(null);
                                invalidate();
                                listener.onMoveList(id, after);
                            }).start();
                    return true;
                }
            }
            if (dragging) return true;
            return super.dispatchTouchEvent(ev);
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
            if (tabViews.isEmpty() || dragging) return;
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
                canvas.drawRect(left, getHeight() - barH, right, getHeight(), indicatorPaint);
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
