package com.grupico.noticas;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import androidx.recyclerview.widget.RecyclerView;

import org.junit.Test;

public class ListSnapHelperTest {
    private static final float FLICK_PX_PER_SEC = 900f; // 0.3 dp/ms at 3x density

    @Test
    public void singleSwipeFromRestMovesOneList() {
        assertEquals(1, ListSnapHelper.resolveFlingTarget(
                0.2f, 0, 0f, RecyclerView.NO_POSITION, 0, 2000f, FLICK_PX_PER_SEC, 5));
        assertEquals(0, ListSnapHelper.resolveFlingTarget(
                0.8f, 1, 1f, RecyclerView.NO_POSITION, 0, -2000f, FLICK_PX_PER_SEC, 5));
    }

    @Test
    public void rapidConsecutiveSwipesAdvanceImmediatelyPastInFlightTarget() {
        // Gliding 0 -> 1 (caughtTarget=1, caughtDir=+1), second swipe left at pos=0.35 advances to 2
        assertEquals(2, ListSnapHelper.resolveFlingTarget(
                0.35f, 0, 0.3f, 1, 1, 1800f, FLICK_PX_PER_SEC, 5));
        // Gliding -> 2 (caughtTarget=2, caughtDir=+1), third swipe left at pos=0.7 advances to 3
        assertEquals(3, ListSnapHelper.resolveFlingTarget(
                0.7f, 0, 0.6f, 2, 1, 1800f, FLICK_PX_PER_SEC, 5));
        // Gliding 3 -> 2 (caughtTarget=2, caughtDir=-1), second swipe right at pos=2.6 advances to 1
        assertEquals(1, ListSnapHelper.resolveFlingTarget(
                2.6f, 3, 2.7f, 2, -1, -1800f, FLICK_PX_PER_SEC, 5));
    }

    @Test
    public void rapidSwipesClampAtBoardEnds() {
        assertEquals(3, ListSnapHelper.resolveFlingTarget(
                2.4f, 0, 2.3f, 3, 1, 2200f, FLICK_PX_PER_SEC, 4));
        assertEquals(0, ListSnapHelper.resolveFlingTarget(
                0.4f, 3, 0.5f, 0, -1, -2200f, FLICK_PX_PER_SEC, 4));
    }

    @Test
    public void reversingSwipeMidGlideHeadsBackToPreviousList() {
        // Gliding 0 -> 1, reversed flick right at pos=0.4 returns to 0
        assertEquals(0, ListSnapHelper.resolveFlingTarget(
                0.4f, 0, 0.45f, 1, 1, -1800f, FLICK_PX_PER_SEC, 5));
        // Gliding 0 -> 2, reversed flick right at pos=1.4 returns to 1
        assertEquals(1, ListSnapHelper.resolveFlingTarget(
                1.4f, 0, 1.45f, 2, 1, -1800f, FLICK_PX_PER_SEC, 5));
    }

    @Test
    public void stationaryTapMidGlideKeepsCurrentTargetWithoutOvershooting() {
        assertEquals(1, ListSnapHelper.resolveDragTarget(0.4f, 0, 0.4f, 1, 1, 5));
        // Slow drag further than 25% in same direction advances to next list
        assertEquals(2, ListSnapHelper.resolveDragTarget(0.75f, 0, 0.4f, 1, 1, 5));
    }

    @Test
    public void fasterSwipeProducesShorterGlideDuration() {
        int slow = ListSnapHelper.computeGlideDurationMs(900, 1080, 0f, false);
        int fast = ListSnapHelper.computeGlideDurationMs(900, 1080, 9f, false);
        int boosted = ListSnapHelper.computeGlideDurationMs(900, 1080, 15f, true);
        assertTrue("expected fast (" + fast + "ms) < slow (" + slow + "ms)", fast < slow);
        assertTrue("expected boosted (" + boosted + "ms) <= fast (" + fast + "ms)", boosted <= fast);
    }
}
