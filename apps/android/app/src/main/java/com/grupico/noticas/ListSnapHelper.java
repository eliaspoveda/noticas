package com.grupico.noticas;

import android.content.Context;
import android.util.DisplayMetrics;
import android.view.View;
import android.view.animation.Interpolator;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.recyclerview.widget.LinearSmoothScroller;
import androidx.recyclerview.widget.PagerSnapHelper;
import androidx.recyclerview.widget.RecyclerView;

/**
 * Paging between lists as the web board's phone swipe does (list-navigation.js attachListNavigation): one swipe
 * moves at most one list; it moves once dragged past 30% of the width, or flicked faster than 0.3px/ms the way
 * it was dragged; the board then glides there in 160-360ms with an ease-out cubic, carrying on at the release speed.
 */
final class ListSnapHelper extends PagerSnapHelper {
    /** Ease-out cubic: 1 - (1 - t)^3. */
    static final Interpolator EASE_OUT_CUBIC = t -> {
        float f = 1f - t;
        return 1f - f * f * f;
    };

    private final float flickPxPerSecond;
    private RecyclerView recycler;
    private int dragFrom = RecyclerView.NO_POSITION;
    private int settlingTarget = RecyclerView.NO_POSITION;
    private float settlingSpeed;
    private int caughtTarget = RecyclerView.NO_POSITION;
    private float caughtSpeed;
    private int caughtMoved = Integer.MIN_VALUE;
    private float releaseSpeed;
    private boolean boosted;

    ListSnapHelper(Context ctx) {
        flickPxPerSecond = 0.3f * 1000f * ctx.getResources().getDisplayMetrics().density;
    }

    @Override
    public void attachToRecyclerView(@Nullable RecyclerView rv) throws IllegalStateException {
        recycler = rv;
        super.attachToRecyclerView(rv);
    }

    /** The list a swipe started from; set when the finger starts dragging the board. */
    void startDrag(int from) {
        if (settlingTarget != RecyclerView.NO_POSITION && settlingTarget != from) {
            caughtTarget = settlingTarget;
            caughtSpeed = settlingSpeed;
            RecyclerView.LayoutManager lm = recycler != null ? recycler.getLayoutManager() : null;
            caughtMoved = lm != null ? movedFrom(lm, from) : Integer.MIN_VALUE;
        } else {
            caughtTarget = RecyclerView.NO_POSITION;
            caughtSpeed = 0f;
            caughtMoved = Integer.MIN_VALUE;
        }
        dragFrom = from;
        releaseSpeed = 0f;
        boosted = false;
    }

    /** A tab tap, a jump, or settling to idle: there is no swipe in flight to count from. */
    void clearDrag() {
        dragFrom = RecyclerView.NO_POSITION;
        settlingTarget = RecyclerView.NO_POSITION;
        settlingSpeed = 0f;
        caughtTarget = RecyclerView.NO_POSITION;
        caughtSpeed = 0f;
        caughtMoved = Integer.MIN_VALUE;
        releaseSpeed = 0f;
        boosted = false;
    }

    boolean hasActiveDrag() {
        return dragFrom != RecyclerView.NO_POSITION;
    }

    /** Furthest lower list index this swipe may drag to (clamped to one list from dragFrom, or caughtTarget). */
    int dragMinIndex(int itemCount) {
        if (dragFrom == RecyclerView.NO_POSITION || itemCount <= 0) return 0;
        int min = Math.max(0, dragFrom - 1);
        if (caughtTarget != RecyclerView.NO_POSITION && caughtTarget < dragFrom) {
            min = Math.max(min, Math.min(itemCount - 1, caughtTarget));
        }
        return min;
    }

    /** Furthest upper list index this swipe may drag to (clamped to one list from dragFrom, or caughtTarget). */
    int dragMaxIndex(int itemCount) {
        if (dragFrom == RecyclerView.NO_POSITION || itemCount <= 0) return Math.max(0, itemCount - 1);
        int max = Math.min(itemCount - 1, dragFrom + 1);
        if (caughtTarget != RecyclerView.NO_POSITION && caughtTarget > dragFrom) {
            max = Math.min(max, Math.max(0, caughtTarget));
        }
        return max;
    }

    private int movedFrom(RecyclerView.LayoutManager lm, int from) {
        View v = lm.findViewByPosition(from);
        return v == null ? Integer.MIN_VALUE : -v.getLeft();
    }

    private int clampIndex(RecyclerView.LayoutManager lm, int i) {
        return Math.max(0, Math.min(lm.getItemCount() - 1, i));
    }

    @Nullable
    @Override
    public View findSnapView(RecyclerView.LayoutManager lm) {
        if (dragFrom == RecyclerView.NO_POSITION) return super.findSnapView(lm);
        int moved = movedFrom(lm, dragFrom);
        if (caughtTarget != RecyclerView.NO_POSITION) {
            int dir = Integer.signum(caughtTarget - dragFrom);
            boolean reversed = moved != Integer.MIN_VALUE && caughtMoved != Integer.MIN_VALUE
                    && (moved - caughtMoved) * dir < 0;
            if (!reversed) {
                int target = clampIndex(lm, caughtTarget);
                settlingTarget = target;
                boolean nudged = moved != Integer.MIN_VALUE && caughtMoved != Integer.MIN_VALUE
                        && (moved - caughtMoved) * dir > 0;
                if (nudged) {
                    releaseSpeed = Math.max(caughtSpeed * 1.5f, (flickPxPerSecond / 1000f) * 2.5f);
                    settlingSpeed = releaseSpeed;
                    boosted = true;
                }
                View v = lm.findViewByPosition(target);
                return v != null ? v : super.findSnapView(lm);
            }
        }
        View from = lm.findViewByPosition(dragFrom);
        if (moved == Integer.MIN_VALUE || from == null || from.getWidth() == 0) return super.findSnapView(lm);
        int target = dragFrom;
        if (Math.abs(moved) > from.getWidth() * .3f) target = dragFrom + Integer.signum(moved);
        int clamped = clampIndex(lm, target);
        settlingTarget = clamped;
        View v = lm.findViewByPosition(clamped);
        return v != null ? v : super.findSnapView(lm);
    }

    @Override
    public int findTargetSnapPosition(RecyclerView.LayoutManager lm, int velocityX, int velocityY) {
        if (dragFrom == RecyclerView.NO_POSITION) return super.findTargetSnapPosition(lm, velocityX, velocityY);
        int moved = movedFrom(lm, dragFrom);
        if (caughtTarget != RecyclerView.NO_POSITION) {
            int dir = Integer.signum(caughtTarget - dragFrom);
            // A second swipe in the same direction as an in-flight transition keeps heading to the new list, faster.
            if (velocityX * dir >= 0) {
                int target = clampIndex(lm, caughtTarget);
                releaseSpeed = Math.max(Math.abs(velocityX) / 1000f,
                        Math.max(caughtSpeed * 1.5f, (flickPxPerSecond / 1000f) * 2.5f));
                settlingTarget = target;
                settlingSpeed = releaseSpeed;
                boosted = true;
                return target;
            }
        }
        View from = lm.findViewByPosition(dragFrom);
        if (moved == Integer.MIN_VALUE || from == null) return super.findTargetSnapPosition(lm, velocityX, velocityY);
        int target = dragFrom;
        if (Math.abs(velocityX) > flickPxPerSecond) {
            if (Integer.signum(velocityX) == Integer.signum(moved)) {
                target = dragFrom + Integer.signum(velocityX);
                releaseSpeed = Math.abs(velocityX) / 1000f;
            }
        } else if (Math.abs(moved) > from.getWidth() * .3f) {
            target = dragFrom + Integer.signum(moved);
        }
        int clamped = clampIndex(lm, target);
        settlingTarget = clamped;
        settlingSpeed = releaseSpeed;
        return clamped;
    }

    @Nullable
    @Override
    protected RecyclerView.SmoothScroller createScroller(@NonNull RecyclerView.LayoutManager lm) {
        if (recycler == null) return super.createScroller(lm);
        return new LinearSmoothScroller(recycler.getContext()) {
            @Override
            protected void onTargetFound(@NonNull View targetView, @NonNull RecyclerView.State state, @NonNull Action action) {
                int[] d = calculateDistanceToFinalSnap(lm, targetView);
                if (d == null) return;
                int dx = d[0];
                int pageWidth = Math.max(1, targetView.getWidth());
                float remaining = Math.min(1f, Math.abs(dx) / (float) pageWidth);
                int duration = Math.round(180f + 180f * remaining);
                if (releaseSpeed > 0f && dx != 0) duration = Math.round(3f * Math.abs(dx) / releaseSpeed);
                int minDuration = boosted ? 90 : 160;
                duration = Math.max(minDuration, Math.min(360, duration));
                if (settlingSpeed == 0f && dx != 0) settlingSpeed = Math.abs(dx) / (float) duration;
                if (dx != 0) action.update(dx, d[1], duration, EASE_OUT_CUBIC);
            }

            @Override
            protected float calculateSpeedPerPixel(DisplayMetrics dm) {
                return 100f / dm.densityDpi;
            }
        };
    }
}
