package com.grupico.noticas;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Rect;
import android.graphics.drawable.BitmapDrawable;
import android.view.View;
import android.view.ViewGroup;

import androidx.core.view.OneShotPreDrawListener;

import java.util.ArrayList;
import java.util.List;

/**
 * The fade from one category to another. The pager fades the old lists out, then the new ones in
 * (DefaultItemAnimator); the category's title, list tabs and FAB (when entering or leaving an empty category) keep
 * step with it. Their views take the new category's content at once, so what fades out is a picture of how they looked.
 */
final class CategoryFade {
    /** Outgoing content clears quickly (easeExit), then incoming content settles smoothly (ease). */
    static final long OUT_MS = 90L;
    static final long IN_MS = 140L;

    private final ViewGroup host;
    private final List<View> waiting = new ArrayList<>();
    private final List<Animator> leaving = new ArrayList<>();
    private final Runnable start = this::start;
    private final Runnable fadeIn = this::fadeIn;

    /** @param host The view the pictures of the old content are drawn over, holding every view that fades. */
    CategoryFade(ViewGroup host) {
        this.host = host;
    }

    /** Leaves a picture of the view in its place, to fade out. Call it before the view changes, and in() after. */
    void out(View view) {
        if (!ValueAnimator.areAnimatorsEnabled()) return;
        int w = view.getWidth();
        int h = view.getHeight();
        if (!view.isShown() || w <= 0 || h <= 0 || view.getAlpha() == 0f) return;
        Bitmap shot = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(shot);
        // A view drawn by hand doesn't apply its own scroll.
        canvas.translate(-view.getScrollX(), -view.getScrollY());
        view.draw(canvas);

        Rect place = new Rect(0, 0, w, h);
        host.offsetDescendantRectToMyCoords(view, place);
        BitmapDrawable picture = new BitmapDrawable(view.getResources(), shot);
        picture.setBounds(place);
        // A quick second switch starts from as far as the view had faded in.
        int from = Math.round(255 * view.getAlpha());
        picture.setAlpha(from);
        host.getOverlay().add(picture);
        ObjectAnimator fade = ObjectAnimator.ofInt(picture, "alpha", from, 0);
        fade.setDuration(OUT_MS);
        fade.setInterpolator(UiStyle.EASE_EXIT);
        fade.addListener(new AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(Animator a) { host.getOverlay().remove(picture); }
        });
        leaving.add(fade);
    }

    /** Hides the views, which have their new content, and starts the fade: the pictures out, then the views in. */
    void in(List<View> views) {
        host.removeCallbacks(start);
        host.removeCallbacks(fadeIn);
        // Views a quick second switch caught still waiting may not be among these.
        for (View view : waiting) view.setAlpha(1f);
        waiting.clear();
        if (!ValueAnimator.areAnimatorsEnabled()) {
            leaving.clear();
            return;
        }
        waiting.addAll(views);
        for (View view : waiting) {
            view.animate().cancel();
            view.setAlpha(0f);
        }
        // The pager starts its fade on the frame after it has laid out the new pages, which can take a few frames.
        OneShotPreDrawListener.add(host, () -> {
            host.removeCallbacks(start);
            host.postOnAnimation(start);
        });
    }

    private void start() {
        for (Animator fade : leaving) fade.start();
        leaving.clear();
        // A posted wait, as DefaultItemAnimator's is, keeps step with it whatever speed the phone plays animations at.
        host.postOnAnimationDelayed(fadeIn, OUT_MS);
    }

    private void fadeIn() {
        for (View view : waiting) {
            view.animate().alpha(1f).setDuration(IN_MS).setInterpolator(UiStyle.EASE).start();
        }
        waiting.clear();
    }
}
