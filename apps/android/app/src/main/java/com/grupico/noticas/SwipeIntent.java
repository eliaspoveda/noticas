package com.grupico.noticas;

/**
 * Which way a finger on the board means to go. A thumb swiping sideways rarely sets off level, so sideways is
 * favoured: only a clearly upright start scrolls the list at once, and one in between waits a little further
 * before it is settled. list-navigation.js moveSwipe leans the same way.
 */
final class SwipeIntent {
    static final int UNDECIDED = 0, SIDEWAYS = 1, UPRIGHT = 2;

    private SwipeIntent() {}

    /** The intent after moving dx, dy (both positive) from where the finger landed. */
    static int of(float dx, float dy, float slop) {
        double moved = Math.hypot(dx, dy);
        if (moved < slop) return UNDECIDED;
        // A pixel past the slop, so the pager, which rounds, starts dragging on the same move.
        if (dx > slop + 1 && dx >= dy) return SIDEWAYS;
        if (dy > 2 * dx) return UPRIGHT;
        if (moved < 2 * slop) return UNDECIDED;
        return dx * 1.25f >= dy ? SIDEWAYS : UPRIGHT;
    }
}
