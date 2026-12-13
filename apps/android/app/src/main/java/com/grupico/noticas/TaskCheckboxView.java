package com.grupico.noticas;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.animation.OvershootInterpolator;

/**
 * Custom anti-aliased themed rounded checkbox View with vector checkmark and tactile pop animation.
 * Replaces stock OEM CheckBox for crisp visual alignment across all 25 Noticas themes.
 */
final class TaskCheckboxView extends View {
    private final float density;
    private final float boxDp;
    private final Paint borderPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint fillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint checkPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF boxRect = new RectF();
    private final Path checkPath = new Path();

    private boolean checked;
    private boolean readOnly;
    private boolean hapticsEnabled = true;

    TaskCheckboxView(Context ctx, boolean subtask) {
        super(ctx);
        this.density = ctx.getResources().getDisplayMetrics().density;
        this.boxDp = subtask ? 17f : 20f;
        borderPaint.setStyle(Paint.Style.STROKE);
        borderPaint.setStrokeWidth(1.75f * density);
        fillPaint.setStyle(Paint.Style.FILL);
        checkPaint.setStyle(Paint.Style.STROKE);
        checkPaint.setStrokeWidth(2.1f * density);
        checkPaint.setStrokeCap(Paint.Cap.ROUND);
        checkPaint.setStrokeJoin(Paint.Join.ROUND);
        setClickable(true);
        setFocusable(true);
        setContentDescription("Toggle task");
    }

    void bind(boolean isChecked, ThemePalette palette, boolean isReadOnly, boolean haptics) {
        this.checked = isChecked;
        this.readOnly = isReadOnly;
        this.hapticsEnabled = haptics;
        borderPaint.setColor(palette.muted);
        fillPaint.setColor(palette.accent);
        checkPaint.setColor(palette.dark ? 0xFF0a0b0c : 0xFFffffff);
        setAlpha(isReadOnly ? 0.55f : 1f);
        setEnabled(!isReadOnly);
        setContentDescription(isChecked ? "Completed task" : "Incomplete task");
        invalidate();
    }

    void animateToggleFeedback() {
        if (hapticsEnabled) {
            performHapticFeedback(HapticFeedbackConstants.CONFIRM);
        }
        animate().cancel();
        setScaleX(0.84f);
        setScaleY(0.84f);
        animate()
                .scaleX(1f)
                .scaleY(1f)
                .setDuration(140L)
                .setInterpolator(new OvershootInterpolator(1.8f))
                .start();
    }

    @Override
    protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        int size = Math.round((boxDp + 18f) * density);
        setMeasuredDimension(size, size);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        float boxPx = boxDp * density;
        float left = (getWidth() - boxPx) * 0.5f;
        float top = (getHeight() - boxPx) * 0.5f;
        float radius = 6f * density;
        boxRect.set(left, top, left + boxPx, top + boxPx);

        if (checked) {
            canvas.drawRoundRect(boxRect, radius, radius, fillPaint);
            checkPath.reset();
            checkPath.moveTo(left + boxPx * 0.25f, top + boxPx * 0.52f);
            checkPath.lineTo(left + boxPx * 0.44f, top + boxPx * 0.70f);
            checkPath.lineTo(left + boxPx * 0.76f, top + boxPx * 0.32f);
            canvas.drawPath(checkPath, checkPaint);
        } else {
            canvas.drawRoundRect(boxRect, radius, radius, borderPaint);
        }
    }
}
