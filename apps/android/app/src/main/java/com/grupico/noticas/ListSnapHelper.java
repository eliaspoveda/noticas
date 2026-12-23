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
    private float releaseSpeed;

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
        dragFrom = from;
        releaseSpeed = 0f;
    }

    /** A tab tap or a jump: there is no swipe to count from. */
    void clearDrag() {
        dragFrom = RecyclerView.NO_POSITION;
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
        View from = lm.findViewByPosition(dragFrom);
        if (moved == Integer.MIN_VALUE || from == null || from.getWidth() == 0) return super.findSnapView(lm);
        int target = dragFrom;
        if (Math.abs(moved) > from.getWidth() * .3f) target = dragFrom + Integer.signum(moved);
        View v = lm.findViewByPosition(clampIndex(lm, target));
        return v != null ? v : super.findSnapView(lm);
    }

    @Override
    public int findTargetSnapPosition(RecyclerView.LayoutManager lm, int velocityX, int velocityY) {
        if (dragFrom == RecyclerView.NO_POSITION) return super.findTargetSnapPosition(lm, velocityX, velocityY);
        int moved = movedFrom(lm, dragFrom);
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
        return clampIndex(lm, target);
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
                duration = Math.max(160, Math.min(360, duration));
                if (dx != 0) action.update(dx, d[1], duration, EASE_OUT_CUBIC);
            }

            @Override
            protected float calculateSpeedPerPixel(DisplayMetrics dm) {
                return 100f / dm.densityDpi;
            }
        };
    }
}
