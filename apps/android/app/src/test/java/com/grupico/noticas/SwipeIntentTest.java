package com.grupico.noticas;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class SwipeIntentTest {
    private static final float SLOP = 20f;

    private static void check(int expected, float dx, float dy) {
        assertEquals(dx + ", " + dy, expected, SwipeIntent.of(dx, dy, SLOP));
    }

    @Test
    public void waitsUntilTheFingerHasMoved() {
        check(SwipeIntent.UNDECIDED, 0, 0);
        check(SwipeIntent.UNDECIDED, 12, 12);
    }

    @Test
    public void settlesClearDirectionsAtOnce() {
        check(SwipeIntent.SIDEWAYS, 22, 3);
        check(SwipeIntent.UPRIGHT, 3, 21);
        check(SwipeIntent.UPRIGHT, 9, 20);
    }

    @Test
    public void favoursSidewaysWhenTheFingerDrifts() {
        check(SwipeIntent.SIDEWAYS, 22, 20);
        // In between: a little more movement settles it.
        check(SwipeIntent.UNDECIDED, 15, 18);
        check(SwipeIntent.SIDEWAYS, 28, 32);
        check(SwipeIntent.UPRIGHT, 22, 36);
    }
}
