package com.grupico.noticas;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.view.View;
import android.view.animation.PathInterpolator;

/**
 * The line at the top while a check for changes takes a moment (#sync-progress): a segment 30% as wide as the screen
 * slides across it every 1.2 s. With animations turned off, a still, fainter line fills the width.
 */
final class SyncLineView extends View {
    private static final float SEGMENT = .3f;

    private final Paint paint = new Paint();
    private final ValueAnimator slide = ValueAnimator.ofFloat(-SEGMENT, 1f);
    private int color;

    SyncLineView(Context ctx) {
        super(ctx);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        slide.setDuration(1_200L);
        slide.setInterpolator(new PathInterpolator(.4f, 0f, .2f, 1f));
        slide.setRepeatCount(ValueAnimator.INFINITE);
        slide.addUpdateListener(a -> invalidate());
    }

    void setColor(int color) {
        this.color = color;
        invalidate();
    }

    /** Matches web `#sync-progress`: fades opacity in/out over 200ms. */
    void setShowing(boolean show) {
        animate().cancel();
        if (!ValueAnimator.areAnimatorsEnabled()) {
            setAlpha(show ? 1f : 0f);
            setVisibility(show ? VISIBLE : GONE);
            return;
        }
        if (show) {
            if (getVisibility() != VISIBLE) {
                setAlpha(0f);
                setVisibility(VISIBLE);
            }
            animate().alpha(1f).setDuration(200).start();
        } else if (getVisibility() == VISIBLE) {
            animate().alpha(0f).setDuration(200).withEndAction(() -> setVisibility(GONE)).start();
        }
    }

    // Runs only while the line can be seen, so a hidden one costs nothing.
    @Override
    public void onVisibilityAggregated(boolean visible) {
        super.onVisibilityAggregated(visible);
        if (!visible) slide.cancel();
        else if (ValueAnimator.areAnimatorsEnabled() && !slide.isStarted()) slide.start();
    }

    @Override
    protected void onDetachedFromWindow() {
        slide.cancel();
        super.onDetachedFromWindow();
    }

    @Override
    protected void onDraw(Canvas canvas) {
        paint.setColor(color);
        if (!slide.isStarted()) {
            paint.setAlpha(paint.getAlpha() / 2);
            canvas.drawRect(0, 0, getWidth(), getHeight(), paint);
            return;
        }
        float start = (float) slide.getAnimatedValue() * getWidth();
        canvas.drawRect(start, 0, start + SEGMENT * getWidth(), getHeight(), paint);
    }
}
