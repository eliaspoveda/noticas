package com.grupico.noticas;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Matrix;
import android.graphics.RectF;
import android.graphics.drawable.Drawable;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.widget.ImageView;

/**
 * The image viewer's picture (image-views.js showImageViewer): fitted whole at first, then zoomed by a pinch or a
 * double tap, up to five times, and dragged around once zoomed, never past its edges. A single tap is left to
 * {@link #setOnClickListener}, so a tap can still do what it did before.
 */
final class ZoomImageView extends ImageView {
    private static final float MAX_ZOOM = 5f;
    private static final float TAP_ZOOM = 2.5f;

    private final Matrix fit = new Matrix();
    private final Matrix zoom = new Matrix();
    private final Matrix shown = new Matrix();
    private final float[] values = new float[9];
    private final ScaleGestureDetector scaler;
    private final GestureDetector gestures;
    private ValueAnimator settling;
    private Runnable onSwipeNext;
    private Runnable onSwipePrev;

    void setOnSwipe(Runnable onPrev, Runnable onNext) {
        this.onSwipePrev = onPrev;
        this.onSwipeNext = onNext;
    }

    ZoomImageView(Context ctx) {
        super(ctx);
        setScaleType(ScaleType.MATRIX);
        scaler = new ScaleGestureDetector(ctx, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
            @Override public boolean onScale(ScaleGestureDetector d) {
                float factor = d.getScaleFactor();
                float target = Math.max(1f, Math.min(MAX_ZOOM, scale() * factor));
                factor = target / scale();
                zoom.postScale(factor, factor, d.getFocusX(), d.getFocusY());
                apply();
                return true;
            }
        });
        // A double tap shouldn't wait for a quick scale's second tap.
        scaler.setQuickScaleEnabled(false);
        gestures = new GestureDetector(ctx, new GestureDetector.SimpleOnGestureListener() {
            @Override public boolean onDown(MotionEvent e) { return true; }

            @Override public boolean onSingleTapConfirmed(MotionEvent e) { return performClick(); }

            @Override public boolean onDoubleTap(MotionEvent e) {
                if (scale() > 1.01f) animateTo(1f, e.getX(), e.getY());
                else animateTo(TAP_ZOOM, e.getX(), e.getY());
                return true;
            }

            @Override public boolean onScroll(MotionEvent a, MotionEvent b, float dx, float dy) {
                if (scale() <= 1.01f) return false;
                zoom.postTranslate(-dx, -dy);
                apply();
                return true;
            }

            @Override public boolean onFling(MotionEvent a, MotionEvent b, float vx, float vy) {
                if (scale() > 1.01f || a == null || b == null) return false;
                float dx = b.getX() - a.getX();
                float dy = b.getY() - a.getY();
                if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 80f && Math.abs(vx) > 250f) {
                    if (dx < 0 && onSwipeNext != null) { onSwipeNext.run(); return true; }
                    if (dx > 0 && onSwipePrev != null) { onSwipePrev.run(); return true; }
                }
                return false;
            }
        });
    }

    /** How far the picture is zoomed in from its fitted size. */
    float scale() {
        zoom.getValues(values);
        return values[Matrix.MSCALE_X];
    }

    /** Back to the whole picture, fitted, as a new picture is shown. */
    void resetZoom() {
        if (settling != null) settling.cancel();
        zoom.reset();
        apply();
    }

    @Override public void setImageDrawable(Drawable drawable) {
        super.setImageDrawable(drawable);
        fitPicture();
        resetZoom();
    }

    @Override protected void onSizeChanged(int w, int h, int oldw, int oldh) {
        super.onSizeChanged(w, h, oldw, oldh);
        fitPicture();
        apply();
    }

    @Override public boolean onTouchEvent(MotionEvent e) {
        if (getDrawable() == null) return super.onTouchEvent(e);
        if (settling != null && e.getActionMasked() == MotionEvent.ACTION_DOWN) settling.cancel();
        scaler.onTouchEvent(e);
        if (!scaler.isInProgress()) gestures.onTouchEvent(e);
        // Zoomed, the picture keeps the drag from whatever holds it.
        if (scale() > 1.01f && getParent() != null) getParent().requestDisallowInterceptTouchEvent(true);
        return true;
    }

    // The picture fitted whole inside the view and centred, as FIT_CENTER would place it.
    private void fitPicture() {
        Drawable d = getDrawable();
        fit.reset();
        if (d == null || getWidth() == 0 || getHeight() == 0
                || d.getIntrinsicWidth() <= 0 || d.getIntrinsicHeight() <= 0) return;
        fit.setRectToRect(new RectF(0, 0, d.getIntrinsicWidth(), d.getIntrinsicHeight()),
                new RectF(0, 0, getWidth(), getHeight()), Matrix.ScaleToFit.CENTER);
    }

    // Keeps the zoomed picture over the view: centred along a side it doesn't fill, edge to edge along one it does.
    private void apply() {
        Drawable d = getDrawable();
        shown.set(fit);
        shown.postConcat(zoom);
        if (d != null && d.getIntrinsicWidth() > 0 && d.getIntrinsicHeight() > 0) {
            RectF box = new RectF(0, 0, d.getIntrinsicWidth(), d.getIntrinsicHeight());
            shown.mapRect(box);
            float dx = box.width() <= getWidth() ? getWidth() / 2f - box.centerX()
                    : box.left > 0 ? -box.left : box.right < getWidth() ? getWidth() - box.right : 0;
            float dy = box.height() <= getHeight() ? getHeight() / 2f - box.centerY()
                    : box.top > 0 ? -box.top : box.bottom < getHeight() ? getHeight() - box.bottom : 0;
            if (dx != 0 || dy != 0) {
                zoom.postTranslate(dx, dy);
                shown.postTranslate(dx, dy);
            }
        }
        setImageMatrix(shown);
    }

    // A double tap eases to its zoom over 200ms, about the point tapped (none when the system turns animations off).
    private void animateTo(float target, float x, float y) {
        if (settling != null) settling.cancel();
        float from = scale();
        settling = ValueAnimator.ofFloat(from, target);
        settling.setDuration(200);
        settling.setInterpolator(new android.view.animation.PathInterpolator(.2f, .8f, .2f, 1f));
        settling.addUpdateListener(a -> {
            float factor = (float) a.getAnimatedValue() / scale();
            zoom.postScale(factor, factor, x, y);
            apply();
        });
        settling.start();
    }

    @Override
    protected void onDetachedFromWindow() {
        if (settling != null) {
            settling.cancel();
            settling = null;
        }
        super.onDetachedFromWindow();
    }
}
