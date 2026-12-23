package com.grupico.noticas;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.app.Dialog;
import android.content.Context;
import android.graphics.Insets;
import android.graphics.drawable.ColorDrawable;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsAnimation;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;

import java.util.List;
import java.util.function.Consumer;
import java.util.function.IntConsumer;

/**
 * Keyboard-riding bottom sheet scaffold shared by `showNewItemSheet` and `showNewListScreen`:
 * IME insets tracking, `WindowInsetsAnimation.Callback`, 400ms fallback entrance, dim-fading
 * exit, backdrop tap, and scroll-aware velocity swipe-to-dismiss.
 */
final class KeyboardBottomSheet {
    final Dialog dialog;
    final LinearLayout surface;
    private final Context ctx;
    private Runnable onCloseRequest;
    private Consumer<Boolean> keyboardOverlay;
    private Runnable onDismiss;
    private boolean leaving;

    KeyboardBottomSheet(Context ctx, ThemePalette p) {
        this.ctx = ctx;
        this.onCloseRequest = this::slideAway;
        this.dialog = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar) {
            @Override
            public boolean onTouchEvent(MotionEvent ev) {
                if (ev.getAction() == MotionEvent.ACTION_OUTSIDE
                        || (ev.getAction() == MotionEvent.ACTION_UP && isOutside(ev))) {
                    requestClose();
                    return true;
                }
                return super.onTouchEvent(ev);
            }

            private boolean isOutside(MotionEvent ev) {
                View decor = getWindow() != null ? getWindow().getDecorView() : null;
                if (decor == null) return false;
                int slop = ViewConfiguration.get(ctx).getScaledWindowTouchSlop();
                float x = ev.getX(), y = ev.getY();
                return x < -slop || y < -slop || x > decor.getWidth() + slop || y > decor.getHeight() + slop;
            }

            @Override
            public void onBackPressed() {
                requestClose();
            }
        };
        dialog.setCanceledOnTouchOutside(false);

        this.surface = new LinearLayout(ctx) {
            private float downX, downY, lastY;
            private long lastT;
            private float velocity;
            private boolean dragging;

            private boolean scrolledDown(View v, float x, float y) {
                if (v instanceof ScrollView) {
                    ScrollView sv = (ScrollView) v;
                    if (sv.getScrollY() > 0) return true;
                    if (sv.getChildCount() > 0 && sv.getChildAt(0).getHeight() > sv.getHeight()) return true;
                }
                if (v.canScrollVertically(-1) || v.canScrollVertically(1)) return true;
                if (v instanceof ViewGroup) {
                    ViewGroup g = (ViewGroup) v;
                    for (int i = 0; i < g.getChildCount(); i++) {
                        View c = g.getChildAt(i);
                        if (x >= c.getLeft() && x < c.getRight() && y >= c.getTop() && y < c.getBottom()
                                && scrolledDown(c, x - c.getLeft() + c.getScrollX(), y - c.getTop() + c.getScrollY())) {
                            return true;
                        }
                    }
                }
                return false;
            }

            @Override
            public boolean onInterceptTouchEvent(MotionEvent ev) {
                switch (ev.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        downX = ev.getRawX();
                        downY = ev.getRawY();
                        lastY = downY;
                        lastT = ev.getEventTime();
                        velocity = 0;
                        dragging = false;
                        if (scrolledDown(this, ev.getX(), ev.getY())) downY = Float.NaN;
                        break;
                    case MotionEvent.ACTION_MOVE:
                        if (Float.isNaN(downY) || leaving) break;
                        float dy = ev.getRawY() - downY, dx = ev.getRawX() - downX;
                        float start = UiStyle.dp(ctx, 10);
                        if (Math.abs(dx) < start && Math.abs(dy) < start) break;
                        if (dy <= Math.abs(dx)) {
                            downY = Float.NaN;
                            break;
                        }
                        dragging = true;
                        downY = ev.getRawY();
                        return true;
                }
                return false;
            }

            @Override
            public boolean onTouchEvent(MotionEvent ev) {
                if (!dragging) return super.onTouchEvent(ev);
                View root = this;
                switch (ev.getActionMasked()) {
                    case MotionEvent.ACTION_MOVE: {
                        long dt = ev.getEventTime() - lastT;
                        if (dt > 0) {
                            velocity = (ev.getRawY() - lastY) / dt / getResources().getDisplayMetrics().density;
                        }
                        lastY = ev.getRawY();
                        lastT = ev.getEventTime();
                        float d = Math.max(0, ev.getRawY() - downY);
                        root.setTranslationY(d);
                        Window win = dialog.getWindow();
                        if (win != null) {
                            WindowManager.LayoutParams lp = win.getAttributes();
                            lp.dimAmount = .44f * (1f - Math.min(1f, d / Math.max(1, root.getHeight())));
                            win.setAttributes(lp);
                        }
                        return true;
                    }
                    case MotionEvent.ACTION_UP:
                    case MotionEvent.ACTION_CANCEL: {
                        dragging = false;
                        float d = root.getTranslationY();
                        boolean far = d > root.getHeight() * .3f;
                        boolean flicked = velocity > .4f;
                        boolean closing = ev.getActionMasked() == MotionEvent.ACTION_UP
                                && velocity >= -.2f && (far || flicked);
                        if (closing) requestClose();
                        if (!leaving) {
                            // A sheet that stays, as when a draft asks first, springs back.
                            root.animate().translationY(0).setDuration(200)
                                    .setInterpolator(UiStyle.EASE)
                                    .setUpdateListener(a -> {
                                        Window win = dialog.getWindow();
                                        if (win != null) {
                                            WindowManager.LayoutParams lp = win.getAttributes();
                                            lp.dimAmount = .44f * (1f - Math.min(1f, root.getTranslationY() / Math.max(1, root.getHeight())));
                                            win.setAttributes(lp);
                                        }
                                    }).start();
                        }
                        return true;
                    }
                }
                return true;
            }
        };
        surface.setOrientation(LinearLayout.VERTICAL);
        UiStyle.applyTopSheetBackground(ctx, surface, p);
        surface.setClickable(true);
    }

    private void requestClose() {
        if (onCloseRequest != null) onCloseRequest.run();
        else slideAway();
    }

    KeyboardBottomSheet setOnCloseRequest(Runnable r) {
        this.onCloseRequest = r != null ? r : this::slideAway;
        return this;
    }

    KeyboardBottomSheet onKeyboardOverlay(Consumer<Boolean> cb) {
        this.keyboardOverlay = cb;
        return this;
    }

    KeyboardBottomSheet onDismiss(Runnable r) {
        this.onDismiss = r;
        return this;
    }

    void slideAway() {
        if (leaving) return;
        leaving = true;
        View focused = dialog.getCurrentFocus();
        UiStyle.hideKeyboard(focused != null ? focused : surface);
        Window win = dialog.getWindow();
        if (surface.getHeight() == 0 || win == null) {
            if (dialog.isShowing()) dialog.dismiss();
            return;
        }
        float startDim = win.getAttributes().dimAmount;
        float from = surface.getTranslationY();
        float to = Math.max(surface.getHeight(), UiStyle.dp(ctx, 240));
        ValueAnimator out = ValueAnimator.ofFloat(0f, 1f);
        out.setDuration(200);
        out.setInterpolator(new android.view.animation.PathInterpolator(.3f, 0f, 1f, 1f));
        out.addUpdateListener(a -> {
            float f = (float) a.getAnimatedValue();
            surface.setTranslationY(from + (to - from) * f);
            WindowManager.LayoutParams lp = win.getAttributes();
            lp.dimAmount = startDim * (1f - f);
            win.setAttributes(lp);
        });
        out.addListener(new AnimatorListenerAdapter() {
            @Override
            public void onAnimationEnd(Animator a) {
                if (dialog.isShowing()) dialog.dismiss();
            }
        });
        out.start();
    }

    void show(View initialFocus) {
        FrameLayout container = new FrameLayout(ctx);
        FrameLayout lift = new FrameLayout(ctx);
        int maxW = Math.min(ctx.getResources().getDisplayMetrics().widthPixels, UiStyle.dp(ctx, 640));
        lift.addView(surface, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        container.addView(lift, new FrameLayout.LayoutParams(
                maxW, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL));
        container.setOnTouchListener((v, ev) -> {
            if (ev.getActionMasked() == MotionEvent.ACTION_UP && ev.getY() < lift.getY()) {
                requestClose();
            }
            return true;
        });

        final int[] imeShown = {0};
        final boolean[] imeVisible = {false};
        final int[] navBottom = {0};
        final boolean[] imeAnimating = {false};
        final boolean[] entered = {false};
        IntConsumer place = ime -> lift.setTranslationY(-Math.max(0, ime - navBottom[0]));
        container.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
            navBottom[0] = bars.bottom;
            v.setPadding(0, bars.top, 0, bars.bottom);
            int ime = insets.getInsets(WindowInsets.Type.ime()).bottom;
            imeShown[0] = ime;
            boolean visible = insets.isVisible(WindowInsets.Type.ime());
            boolean hidden = imeVisible[0] && !visible;
            imeVisible[0] = visible;
            if (!imeAnimating[0] && entered[0]) place.accept(ime);
            Window win = dialog.getWindow();
            if (hidden && !leaving && win != null && win.getDecorView().hasWindowFocus()
                    && dialog.getCurrentFocus() instanceof EditText) {
                requestClose();
            }
            return insets;
        });
        container.setWindowInsetsAnimationCallback(new WindowInsetsAnimation.Callback(
                WindowInsetsAnimation.Callback.DISPATCH_MODE_STOP) {
            private boolean entering;
            private boolean started;
            private int prepareSeq;

            @Override
            public void onPrepare(WindowInsetsAnimation a) {
                if ((a.getTypeMask() & WindowInsets.Type.ime()) == 0) return;
                imeAnimating[0] = true;
                started = false;
                entering = !entered[0];
                int seq = ++prepareSeq;
                container.postDelayed(() -> {
                    if (prepareSeq == seq && !started && imeAnimating[0]) {
                        imeAnimating[0] = false;
                        entering = false;
                        if (entered[0]) place.accept(imeShown[0]);
                    }
                }, 50);
            }

            @Override
            public WindowInsetsAnimation.Bounds onStart(
                    WindowInsetsAnimation a, WindowInsetsAnimation.Bounds bounds) {
                if ((a.getTypeMask() & WindowInsets.Type.ime()) != 0) {
                    started = true;
                    imeAnimating[0] = true;
                    if (!entered[0]) entering = true;
                }
                return bounds;
            }

            @Override
            public WindowInsets onProgress(WindowInsets insets, List<WindowInsetsAnimation> running) {
                WindowInsetsAnimation slide = null;
                for (WindowInsetsAnimation a : running) {
                    if ((a.getTypeMask() & WindowInsets.Type.ime()) != 0) slide = a;
                }
                if (slide == null) return insets;
                if (entered[0] && !imeAnimating[0]) entering = false;
                lift.animate().cancel();
                imeAnimating[0] = true;
                entered[0] = true;
                int ime = insets.getInsets(WindowInsets.Type.ime()).bottom;
                float f = slide.getInterpolatedFraction();
                float lifted = -Math.max(0, ime - navBottom[0]);
                if (entering) lifted += (1f - f) * (lift.getHeight() + navBottom[0]);
                lift.setTranslationY(lifted);
                return insets;
            }

            @Override
            public void onEnd(WindowInsetsAnimation a) {
                if ((a.getTypeMask() & WindowInsets.Type.ime()) == 0) return;
                started = false;
                imeAnimating[0] = false;
                entering = false;
                entered[0] = true;
                place.accept(imeShown[0]);
            }
        });

        dialog.setContentView(container);
        Window w = dialog.getWindow();
        if (w != null) {
            w.setGravity(Gravity.BOTTOM);
            w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            w.setBackgroundDrawable(new ColorDrawable(0x00000000));
            w.setDimAmount(0.44f);
            w.setDecorFitsSystemWindows(false);
            w.setWindowAnimations(0);
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING
                    | WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE);
        }
        lift.setTranslationY(ctx.getResources().getDisplayMetrics().heightPixels);
        Runnable fallbackEnter = () -> {
            if (entered[0] || leaving) return;
            entered[0] = true;
            imeAnimating[0] = false;
            lift.setTranslationY(lift.getHeight() + navBottom[0]);
            lift.animate().translationY(-Math.max(0, imeShown[0] - navBottom[0])).setDuration(260)
                    .setInterpolator(UiStyle.EASE).start();
        };
        lift.postDelayed(fallbackEnter, 400);
        if (keyboardOverlay != null) keyboardOverlay.accept(true);
        dialog.setOnDismissListener(d -> {
            leaving = true;
            lift.removeCallbacks(fallbackEnter);
            if (keyboardOverlay != null) keyboardOverlay.accept(false);
            if (onDismiss != null) onDismiss.run();
        });
        UiStyle.show(dialog);
        if (initialFocus != null) initialFocus.requestFocus();
    }
}
