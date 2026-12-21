package com.grupico.noticas;

/**
 * Tracks vertical list scroll on phones so the top bar and bottom category bar
 * hide and reappear 1:1 with the scroll speed, rather than snapping on a threshold.
 * Mirrors `packages/board/src/scroll-bars.js`.
 */
final class ScrollBarChrome {
    static final int MIN_OVERFLOW_DP = 96;
    static final int TRAVEL_DP = 52;

    private final int minOverflowPx;
    private final int travelPx;

    private int offsetPx;
    private String activeListId;

    ScrollBarChrome(float density) {
        this.minOverflowPx = Math.round(MIN_OVERFLOW_DP * density);
        this.travelPx = Math.max(1, Math.round(TRAVEL_DP * density));
    }

    float getProgress() {
        return offsetPx / (float) travelPx;
    }

    boolean isHidden() {
        return offsetPx >= travelPx;
    }

    /** Returns true if progress changed. */
    boolean show() {
        if (offsetPx == 0) return false;
        offsetPx = 0;
        return true;
    }

    /**
     * Adjusts chrome visibility after switching to another list: keeps bars hidden if the destination list is
     * already scrolled down, and reveals them if it is at the top or too short to scroll.
     * Returns true if progress changed.
     */
    boolean onListSwitched(String listId, int scrollTop, int maxScroll) {
        if (listId == null || listId.isEmpty()) {
            activeListId = null;
            return show();
        }
        activeListId = listId;
        if (maxScroll < minOverflowPx) {
            return show();
        }
        int clampedTop = Math.max(0, Math.min(maxScroll, scrollTop));
        int next = Math.min(offsetPx, clampedTop);
        if (next == offsetPx) return false;
        offsetPx = next;
        return true;
    }

    /**
     * Feeds a scroll delta from a vertical list.
     * Returns true if progress changed.
     */
    boolean onScrolled(String listId, int scrollTop, int maxScroll, int dy) {
        if (listId == null || listId.isEmpty()) return show();
        if (maxScroll < minOverflowPx) {
            return listId.equals(activeListId) && show();
        }
        int clampedTop = Math.max(0, Math.min(maxScroll, scrollTop));
        if (!listId.equals(activeListId)) {
            activeListId = listId;
            if (dy == 0) {
                int next = Math.min(offsetPx, clampedTop);
                if (next == offsetPx) return false;
                offsetPx = next;
                return true;
            }
        }
        if (dy == 0) return false;

        int next = Math.max(0, Math.min(travelPx, offsetPx + dy));
        // Never leave bars more hidden than the distance scrolled from the top of the list.
        if (clampedTop < next) next = clampedTop;
        if (next == offsetPx) return false;
        offsetPx = next;
        return true;
    }
}
