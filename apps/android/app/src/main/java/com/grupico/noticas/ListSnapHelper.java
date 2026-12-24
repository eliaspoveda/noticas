package com.grupico.noticas;

import android.content.Context;
import android.util.DisplayMetrics;
import android.view.View;
import android.view.animation.Interpolator;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.LinearSmoothScroller;
import androidx.recyclerview.widget.PagerSnapHelper;
import androidx.recyclerview.widget.RecyclerView;

/**
 * Paging between lists matching the web board's phone swipe (list-navigation.js attachListNavigation):
 * a swipe moves once dragged past 30% of the width or flicked faster than 0.3dp/ms, and rapid consecutive
 * swipes in the same direction immediately advance to further lists without waiting for each list to settle.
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
    private float dragStartPos = Float.NaN;
    private int settlingTarget = RecyclerView.NO_POSITION;
    private int settlingDir = 0;
    private float settlingSpeed;
    private int caughtTarget = RecyclerView.NO_POSITION;
    private int caughtDir = 0;
    private float caughtSpeed;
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
        RecyclerView.LayoutManager lm = recycler != null ? recycler.getLayoutManager() : null;
        dragStartPos = lm != null ? currentScrollPosition(lm) : Float.NaN;
        if (settlingTarget != RecyclerView.NO_POSITION && settlingDir != 0) {
            caughtTarget = settlingTarget;
            caughtDir = settlingDir;
            caughtSpeed = settlingSpeed;
        } else {
            caughtTarget = RecyclerView.NO_POSITION;
            caughtDir = 0;
            caughtSpeed = 0f;
        }
        dragFrom = from;
        releaseSpeed = 0f;
        boosted = false;
    }

    /** A tab tap, a jump, or settling to idle: there is no swipe in flight to count from. */
    void clearDrag() {
        dragFrom = RecyclerView.NO_POSITION;
        dragStartPos = Float.NaN;
        settlingTarget = RecyclerView.NO_POSITION;
        settlingDir = 0;
        settlingSpeed = 0f;
        caughtTarget = RecyclerView.NO_POSITION;
        caughtDir = 0;
        caughtSpeed = 0f;
        releaseSpeed = 0f;
        boosted = false;
    }

    private float currentScrollPosition(RecyclerView.LayoutManager lm) {
        if (lm instanceof LinearLayoutManager) {
            int first = ((LinearLayoutManager) lm).findFirstVisibleItemPosition();
            if (first != RecyclerView.NO_POSITION) {
                View v = lm.findViewByPosition(first);
                if (v != null && v.getWidth() > 0) {
                    return first + (-v.getLeft() / (float) v.getWidth());
                }
            }
        }
        return Float.NaN;
    }

    static int clampIndex(int index, int itemCount) {
        if (itemCount <= 0) return 0;
        return Math.max(0, Math.min(itemCount - 1, index));
    }

    static int resolveDragTarget(
            float pos, int dragFrom, float dragStartPos, int caughtTarget, int caughtDir, int itemCount) {
        int target;
        if (caughtTarget != RecyclerView.NO_POSITION && caughtDir != 0) {
            float dragDelta = Float.isNaN(dragStartPos) ? 0f : pos - dragStartPos;
            if (dragDelta * caughtDir > 0.25f) {
                target = caughtTarget + caughtDir;
                target = caughtDir > 0
                        ? Math.max(target, Math.round(pos))
                        : Math.min(target, Math.round(pos));
            } else if (dragDelta * caughtDir >= 0f) {
                target = caughtDir > 0
                        ? Math.max(caughtTarget, Math.round(pos))
                        : Math.min(caughtTarget, Math.round(pos));
            } else {
                target = Math.round(pos);
            }
        } else {
            float pageDelta = pos - dragFrom;
            if (Math.abs(pageDelta) > 0.3f && Math.abs(pageDelta) < 0.7f) {
                target = dragFrom + (pageDelta > 0f ? 1 : -1);
            } else {
                target = Math.round(pos);
            }
        }
        return clampIndex(target, itemCount);
    }

    static int resolveFlingTarget(
            float pos, int dragFrom, float dragStartPos, int caughtTarget, int caughtDir,
            float velocityX, float flickPxPerSecond, int itemCount) {
        int target;
        if (caughtTarget != RecyclerView.NO_POSITION && caughtDir != 0 && velocityX * caughtDir > 0f) {
            target = caughtTarget + caughtDir;
            target = caughtDir > 0
                    ? Math.max(target, (int) Math.floor(pos) + 1)
                    : Math.min(target, (int) Math.ceil(pos) - 1);
        } else if (Math.abs(velocityX) > flickPxPerSecond) {
            target = velocityX > 0f ? (int) Math.floor(pos) + 1 : (int) Math.ceil(pos) - 1;
        } else if (caughtTarget != RecyclerView.NO_POSITION && caughtDir != 0 && velocityX * caughtDir >= 0f) {
            target = resolveDragTarget(pos, dragFrom, dragStartPos, caughtTarget, caughtDir, itemCount);
        } else {
            float pageDelta = pos - dragFrom;
            if (caughtTarget == RecyclerView.NO_POSITION && Math.abs(pageDelta) > 0.3f && Math.abs(pageDelta) < 0.7f) {
                target = dragFrom + (pageDelta > 0f ? 1 : -1);
            } else {
                target = Math.round(pos);
            }
        }
        return clampIndex(target, itemCount);
    }

    static int computeGlideDurationMs(int absDx, int pageWidth, float speedPxPerMs, boolean boosted) {
        int safeWidth = Math.max(1, pageWidth);
        float pages = absDx / (float) safeWidth;
        int baseDuration = Math.min(420,
                Math.round(200f + 200f * Math.min(1f, pages) + 40f * Math.max(0f, pages - 1f)));
        int duration = baseDuration;
        if (speedPxPerMs > 0f && absDx > 0) {
            duration = Math.round(3f * absDx / speedPxPerMs);
        }
        int minDuration = boosted ? 95 : 140;
        return Math.max(minDuration, Math.min(baseDuration, duration));
    }

    @Nullable
    @Override
    public View findSnapView(RecyclerView.LayoutManager lm) {
        if (dragFrom == RecyclerView.NO_POSITION) return super.findSnapView(lm);
        float pos = currentScrollPosition(lm);
        if (Float.isNaN(pos)) return super.findSnapView(lm);

        int exact = Math.round(pos);
        if (Math.abs(pos - exact) < 0.001f && exact == settlingTarget) {
            View v = lm.findViewByPosition(exact);
            if (v != null) return v;
        }

        int target = resolveDragTarget(pos, dragFrom, dragStartPos, caughtTarget, caughtDir, lm.getItemCount());
        if (caughtTarget != RecyclerView.NO_POSITION && caughtDir != 0) {
            float dragDelta = Float.isNaN(dragStartPos) ? 0f : pos - dragStartPos;
            if (dragDelta * caughtDir > 0.25f) {
                releaseSpeed = caughtSpeed * 1.25f;
                boosted = true;
            } else if (dragDelta * caughtDir >= 0f) {
                releaseSpeed = caughtSpeed;
                boosted = false;
            } else {
                releaseSpeed = 0f;
                boosted = false;
            }
        } else {
            releaseSpeed = 0f;
            boosted = false;
        }

        settlingTarget = target;
        settlingDir = Float.compare(target, pos);
        settlingSpeed = releaseSpeed;
        View v = lm.findViewByPosition(target);
        return v != null ? v : super.findSnapView(lm);
    }

    @Override
    public int findTargetSnapPosition(RecyclerView.LayoutManager lm, int velocityX, int velocityY) {
        if (dragFrom == RecyclerView.NO_POSITION) return super.findTargetSnapPosition(lm, velocityX, velocityY);
        float pos = currentScrollPosition(lm);
        if (Float.isNaN(pos)) return super.findTargetSnapPosition(lm, velocityX, velocityY);

        int target = resolveFlingTarget(
                pos, dragFrom, dragStartPos, caughtTarget, caughtDir, velocityX, flickPxPerSecond, lm.getItemCount());
        if (caughtTarget != RecyclerView.NO_POSITION && caughtDir != 0 && velocityX * caughtDir > 0) {
            // Another swipe in the same direction as an in-flight transition advances to the next list immediately.
            releaseSpeed = Math.max(Math.abs(velocityX) / 1000f, caughtSpeed * 1.25f);
            boosted = true;
        } else if (Math.abs(velocityX) > flickPxPerSecond) {
            releaseSpeed = Math.abs(velocityX) / 1000f;
            boosted = false;
        } else if (caughtTarget != RecyclerView.NO_POSITION && caughtDir != 0 && velocityX * caughtDir >= 0) {
            float dragDelta = Float.isNaN(dragStartPos) ? 0f : pos - dragStartPos;
            if (dragDelta * caughtDir > 0.25f) {
                releaseSpeed = caughtSpeed * 1.25f;
                boosted = true;
            } else {
                releaseSpeed = caughtSpeed;
                boosted = false;
            }
        } else {
            releaseSpeed = 0f;
            boosted = false;
        }

        settlingTarget = target;
        settlingDir = Float.compare(target, pos);
        settlingSpeed = releaseSpeed;
        return target;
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
                int duration = computeGlideDurationMs(Math.abs(dx), targetView.getWidth(), releaseSpeed, boosted);
                if (dx != 0) {
                    settlingSpeed = Math.max(releaseSpeed, Math.abs(dx) / (float) duration);
                    action.update(dx, d[1], duration, EASE_OUT_CUBIC);
                }
            }

            @Override
            protected float calculateSpeedPerPixel(DisplayMetrics dm) {
                float defaultMsPerPx = 100f / dm.densityDpi;
                return releaseSpeed > 0f ? Math.min(defaultMsPerPx, 1f / releaseSpeed) : defaultMsPerPx;
            }
        };
    }
}
