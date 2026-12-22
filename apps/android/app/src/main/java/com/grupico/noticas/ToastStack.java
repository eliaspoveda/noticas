package com.grupico.noticas;

import android.animation.LayoutTransition;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.PathInterpolator;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.core.graphics.ColorUtils;

import java.util.ArrayList;
import java.util.List;

/**
 * The board's toasts, as packages/board/src/toasts.js draws them on phones: a --panel box with the 2px accent ring,
 * a 12px message, an outlined Undo in the accent and a close button. Undo toasts stay 6 s, confirmations 3 s; at most
 * three show, the newest Undo on top. They rise in over 260 ms and fade out over 160 ms.
 */
final class ToastStack {
    private static final int LIMIT = 3;
    private static final long UNDO_MS = 6_000;
    private static final long TIMED_MS = 3_000;
    private static final PathInterpolator EASE = new PathInterpolator(.2f, .8f, .2f, 1f);

    private final Context ctx;
    private final LinearLayout stack;
    private final FrameLayout home;
    private int homeMargin;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final List<Entry> entries = new ArrayList<>();
    private ThemePalette palette;
    private UiStyle.Fonts fonts;

    boolean isAttachedTo(FrameLayout parent) {
        return stack.getParent() == parent;
    }

    private static final class Entry {
        View view;
        Runnable expire;
        boolean undo;
        boolean error;
        boolean timed;
        long remaining;
        long startedAt;
    }

    // While Noticas is out of view a toast's timer waits, as the web's does while the page is hidden (toasts.js).
    private boolean hidden;

    void pause() {
        hidden = true;
        long now = android.os.SystemClock.uptimeMillis();
        for (Entry e : entries) {
            if (!e.timed || e.startedAt == 0) continue;
            handler.removeCallbacks(e.expire);
            e.remaining = Math.max(0, e.remaining - (now - e.startedAt));
            e.startedAt = 0;
        }
    }

    private float chromeTranslationY;

    void setChromeTranslationY(float dy, long durationMs, PathInterpolator ease) {
        chromeTranslationY = dy;
        if (stack.getParent() != home) return;
        stack.animate().cancel();
        if (durationMs > 0) {
            stack.animate().translationY(dy).setDuration(durationMs).setInterpolator(ease).start();
        } else {
            stack.setTranslationY(dy);
        }
    }

    void resume() {
        hidden = false;
        for (Entry e : entries) startTimer(e);
    }

    private void startTimer(Entry e) {
        if (!e.timed || hidden || e.startedAt != 0) return;
        e.startedAt = android.os.SystemClock.uptimeMillis();
        handler.postDelayed(e.expire, e.remaining);
    }

    ToastStack(Context ctx, FrameLayout parent) {
        this.ctx = ctx;
        home = parent;
        stack = new LinearLayout(ctx);
        stack.setOrientation(LinearLayout.VERTICAL);
        stack.setGravity(Gravity.CENTER_HORIZONTAL);
        stack.setClipChildren(false);
        stack.setClipToPadding(false);
        LayoutTransition lt = new LayoutTransition();
        lt.disableTransitionType(LayoutTransition.APPEARING);
        lt.disableTransitionType(LayoutTransition.DISAPPEARING);
        lt.setDuration(LayoutTransition.CHANGE_APPEARING, 240);
        lt.setDuration(LayoutTransition.CHANGE_DISAPPEARING, 240);
        lt.setInterpolator(LayoutTransition.CHANGE_APPEARING, EASE);
        lt.setInterpolator(LayoutTransition.CHANGE_DISAPPEARING, EASE);
        lt.setStartDelay(LayoutTransition.CHANGE_DISAPPEARING, 0);
        lt.setStartDelay(LayoutTransition.CHANGE_APPEARING, 0);
        stack.setLayoutTransition(lt);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        parent.addView(stack, lp);
    }

    View view() { return stack; }

    void setTheme(ThemePalette palette, UiStyle.Fonts fonts) {
        this.palette = palette;
        this.fonts = fonts;
    }

    /** Keeps the stack above the + button, 12dp clear of it, and 16dp from the screen's sides. */
    void place(int bottomMargin, int screenWidth) {
        homeMargin = bottomMargin;
        if (stack.getParent() == home) setBottomMargin(bottomMargin);
        int max = Math.min(UiStyle.dp(ctx, 560), screenWidth - UiStyle.dp(ctx, 32));
        for (Entry e : entries) e.view.setMinimumWidth(0);
        stack.setTag(max);
    }

    private void setBottomMargin(int margin) {
        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) stack.getLayoutParams();
        lp.bottomMargin = margin;
        stack.setLayoutParams(lp);
    }

    /**
     * Moves the toasts over an open page, whose window covers the board's, or back to the board with null, as the web
     * shows a dialog's notices in the dialog (toasts.js `host`). Their timers go on.
     */
    void showIn(FrameLayout page) {
        FrameLayout parent = page != null ? page : home;
        if (stack.getParent() == parent) return;
        if (stack.getParent() != null) ((ViewGroup) stack.getParent()).removeView(stack);
        parent.addView(stack);
        setBottomMargin(parent == home ? homeMargin : UiStyle.dp(ctx, 16));
        stack.animate().cancel();
        stack.setTranslationY(parent == home ? chromeTranslationY : 0f);
        // A page closing into its card fades out everything on it, these too (UiStyle.shrinkIntoCard).
        stack.setAlpha(1f);
    }

    /** A toast with Undo. */
    void showUndo(String message, Runnable onUndo) {
        show(message, "Undo", onUndo, true, false);
    }

    /** A toast with Undo whose words take more than one line. */
    void showUndoWrapped(String message, Runnable onUndo) {
        show(message, "Undo", onUndo, true, true);
    }

    /** A confirmation that leaves on a shorter timer. */
    void showTimed(String message, boolean wrap) {
        show(message, null, null, false, wrap);
    }

    /** A notice with an action, which stays until acted on or dismissed (the web's kept, untimed toasts). */
    void showKept(String message, String actionLabel, Runnable onAction) {
        show(message, actionLabel, onAction, false, true, true, false);
    }

    /** An error toast: stays until dismissed or until a later action succeeds (matching web toasts.js). */
    void showError(String message) {
        show(message, null, null, false, true, true, true);
    }

    /** Dismisses any active error toast (called when a subsequent action succeeds). */
    void clearError() {
        for (Entry e : new ArrayList<>(entries)) if (e.error) remove(e, true);
    }

    /** Adding a task dismisses the Undo toasts (toasts.dismissUndo). */
    void clearUndo() {
        for (Entry e : new ArrayList<>(entries)) if (e.undo) remove(e, true);
    }

    void clear() {
        for (Entry e : new ArrayList<>(entries)) remove(e, false);
    }

    private void show(String message, String actionLabel, Runnable onAction, boolean undo, boolean wrap) {
        show(message, actionLabel, onAction, undo, wrap, false, false);
    }

    private void show(String message, String actionLabel, Runnable onAction, boolean undo, boolean wrap, boolean stays, boolean error) {
        if (palette == null) return;
        Entry entry = new Entry();
        entry.undo = undo;
        entry.error = error;
        LinearLayout box = new LinearLayout(ctx);
        box.setOrientation(LinearLayout.HORIZONTAL);
        box.setGravity(Gravity.CENTER_VERTICAL);
        box.setBackground(UiStyle.sharpBox(palette.surface, error ? palette.danger : palette.accent, UiStyle.dp(ctx, 2)));
        int pad = UiStyle.dp(ctx, 8);
        box.setPadding(UiStyle.dp(ctx, 16), pad, pad, pad);
        Object max = stack.getTag();
        int maxWidth = max instanceof Integer ? (Integer) max : UiStyle.dp(ctx, 360);

        TextView text = new TextView(ctx);
        text.setText(message);
        text.setTypeface(fonts.regular);
        text.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        text.setLineSpacing(0, 1.15f);
        text.setTextColor(palette.foreground);
        int reserved = UiStyle.dp(ctx, actionLabel != null ? 140 : 68);
        int available = Math.max(UiStyle.dp(ctx, 160), maxWidth - reserved);
        if (wrap) {
            text.setMaxWidth(available);
        } else {
            text.setSingleLine(true);
            text.setEllipsize(TextUtils.TruncateAt.END);
            text.setMaxWidth(available);
        }
        box.addView(text, new LinearLayout.LayoutParams(wrap ? 0 : ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT, wrap ? 1f : 0f));

        if (actionLabel != null) {
            TextView action = new TextView(ctx);
            action.setText(actionLabel);
            action.setTypeface(fonts.semiBold);
            action.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            action.setTextColor(palette.accentText);
            action.setGravity(Gravity.CENTER);
            action.setSingleLine(true);
            action.setPadding(UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 4));
            int fill = ColorUtils.setAlphaComponent(palette.accentText, Math.round(255 * .08f));
            int pressed = ColorUtils.setAlphaComponent(palette.accentText, Math.round(255 * .24f));
            int line = ColorUtils.setAlphaComponent(palette.accentText, Math.round(255 * .55f));
            android.graphics.drawable.StateListDrawable bg = new android.graphics.drawable.StateListDrawable();
            bg.addState(new int[]{android.R.attr.state_pressed}, UiStyle.sharpBox(pressed, line, UiStyle.dp(ctx, 1)));
            bg.addState(new int[]{}, UiStyle.sharpBox(fill, line, UiStyle.dp(ctx, 1)));
            action.setBackground(bg);
            action.setMinHeight(UiStyle.dp(ctx, 40));
            action.setOnClickListener(v -> {
                remove(entry, true);
                if (onAction != null) onAction.run();
            });
            LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 40));
            alp.leftMargin = UiStyle.dp(ctx, 8);
            box.addView(action, alp);
        }

        NoticasIcons.IconView close = new NoticasIcons.IconView(ctx, "close", 16f, palette.muted);
        close.setContentDescription("Dismiss notification");
        close.setOnClickListener(v -> remove(entry, true));
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 36), UiStyle.dp(ctx, 40));
        clp.leftMargin = UiStyle.dp(ctx, 8);
        box.addView(close, clp);

        entry.view = box;
        // Undo toasts go on top, newest first; a confirmation takes the place of the one before it.
        if (!undo) {
            for (Entry e : new ArrayList<>(entries)) if (!e.undo) remove(e, true);
        }
        entries.add(0, entry);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                wrap ? maxWidth : ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = UiStyle.dp(ctx, 8);
        lp.gravity = Gravity.CENTER_HORIZONTAL;
        stack.addView(box, 0, lp);
        while (entries.size() > LIMIT) remove(entries.get(entries.size() - 1), true);

        box.setAlpha(0f);
        box.setTranslationY(UiStyle.dp(ctx, 6));
        box.animate().alpha(1f).translationY(0f).setDuration(260).setInterpolator(EASE).start();
        entry.expire = () -> remove(entry, true);
        entry.timed = !stays;
        entry.remaining = undo ? UNDO_MS : TIMED_MS;
        startTimer(entry);
    }

    private void remove(Entry entry, boolean animate) {
        if (!entries.remove(entry)) return;
        handler.removeCallbacks(entry.expire);
        View v = entry.view;
        v.animate().cancel();
        if (!animate) {
            stack.removeView(v);
            return;
        }
        v.setEnabled(false);
        v.animate().alpha(0f).setDuration(160).setInterpolator(new PathInterpolator(0f, 0f, .58f, 1f))
                .withEndAction(() -> stack.removeView(v)).start();
    }
}
