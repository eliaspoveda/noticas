package com.grupico.noticas;

/**
 * Tracks vertical list scroll on phones to decide when the top bar and bottom category bar
 * should tuck away (scroll down) or reappear (scroll up, near top, or context change).
 * Mirrors `packages/board/src/scroll-bars.js`.
 */
final class ScrollBarChrome {
    static final int MIN_OVERFLOW_DP = 96;
    static final int HIDE_THRESHOLD_DP = 32;
    static final int SHOW_THRESHOLD_DP = 20;
    static final int TOP_ZONE_DP = 16;
    static final int HIDE_MIN_TOP_DP = 48;

    private final int minOverflowPx;
    private final int hideThresholdPx;
    private final int showThresholdPx;
    private final int topZonePx;
    private final int hideMinTopPx;

    private boolean hidden;
    private String activeListId;
    private int delta;

    ScrollBarChrome(float density) {
        this.minOverflowPx = Math.round(MIN_OVERFLOW_DP * density);
        this.hideThresholdPx = Math.round(HIDE_THRESHOLD_DP * density);
        this.showThresholdPx = Math.round(SHOW_THRESHOLD_DP * density);
        this.topZonePx = Math.round(TOP_ZONE_DP * density);
        this.hideMinTopPx = Math.round(HIDE_MIN_TOP_DP * density);
    }

    boolean isHidden() {
        return hidden;
    }

    /** Returns true if hidden state changed. */
    boolean show() {
        delta = 0;
        if (!hidden) return false;
        hidden = false;
        return true;
    }

    /**
     * Feeds a scroll delta from a vertical list.
     * Returns true if hidden state changed.
     */
    boolean onScrolled(String listId, int scrollTop, int maxScroll, int dy) {
        if (listId == null || listId.isEmpty()) return show();
        if (maxScroll < minOverflowPx) {
            return listId.equals(activeListId) && show();
        }
        int clampedTop = Math.max(0, Math.min(maxScroll, scrollTop));
        if (!listId.equals(activeListId)) {
            activeListId = listId;
            delta = 0;
            if (clampedTop <= topZonePx) return show();
            return false;
        }
        if (clampedTop <= topZonePx) {
            delta = 0;
            return show();
        }
        if (dy == 0) return false;

        if (dy > 0) {
            delta = delta < 0 ? dy : delta + dy;
            if (!hidden && delta >= hideThresholdPx && clampedTop >= hideMinTopPx) {
                delta = 0;
                hidden = true;
                return true;
            }
        } else {
            delta = delta > 0 ? dy : delta + dy;
            if (hidden && delta <= -showThresholdPx) {
                delta = 0;
                hidden = false;
                return true;
            }
        }
        return false;
    }
}
