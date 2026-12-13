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
 * - Right-aligned `⋮` list options button (phone mode).
 * - Full-width 1dp bottom hairline in `--panel-line` (`palette.selection`).
 */
public final class ListTabBarView extends LinearLayout {
    interface Listener {
        void onSelectList(int index, String listId);
        void onAddList();
        void onOpenCurrentListMenu(View anchor);
        void onReorderLists();
    }

    private final float density;
    private final Listener listener;
    private final HorizontalScrollView scrollView;
    private final TabStripLayout strip;
    private final NoticasIcons.IconView menuBtn;
    private final Paint hairlinePaint = new Paint();

    private final List<FrameLayout> tabViews = new ArrayList<>();
    private final List<TextView> tabLabels = new ArrayList<>();
    private ThemePalette palette;
    private UiStyle.Fonts fonts;
    private boolean hapticsEnabled = true;
    private int activeIndex = 0;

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

        scrollView = new HorizontalScrollView(ctx);
        scrollView.setHorizontalScrollBarEnabled(false);
        scrollView.setOverScrollMode(OVER_SCROLL_NEVER);
        scrollView.setClipToPadding(false);
        scrollView.setPadding(UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 4), 0);
        // The strip fades out at an edge it can scroll past, over 24px (--tab-fade-width).
        scrollView.setHorizontalFadingEdgeEnabled(true);
        scrollView.setFadingEdgeLength(UiStyle.dp(ctx, 24));

        strip = new TabStripLayout(ctx);
        scrollView.addView(strip, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT));

        addView(scrollView, new LayoutParams(0, UiStyle.dp(ctx, 48), 1f));

        menuBtn = new NoticasIcons.IconView(ctx, "dots-vertical", 20f, palette.muted);
        menuBtn.setContentDescription("List options");
        menuBtn.setBackground(UiStyle.pressedSquare(palette));
        menuBtn.setOnClickListener(v -> {
            if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            listener.onOpenCurrentListMenu(v);
        });
        LayoutParams mlp = new LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 48));
        mlp.rightMargin = UiStyle.dp(ctx, 12);
        addView(menuBtn, mlp);
    }

    /**
     * Formats a list name for a tab label matching `listTabLabel()` in `packages/core/src/model.js`:
     * strips emoji pictographs / variation selectors / ZWJ sequences and collapses whitespace,
     * falling back to the trimmed original if stripping leaves nothing.
     */
    public static String listTabLabel(String rawName) {
        if (rawName == null) return "";
        String trimmed = rawName.trim();
        if (trimmed.isEmpty()) return "";
        StringBuilder sb = new StringBuilder(trimmed.length());
        for (int i = 0; i < trimmed.length(); ) {
            int cp = trimmed.codePointAt(i);
            i += Character.charCount(cp);
            if (isEmojiCodePoint(cp)) continue;
            sb.appendCodePoint(cp);
        }
        String cleaned = sb.toString().replaceAll("\\s+", " ").trim();
        return cleaned.isEmpty() ? trimmed : cleaned;
    }

    private static boolean isEmojiCodePoint(int cp) {
        if (cp == 0x200D || cp == 0xFE0E || cp == 0xFE0F || cp == 0x20E3) return true;
        if (cp >= 0x1F1E6 && cp <= 0x1F1FF) return true; // regional flags
        if (cp >= 0x1F3FB && cp <= 0x1F3FF) return true; // skin tone modifiers
        if (cp >= 0x1F300 && cp <= 0x1FAFF) return true; // pictographs, emoticons, symbols
        if (cp >= 0x2600 && cp <= 0x27BF) return true;   // misc symbols & dingbats
        if (cp >= 0xE0020 && cp <= 0xE007F) return true; // tag sequences
        return false;
    }

    void update(
            JSONArray lists, int selectedIndex, boolean showMenuButton,
            ThemePalette palette, UiStyle.Fonts fonts, boolean haptics, long nowMs) {
        this.palette = palette;
        this.fonts = fonts;
        this.hapticsEnabled = haptics;
        this.hairlinePaint.setColor(palette.selection);
        this.menuBtn.setTint(palette.muted);
        this.menuBtn.setBackground(UiStyle.pressedSquare(palette));
        this.menuBtn.setVisibility(showMenuButton ? VISIBLE : GONE);
        setBackgroundColor(palette.background);

        strip.removeAllViews();
        tabViews.clear();
        tabLabels.clear();

        int count = lists != null ? lists.length() : 0;
        if (count == 0) {
            setVisibility(GONE);
            return;
        }
        setVisibility(VISIBLE);
        activeIndex = Math.max(0, Math.min(selectedIndex, count - 1));

        Context ctx = getContext();
        int padH = UiStyle.dp(ctx, 12);
        int maxTabW = UiStyle.dp(ctx, 210);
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

            TextView tv = new TextView(ctx);
            tv.setText(label);
            tv.setTypeface(fonts.semiBold);
            tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            tv.setSingleLine(true);
            tv.setEllipsize(TextUtils.TruncateAt.END);
            tv.setMaxWidth(maxTabW);
            tv.setGravity(Gravity.CENTER_VERTICAL);
            tv.setPadding(padH, 0, padH, 0);
            tv.setTextColor(idx == activeIndex ? palette.foreground : palette.muted);
            tab.addView(tv, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT));

            if (overdue) {
                View dot = new View(ctx);
                dot.setBackgroundColor(palette.danger);
                FrameLayout.LayoutParams dlp = new FrameLayout.LayoutParams(UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 6));
                dlp.gravity = Gravity.TOP | Gravity.START;
                dlp.leftMargin = UiStyle.dp(ctx, 4);
                dlp.topMargin = UiStyle.dp(ctx, 8);
                tab.addView(dot, dlp);
            }

            tab.setOnClickListener(v -> {
                if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                listener.onSelectList(idx, listId);
            });
            tab.setOnLongClickListener(v -> {
                if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
                listener.onReorderLists();
                return true;
            });

            strip.addView(tab, new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, tabH));
            tabViews.add(tab);
            tabLabels.add(tv);
        }

        // Inline '+' button immediately after the last list tab
        NoticasIcons.IconView addBtn = new NoticasIcons.IconView(ctx, "plus", 20f, palette.muted);
        addBtn.setContentDescription("Add list");
        addBtn.setBackground(UiStyle.pressedSquare(palette));
        addBtn.setOnClickListener(v -> {
            if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            listener.onAddList();
        });
        strip.addView(addBtn, new LayoutParams(UiStyle.dp(ctx, 48), tabH));

        strip.setIndicatorState(activeIndex, 0f, palette.accent);
        invalidate();
        post(() -> scrollTabIntoView(activeIndex));
    }

    /** Called continuously from horizontal pager scroll to glide the 3dp accent indicator smoothly. */
    void setScrollPosition(int position, float offset) {
        if (tabViews.isEmpty()) return;
        int clamped = Math.max(0, Math.min(position, tabViews.size() - 1));
        int nearest = Math.max(0, Math.min(Math.round(clamped + offset), tabViews.size() - 1));
        if (nearest != activeIndex) {
            activeIndex = nearest;
            for (int i = 0; i < tabLabels.size(); i++) {
                tabLabels.get(i).setTextColor(i == activeIndex ? palette.foreground : palette.muted);
            }
            scrollTabIntoView(activeIndex);
        }
        strip.setIndicatorState(clamped, offset, palette.accent);
    }

    private void scrollTabIntoView(int index) {
        if (index < 0 || index >= tabViews.size()) return;
        View tab = tabViews.get(index);
        int targetX = tab.getLeft() - (scrollView.getWidth() - tab.getWidth()) / 2;
        scrollView.smoothScrollTo(Math.max(0, targetX), 0);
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
            int inset = Math.round(12f * density);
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
}
