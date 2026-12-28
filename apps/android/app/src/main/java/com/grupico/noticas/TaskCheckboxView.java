package com.grupico.noticas;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PathMeasure;
import android.view.View;
import android.view.animation.LinearInterpolator;
import android.view.animation.PathInterpolator;

/**
 * The task checkbox as `packages/board/src/styles.css` draws it: a sharp 16.8dp square with a 1.6dp stroke in the
 * task ink; done, the square goes and an enlarged accent tick takes its place.
 *
 * Ticking plays the board's .task-completing motion: the box presses in (check-pop, 380ms), and at 34ms
 * (--check-release, CHECK_RELEASE in sounds.js) the tick draws (200ms), a square ripple spreads (400ms) and three
 * square sparks flare (360ms). Reopening plays check-return (340ms) as the tick undraws.
 */
final class TaskCheckboxView extends View {
    private static final float RELEASE = 34f;
    private static final PathInterpolator EASE = new PathInterpolator(.2f, .8f, .2f, 1f);
    private static final PathInterpolator EASE_OUT = new PathInterpolator(0f, 0f, .58f, 1f);

    private final float density;
    private final Paint borderPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint checkPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint ripplePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint sparkPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path checkPath = new Path();
    private final Path drawnPath = new Path();

    private boolean subtask;
    private boolean checked;
    private int inkColor;
    private float cornerRadius;
    private ValueAnimator animator;
    // -1 when still; otherwise ms into the motion, which starts after its delay (negative while waiting).
    private float elapsed = -1f;
    private boolean completing;

    TaskCheckboxView(Context ctx, boolean subtask) {
        super(ctx);
        this.density = ctx.getResources().getDisplayMetrics().density;
        this.subtask = subtask;
        borderPaint.setStyle(Paint.Style.STROKE);
        borderPaint.setStrokeWidth(1.6f * density);
        borderPaint.setStrokeCap(Paint.Cap.SQUARE);
        borderPaint.setStrokeJoin(Paint.Join.MITER);

        checkPaint.setStyle(Paint.Style.STROKE);
        checkPaint.setStrokeWidth(2.5f * density);
        checkPaint.setStrokeCap(Paint.Cap.SQUARE);
        checkPaint.setStrokeJoin(Paint.Join.MITER);

        ripplePaint.setStyle(Paint.Style.STROKE);
        ripplePaint.setStrokeWidth(1f * density);
        sparkPaint.setStyle(Paint.Style.FILL);

        setClickable(true);
        setFocusable(true);
        setContentDescription("Toggle task");
    }

    void setSubtask(boolean subtask) {
        if (this.subtask == subtask) return;
        this.subtask = subtask;
        requestLayout();
        invalidate();
    }

    void bind(boolean isChecked, ThemePalette palette, boolean isReadOnly, boolean haptics) {
        this.checked = isChecked;
        inkColor = palette.foreground;
        cornerRadius = palette.surfaceStyle.radiusCheckDp * density;
        borderPaint.setColor(inkColor);
        checkPaint.setColor(palette.accent);
        ripplePaint.setColor(palette.foreground);
        sparkPaint.setColor(palette.muted);
        setAlpha(isReadOnly ? 0.55f : 1f);
        setEnabled(!isReadOnly);
        setContentDescription(isChecked ? "Completed task" : "Incomplete task");
        invalidate();
    }

    boolean isChecked() { return checked; }

    /** Ticks the box with the board's completion motion, `delayMs` after now (a subtask's cascade). */
    void playCompletion(long delayMs) {
        start(true, delayMs, 34 + 400);
    }

    /** Unticks the box with check-return as the tick undraws. */
    void playReopen() {
        start(false, 0, 340);
    }

    /** Toggles with the matching motion, for screens that redraw the box themselves afterwards. */
    void animateToggleFeedback() {
        if (checked) playReopen();
        else playCompletion(0);
    }

    private void start(boolean complete, long delayMs, long length) {
        if (animator != null) animator.cancel();
        completing = complete;
        checked = complete;
        elapsed = -delayMs - 0.001f;
        animator = ValueAnimator.ofFloat(-delayMs, length);
        animator.setDuration(delayMs + length);
        animator.setInterpolator(new LinearInterpolator());
        animator.addUpdateListener(a -> {
            elapsed = (float) a.getAnimatedValue();
            invalidate();
        });
        ValueAnimator mine = animator;
        animator.addListener(new android.animation.AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(android.animation.Animator a) {
                if (animator != mine) return;
                animator = null;
                elapsed = -1f;
                invalidate();
            }
        });
        animator.start();
    }

    @Override
    protected void onDetachedFromWindow() {
        if (animator != null) animator.cancel();
        super.onDetachedFromWindow();
    }

    @Override
    protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        int w = resolveSize(Math.round(40f * density), widthMeasureSpec);
        int h = resolveSize(Math.round(44f * density), heightMeasureSpec);
        setMeasuredDimension(w, h);
    }

    // A keyframe track, each span eased with --ease as the CSS animation does between keyframes.
    private static float track(float t, float[] stops, float[] values) {
        if (t <= stops[0]) return values[0];
        for (int i = 1; i < stops.length; i++) {
            if (t <= stops[i]) {
                float f = (t - stops[i - 1]) / (stops[i] - stops[i - 1]);
                return values[i - 1] + (values[i] - values[i - 1]) * EASE.getInterpolation(f);
            }
        }
        return values[values.length - 1];
    }

    private static float clamp01(float v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

    private static final float[] COMPLETE_STOPS = {0f, .09f, .34f, .64f, 1f};
    private static final float[] COMPLETE_SCALE = {1f, .86f, 1.13f, .98f, 1f};
    private static final float[] COMPLETE_RING = {1f, 1f, .4f, .15f, 0f};
    private static final float[] UNCOMPLETE_STOPS = {0f, .45f, 1f};
    private static final float[] UNCOMPLETE_SCALE = {1f, .92f, 1f};
    private static final float[] SPARK_STOPS = {0f, .28f, 1f};
    private static final float[] SPARK_SCALE = {.82f, 1.08f, 1.2f};
    private static final float[][] SPECKS = {{4.4f, 8.3f, 2f}, {21.5f, 3.3f, 2.4f}, {27.4f, 21f, 1.6f}};
    private final PathMeasure pathMeasure = new PathMeasure();

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        float cx = getWidth() * 0.5f;
        float cy = getHeight() * 0.5f;
        float half = (16.8f * density) * 0.5f;

        boolean running = animator != null;
        boolean moving = running && elapsed >= 0f;
        float scale = 1f;
        float ringAlpha = checked ? 0f : 1f;
        float tickProgress = checked ? 1f : 0f;

        if (running && !moving && completing) {
            // Waiting for its turn in a cascade: the box keeps its unticked look.
            ringAlpha = 1f;
            tickProgress = 0f;
        } else if (moving && completing) {
            float f = clamp01(elapsed / 380f);
            scale = track(f, COMPLETE_STOPS, COMPLETE_SCALE);
            ringAlpha = track(f, COMPLETE_STOPS, COMPLETE_RING);
            tickProgress = EASE_OUT.getInterpolation(clamp01((elapsed - RELEASE) / 200f));
        } else if (moving) {
            float f = clamp01(elapsed / 340f);
            scale = track(f, UNCOMPLETE_STOPS, UNCOMPLETE_SCALE);
            ringAlpha = f < .45f ? EASE.getInterpolation(f / .45f) : 1f;
            tickProgress = 1f - EASE_OUT.getInterpolation(clamp01(elapsed / 200f));
        }

        canvas.save();
        canvas.scale(scale, scale, cx, cy);
        if (ringAlpha > 0f) {
            borderPaint.setAlpha(Math.round(255 * ringAlpha));
            if (cornerRadius > 0f) {
                canvas.drawRoundRect(cx - half, cy - half, cx + half, cy + half, cornerRadius, cornerRadius, borderPaint);
            } else {
                canvas.drawRect(cx - half, cy - half, cx + half, cy + half, borderPaint);
            }
        }
        if (tickProgress > 0f) {
            // The tick at its done size: M5 12 L9 16 L19 6 on a 24 grid drawn 22.7dp wide (20 * 0.84 * 1.35).
            float s = (22.7f * density) / 24f;
            float ox = cx - 12f * s;
            float oy = cy - 12f * s;
            checkPath.reset();
            checkPath.moveTo(ox + 5f * s, oy + 12f * s);
            checkPath.lineTo(ox + 9f * s, oy + 16f * s);
            checkPath.lineTo(ox + 19f * s, oy + 6f * s);
            if (tickProgress >= 1f) {
                canvas.drawPath(checkPath, checkPaint);
            } else {
                pathMeasure.setPath(checkPath, false);
                drawnPath.reset();
                pathMeasure.getSegment(0f, pathMeasure.getLength() * tickProgress, drawnPath, true);
                canvas.drawPath(drawnPath, checkPaint);
            }
        }
        canvas.restore();

        if (moving && completing) {
            // check-ripple: the box's outline spreads to 1.8x and fades, from 34ms over 400ms.
            float r = (elapsed - RELEASE) / 400f;
            if (r >= 0f && r <= 1f) {
                float e = EASE.getInterpolation(r);
                float rs = .85f + (1.8f - .85f) * e;
                ripplePaint.setColor(inkColor);
                ripplePaint.setAlpha(Math.round(255 * .55f * (1f - e)));
                float rh = (half + density) * rs;
                if (cornerRadius > 0f) {
                    canvas.drawRoundRect(cx - rh, cy - rh, cx + rh, cy + rh, cornerRadius * rs, cornerRadius * rs, ripplePaint);
                } else {
                    canvas.drawRect(cx - rh, cy - rh, cx + rh, cy + rh, ripplePaint);
                }
            }
            // check-sparks: three square specks in a 32dp box, from 34ms over 360ms.
            float k = (elapsed - RELEASE) / 360f;
            if (k >= 0f && k <= 1f) {
                float ks = track(k, SPARK_STOPS, SPARK_SCALE);
                float a = k < .28f ? .85f * (k / .28f) : .85f * (1f - (k - .28f) / .72f);
                sparkPaint.setAlpha(Math.round(255 * Math.max(0f, a)));
                float box = 32f * density;
                canvas.save();
                canvas.scale(ks, ks, cx, cy);
                for (float[] sp : SPECKS) {
                    float x = cx - box / 2f + sp[0] * density;
                    float y = cy - box / 2f + sp[1] * density;
                    canvas.drawRect(x, y, x + sp[2] * density, y + sp[2] * density, sparkPaint);
                }
                canvas.restore();
            }
        }
    }
}
