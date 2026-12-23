package com.grupico.noticas;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.view.View;
import android.view.animation.LinearInterpolator;

/**
 * Holds the place of a picture still being prepared on this device (.is-preparing): a ring that turns once every
 * 0.8 s, so a large photo that takes a few seconds to shrink reads as work under way. With animations turned off, the
 * ring is still.
 */
final class PreparingImageView extends View {
    private final Paint ring = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final ValueAnimator turn = ValueAnimator.ofFloat(0f, 360f);
    private final int line, muted;

    PreparingImageView(Context ctx, ThemePalette p) {
        super(ctx);
        line = p.line;
        muted = p.muted;
        float r = UiStyle.dp(ctx, p.surfaceStyle.radiusCardDp);
        setBackground(UiStyle.surfaceBox(p.card, 0, 0, 0, r));
        if (r > 0f) setClipToOutline(true);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        ring.setStyle(Paint.Style.STROKE);
        ring.setStrokeWidth(UiStyle.dp(ctx, 2));
        turn.setDuration(800L);
        turn.setInterpolator(new LinearInterpolator());
        turn.setRepeatCount(ValueAnimator.INFINITE);
        turn.addUpdateListener(a -> invalidate());
    }

    @Override
    public void onVisibilityAggregated(boolean visible) {
        super.onVisibilityAggregated(visible);
        if (!visible) turn.cancel();
        else if (ValueAnimator.areAnimatorsEnabled() && !turn.isStarted()) turn.start();
    }

    @Override
    protected void onDetachedFromWindow() {
        turn.cancel();
        super.onDetachedFromWindow();
    }

    @Override
    protected void onDraw(Canvas canvas) {
        float cx = getWidth() / 2f, cy = getHeight() / 2f;
        float r = (UiStyle.dp(getContext(), 22) - ring.getStrokeWidth()) / 2f;
        ring.setColor(line);
        canvas.drawCircle(cx, cy, r, ring);
        ring.setColor(muted);
        float angle = turn.isStarted() ? (float) turn.getAnimatedValue() : 0f;
        canvas.drawArc(cx - r, cy - r, cx + r, cy + r, angle - 135f, 90f, false, ring);
    }
}
