package com.grupico.noticas;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.animation.OvershootInterpolator;

/**
 * Omarchy-style task checkbox matching `packages/board/src/styles.css`:
 * - Unchecked: sharp 0dp square (16.8x16.8dp) with 1.6dp mitered stroke in `--task-ink`.
 * - Checked: square disappears completely, replaced by an enlarged 2.2dp `--accent` checkmark.
 */
final class TaskCheckboxView extends View {
    private final float density;
    private final Paint borderPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint checkPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path checkPath = new Path();

    private boolean checked;
    private boolean hapticsEnabled = true;

    TaskCheckboxView(Context ctx, boolean subtask) {
        super(ctx);
        this.density = ctx.getResources().getDisplayMetrics().density;
        borderPaint.setStyle(Paint.Style.STROKE);
        borderPaint.setStrokeWidth(1.6f * density);
        borderPaint.setStrokeCap(Paint.Cap.SQUARE);
        borderPaint.setStrokeJoin(Paint.Join.MITER);

        checkPaint.setStyle(Paint.Style.STROKE);
        checkPaint.setStrokeWidth(2.2f * density);
        checkPaint.setStrokeCap(Paint.Cap.SQUARE);
        checkPaint.setStrokeJoin(Paint.Join.MITER);

        setClickable(true);
        setFocusable(true);
        setContentDescription("Toggle task");
    }

    void bind(boolean isChecked, ThemePalette palette, boolean isReadOnly, boolean haptics) {
        this.checked = isChecked;
        this.hapticsEnabled = haptics;
        borderPaint.setColor(palette.foreground);
        checkPaint.setColor(palette.accent);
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
                .setDuration(150L)
                .setInterpolator(new OvershootInterpolator(1.6f))
                .start();
    }

    @Override
    protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        int w = Math.round(40f * density);
        int h = Math.round(44f * density);
        setMeasuredDimension(w, h);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        float cx = getWidth() * 0.5f;
        float cy = getHeight() * 0.5f;

        if (checked) {
            // Enlarged 25x25dp checkmark on 24x24 grid: M5 12 L9 16 L19 6
            float scale = (25f * density) / 24f;
            float ox = cx - 12f * scale;
            float oy = cy - 12f * scale;
            checkPath.reset();
            checkPath.moveTo(ox + 5f * scale, oy + 12f * scale);
            checkPath.lineTo(ox + 9f * scale, oy + 16f * scale);
            checkPath.lineTo(ox + 19f * scale, oy + 6f * scale);
            canvas.drawPath(checkPath, checkPaint);
        } else {
            // Sharp 0dp square: 16.8dp x 16.8dp
            float half = (16.8f * density) * 0.5f;
            canvas.drawRect(cx - half, cy - half, cx + half, cy + half, borderPaint);
        }
    }
}
