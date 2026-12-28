package com.grupico.noticas;

import android.app.AlertDialog;
import android.app.Dialog;
import android.content.Context;
import android.content.DialogInterface;
import android.content.res.Resources;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.graphics.fonts.Font;
import android.graphics.fonts.FontFamily;
import android.graphics.fonts.FontStyle;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.LayerDrawable;
import android.graphics.drawable.StateListDrawable;
import android.os.Build;
import android.text.InputFilter;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.view.animation.Interpolator;
import android.view.animation.PathInterpolator;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.core.content.res.ResourcesCompat;
import androidx.core.view.ViewCompat;

import java.util.function.Consumer;

/**
 * Shared Omarchy styling primitives: cached JetBrains Mono variable weights (400/500/600/700),
 * sharp 0dp bordered surfaces, Omarchy button variants, 52x30dp square toggle switch, 6x6dp right chevron,
 * and 2dp accent-framed modal dialogs.
 */
final class UiStyle {
    // Whether taps answer with haptics, kept in step with the board setting by MainActivity.
    static volatile boolean hapticsOn = true;
    // Whether Plus Jakarta Sans is active; its large winAscent/bbox headroom shifts text down under Android's
    // default includeFontPadding, so applyExactText disables font padding while Sans is active.
    static volatile boolean sansFontActive = false;
    private static final java.util.WeakHashMap<TextView, Boolean> fontPaddingOverridden =
            new java.util.WeakHashMap<>();

    // Shared motion curves matching packages/board/src/motion.js and tokens-themes.css.
    static final Interpolator EASE = new PathInterpolator(.2f, .8f, .2f, 1f);
    static final Interpolator SHEET_EXIT = new PathInterpolator(.4f, 0f, 1f, 1f);
    static final Interpolator EASE_EXIT = SHEET_EXIT;
    static final Interpolator EASE_MOVE = new PathInterpolator(.4f, 0f, .2f, 1f);
    static final Interpolator PULSE_OUT = new PathInterpolator(.2f, .7f, .3f, 1f);

    /** Matches web pulseElement (motion.js): quick swell to 1.16x in 90ms, then 250ms settle back to rest. */
    static void pulseIcon(View icon) {
        if (icon == null || !android.animation.ValueAnimator.areAnimatorsEnabled()) return;
        icon.animate().cancel();
        icon.setScaleX(1f);
        icon.setScaleY(1f);
        icon.animate().scaleX(1.16f).scaleY(1.16f).setDuration(90)
                .setInterpolator(PULSE_OUT)
                .withEndAction(() -> icon.animate().scaleX(1f).scaleY(1f).setDuration(250)
                        .setInterpolator(EASE_MOVE).start())
                .start();
    }

    static final class Fonts {
        final Typeface regular;
        final Typeface medium;
        final Typeface semiBold;
        final Typeface bold;

        Fonts(Typeface base) {
            Typeface b = base != null ? base : Typeface.MONOSPACE;
            this.regular = Typeface.create(b, 400, false);
            this.medium = Typeface.create(b, 500, false);
            this.semiBold = Typeface.create(b, 600, false);
            this.bold = Typeface.create(b, 700, false);
        }
    }

    /**
     * Loads a bundled variable font with explicit 400/500/600/700 weight instances so
     * {@link Typeface#create(Typeface, int, boolean)} resolves true variable weights instead of synthetic faux-bold.
     */
    private static Typeface loadVariableFont(
            Context ctx, int fontResId, String systemFallback, Typeface defaultFallback) {
        try {
            Resources res = ctx.getResources();
            FontFamily.Builder family = null;
            for (int weight : new int[]{400, 500, 600, 700}) {
                Font font = new Font.Builder(res, fontResId)
                        .setWeight(weight)
                        .setSlant(FontStyle.FONT_SLANT_UPRIGHT)
                        .setFontVariationSettings("'wght' " + weight)
                        .build();
                if (family == null) family = new FontFamily.Builder(font);
                else family.addFont(font);
            }
            return new Typeface.CustomFallbackBuilder(family.build())
                    .setSystemFallback(systemFallback)
                    .build();
        } catch (Throwable ignored) {
            Typeface fallback = ResourcesCompat.getFont(ctx, fontResId);
            return fallback != null ? fallback : defaultFallback;
        }
    }

    static Typeface loadMonoFont(Context ctx) {
        return loadVariableFont(ctx, R.font.jetbrains_mono, "monospace", Typeface.MONOSPACE);
    }

    static Typeface loadSansFont(Context ctx) {
        return loadVariableFont(ctx, R.font.plus_jakarta_sans, "sans-serif", Typeface.SANS_SERIF);
    }

    private UiStyle() {}

    private static final java.util.WeakHashMap<View, int[]> reorderA11yActions = new java.util.WeakHashMap<>();

    /**
     * Replaces any TalkBack reorder actions on {@code view} with "Move up" / "Move down" for the moves that are
     * currently possible, announcing the result after each move.
     */
    static void setReorderAccessibilityActions(
            View view, String itemName, Runnable moveUp, Runnable moveDown) {
        int[] prev = reorderA11yActions.remove(view);
        if (prev != null) {
            for (int id : prev) ViewCompat.removeAccessibilityAction(view, id);
        }
        String label = itemName != null && !itemName.trim().isEmpty() ? itemName.trim() : "Item";
        int upId = -1;
        int downId = -1;
        if (moveUp != null) {
            upId = ViewCompat.addAccessibilityAction(view, "Move up", (v, args) -> {
                moveUp.run();
                v.announceForAccessibility("Moved " + label + " up");
                return true;
            });
        }
        if (moveDown != null) {
            downId = ViewCompat.addAccessibilityAction(view, "Move down", (v, args) -> {
                moveDown.run();
                v.announceForAccessibility("Moved " + label + " down");
                return true;
            });
        }
        int count = (upId != -1 ? 1 : 0) + (downId != -1 ? 1 : 0);
        if (count > 0) {
            int[] ids = new int[count];
            int idx = 0;
            if (upId != -1) ids[idx++] = upId;
            if (downId != -1) ids[idx] = downId;
            reorderA11yActions.put(view, ids);
        }
    }

    static int dp(Context ctx, float value) {
        return Math.round(value * ctx.getResources().getDisplayMetrics().density);
    }

    static int sp(Context ctx, float value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_SP, value, ctx.getResources().getDisplayMetrics()));
    }

    /** Sharp 0dp rectangle with solid fill and optional border. */
    static GradientDrawable sharpBox(int fillColor, int strokeColor, int strokePx) {
        return surfaceBox(fillColor, 0, strokeColor, strokePx, 0f);
    }

    /**
     * Theme-aware surface drawable supporting optional rounded corners and optional vertical gradient fills
     * (`gradientEndColor != 0`). Zero extra allocations beyond Android's native {@link GradientDrawable}.
     */
    static GradientDrawable surfaceBox(
            int fillColor, int gradientEndColor, int strokeColor, int strokePx, float radiusPx) {
        GradientDrawable d = new GradientDrawable();
        d.setShape(GradientDrawable.RECTANGLE);
        d.setCornerRadius(radiusPx);
        if (gradientEndColor != 0) {
            d.setOrientation(GradientDrawable.Orientation.TOP_BOTTOM);
            d.setColors(new int[]{fillColor, gradientEndColor});
        } else {
            d.setColor(fillColor);
        }
        if (strokePx > 0) {
            d.setStroke(strokePx, strokeColor);
        }
        return d;
    }

    /** A panel's frame alone, as its foreground, so lines and scrollbars that reach its sides pass under the frame. */
    static GradientDrawable panelFrame(Context ctx, ThemePalette p) {
        ThemePalette.Surface s = p.surfaceStyle;
        return surfaceBox(0, 0, p.panelBorder,
                s.panelBorderDp > 0f ? dp(ctx, s.panelBorderDp) : 0, dp(ctx, s.radiusPanelDp));
    }

    /**
     * Styles a floating or modal panel with a stroke-free opaque fill background (for ViewOutlineProvider clipping
     * and shadows, without double-stroking corners) and {@link #panelFrame} in the foreground over its children.
     * Pass {@code castShadow = false} when the panel fills a tightly sized Dialog window with no outer shadow margin.
     */
    static void stylePanel(Context ctx, View v, ThemePalette p, boolean castShadow) {
        stylePanel(ctx, v, p, p.background, p.surfaceStyle.paperGradientEnd, castShadow);
    }

    static void stylePanel(
            Context ctx, View v, ThemePalette p, int fillColor, int gradientEndColor, boolean castShadow) {
        ThemePalette.Surface s = p.surfaceStyle;
        float r = dp(ctx, s.radiusPanelDp);
        v.setBackground(surfaceBox(fillColor, gradientEndColor, 0, 0, r));
        v.setForeground(panelFrame(ctx, p));
        v.setElevation(castShadow ? dp(ctx, s.panelElevationDp) : 0f);
        v.setClipToOutline(r > 0f);
    }

    static GradientDrawable panelBox(Context ctx, ThemePalette p) {
        ThemePalette.Surface s = p.surfaceStyle;
        return surfaceBox(p.background, s.paperGradientEnd, p.panelBorder,
                s.panelBorderDp > 0f ? dp(ctx, s.panelBorderDp) : 0, dp(ctx, s.radiusPanelDp));
    }

    /** Bottom sheet surface: rounded top corners matching {@code --radius-panel}, flat bottom edge. */
    static void applyTopSheetBackground(Context ctx, View v, ThemePalette p) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(p.background);
        float r = dp(ctx, p.surfaceStyle.radiusPanelDp);
        if (r > 0f) d.setCornerRadii(new float[]{r, r, r, r, 0f, 0f, 0f, 0f});
        v.setBackground(d);
        v.setClipToOutline(r > 0f);
    }

    static GradientDrawable cardBox(Context ctx, ThemePalette p) {
        ThemePalette.Surface s = p.surfaceStyle;
        return surfaceBox(p.surface, s.surfaceGradientEnd, 0, 0, dp(ctx, s.radiusCardDp));
    }

    /** Grouped task card slice: rounds only the outer top/bottom edges of a contiguous task group. */
    static GradientDrawable cardSliceBox(Context ctx, ThemePalette p, int fillColor, boolean roundTop, boolean roundBottom) {
        float r = dp(ctx, p.surfaceStyle.radiusCardDp);
        GradientDrawable d = new GradientDrawable();
        d.setShape(GradientDrawable.RECTANGLE);
        d.setColor(fillColor);
        float top = roundTop ? r : 0f;
        float bot = roundBottom ? r : 0f;
        d.setCornerRadii(new float[]{top, top, top, top, bot, bot, bot, bot});
        return d;
    }

    static GradientDrawable controlBox(Context ctx, ThemePalette p, int fillColor, int strokeColor, float strokeDp) {
        return surfaceBox(fillColor, 0, strokeColor,
                (strokeColor != 0 && strokeDp > 0f) ? dp(ctx, strokeDp) : 0, dp(ctx, p.surfaceStyle.radiusControlDp));
    }

    /** Overdue reminder dot: sharp square when corners are sharp, rounded when corners are rounded. */
    static GradientDrawable overdueDot(Context ctx, ThemePalette p) {
        return surfaceBox(p.danger, 0, 0, 0, dp(ctx, p.surfaceStyle.radiusCheckDp));
    }

    /** Progressive window blur for floating panels/dialogs on API 31+; silent no-op on Omarchy themes and API < 31. */
    static void applyWindowBlur(Window w, Context ctx, ThemePalette p) {
        if (w == null || p.surfaceStyle.blurRadiusDp <= 0f || Build.VERSION.SDK_INT < 31) return;
        w.addFlags(WindowManager.LayoutParams.FLAG_BLUR_BEHIND);
        w.setBackgroundBlurRadius(dp(ctx, p.surfaceStyle.blurRadiusDp));
    }

    /** `.primary-button`: 1dp solid --accent, --accent-tint fill, --ink 13sp bold, 0dp corners. */
    /**
     * Text as the WebView drew it: glyph advances unrounded (JetBrains Mono's 0.6em), so lines hold what the old app's
     * did and wrap in the same places. Android otherwise rounds each advance to a whole pixel, 23px for 23.4px at 13px
     * on a 3x screen, and fits about one more character in every 50. Applied before a frame is drawn (cancelling the
     * draw if any view still needed it so it re-measures first), and eagerly when list rows are bound.
     */
    static final int EXACT_TEXT = Paint.LINEAR_TEXT_FLAG | Paint.SUBPIXEL_TEXT_FLAG;

    static void exactText(View root) {
        applyExactText(root);
        // Apply on layout changes (when new views/dialogs attach) rather than on every frame via OnPreDrawListener.
        root.getViewTreeObserver().addOnGlobalLayoutListener(() -> applyExactText(root));
    }

    static void exactPaint(Paint paint) {
        paint.setHinting(Paint.HINTING_OFF);
        paint.setFlags(paint.getFlags() | EXACT_TEXT);
    }

    /** Distance from a single line's top (-fm.ascent) to the vertical center of its capitals. */
    static float capCenterFromTop(Paint paint) {
        Paint.FontMetrics fm = paint.getFontMetrics();
        android.graphics.Rect bounds = new android.graphics.Rect();
        paint.getTextBounds("H", 0, 1, bounds);
        float capHeight = bounds.height() > 0 ? bounds.height() : -fm.ascent * 0.72f;
        return -fm.ascent - capHeight / 2f;
    }

    static boolean applyExactText(View v) {
        if (v instanceof android.widget.TextView) {
            android.widget.TextView t = (android.widget.TextView) v;
            boolean changed = false;
            int flags = t.getPaintFlags();
            if ((flags & EXACT_TEXT) != EXACT_TEXT) {
                t.getPaint().setHinting(Paint.HINTING_OFF);
                t.setPaintFlags(flags | EXACT_TEXT);
                changed = true;
            }
            if (sansFontActive) {
                if (t.getIncludeFontPadding()) {
                    fontPaddingOverridden.put(t, Boolean.TRUE);
                    t.setIncludeFontPadding(false);
                    changed = true;
                }
            } else if (fontPaddingOverridden.remove(t) != null && !t.getIncludeFontPadding()) {
                t.setIncludeFontPadding(true);
                changed = true;
            }
            return changed;
        } else if (v instanceof ViewGroup) {
            ViewGroup g = (ViewGroup) v;
            boolean changed = false;
            for (int i = 0, n = g.getChildCount(); i < n; i++) {
                if (applyExactText(g.getChildAt(i))) changed = true;
            }
            return changed;
        }
        return false;
    }

    /**
     * CSS line boxes: every line, the first and last too, takes the line height (scaled with sp), its text in the
     * middle. Call after {@link TextView#setTypeface} and {@link TextView#setTextSize} so Android computes the line
     * spacing against the final font's metrics rather than default Roboto.
     */
    static void cssLines(android.widget.TextView t, float lineHeightSp) {
        applyExactText(t);
        float px = TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_SP, lineHeightSp, t.getResources().getDisplayMetrics());
        t.setIncludeFontPadding(false);
        Paint.FontMetrics fm = t.getPaint().getFontMetrics();
        float half = (px - (fm.descent - fm.ascent)) / 2f;
        t.setLineHeight(Math.round(px));
        t.setFirstBaselineToTopHeight(Math.max(0, Math.round(half - fm.ascent)));
        t.setLastBaselineToBottomHeight(Math.max(0, Math.round(half + fm.descent)));
    }

    /** Shows a dialog with its text drawn as the web's (exactText). */
    static void show(Dialog d) {
        d.show();
        Window w = d.getWindow();
        if (w != null) exactText(w.getDecorView());
        if (pendingSwapOut != null && pendingSwapOut != d) {
            Dialog outgoing = pendingSwapOut;
            pendingSwapOut = null;
            dismissAfterFirstFrame(d, outgoing);
        }
    }

    /** Thin bordered modal dialog shell (2dp accent frame, 0.44f dim, width clamp, dialogIn). */
    static final class CompactDialog {
        final Dialog dialog;
        final LinearLayout root;
        private final Context ctx;
        private final ThemePalette palette;

        CompactDialog(Context ctx, ThemePalette p) {
            this.ctx = ctx;
            this.palette = p;
            this.dialog = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar);
            this.root = new LinearLayout(ctx);
            root.setOrientation(LinearLayout.VERTICAL);
            stylePanel(ctx, root, p, false);
        }

        void prepare(int maxWidthDp, int marginDp) {
            prepare(root, maxWidthDp, marginDp, 0);
        }

        void prepare(View contentView, int maxWidthDp, int marginDp, int softInputMode) {
            dialog.setContentView(contentView);
            Window w = dialog.getWindow();
            if (w != null) {
                int avail = ctx.getResources().getDisplayMetrics().widthPixels - dp(ctx, marginDp);
                int width = maxWidthDp > 0 ? Math.min(avail, dp(ctx, maxWidthDp)) : avail;
                w.setLayout(width, ViewGroup.LayoutParams.WRAP_CONTENT);
                w.setBackgroundDrawable(new ColorDrawable(0x00000000));
                w.setDimAmount(0.44f);
                applyWindowBlur(w, ctx, palette);
                if (softInputMode != 0) w.setSoftInputMode(softInputMode);
            }
            dialogIn(dialog, root);
        }

        void show(int maxWidthDp, int marginDp) {
            show(maxWidthDp, marginDp, 0);
        }

        void show(int maxWidthDp, int marginDp, int softInputMode) {
            prepare(root, maxWidthDp, marginDp, softInputMode);
            UiStyle.show(dialog);
        }
    }

    static void stylePrimaryButton(Button btn, Context ctx, ThemePalette p, Fonts fonts) {
        btn.setAllCaps(false);
        btn.setTypeface(fonts.bold);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        btn.setTextColor(p.buttonInk);
        btn.setBackground(pressedBox(ctx, p, p.buttonFill, p.buttonLine, 1f, p.buttonFillPressed, p.surfaceStyle.radiusControlDp));
        btn.setPadding(dp(ctx, 20), dp(ctx, 10), dp(ctx, 20), dp(ctx, 10));
        btn.setMinimumHeight(dp(ctx, 40));
        btn.setStateListAnimator(null);
        btn.setElevation(0f);
    }

    /** Text-only accent action for bottom-sheet footers (`.fullscreen-primary-action`), with a 44dp tap target. */
    static Button addSheetPrimaryButton(LinearLayout footer, String label, ThemePalette p, Fonts fonts) {
        Context ctx = footer.getContext();
        Button btn = new Button(ctx);
        btn.setText(label);
        styleTextButton(btn, ctx, p, p.accentText, fonts);
        btn.setTypeface(fonts.bold);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        btn.setMinHeight(dp(ctx, 44));
        btn.setMinimumHeight(dp(ctx, 44));
        btn.setPadding(dp(ctx, 12), 0, dp(ctx, 12), 0);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, dp(ctx, 44));
        lp.rightMargin = -dp(ctx, 12);
        footer.addView(btn, lp);
        return btn;
    }

    /** Solid filled primary CTA (`--primary-bg` / `--primary-ink`). */
    static void styleFilledCtaButton(Button btn, Context ctx, ThemePalette p, Fonts fonts) {
        btn.setAllCaps(false);
        btn.setTypeface(fonts.bold);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        btn.setTextColor(p.primaryInk);
        btn.setBackground(pressedBox(ctx, p, p.primaryFill, p.primaryFill, 1f, p.primaryFillPressed, p.surfaceStyle.radiusControlDp));
        btn.setPadding(dp(ctx, 20), dp(ctx, 10), dp(ctx, 20), dp(ctx, 10));
        btn.setMinimumHeight(dp(ctx, 44));
        btn.setStateListAnimator(null);
        btn.setElevation(0f);
    }

    /** `.secondary-button`: 1dp solid --line, transparent fill, --muted text. */
    static void styleSecondaryButton(Button btn, Context ctx, ThemePalette p, Fonts fonts) {
        btn.setAllCaps(false);
        btn.setTypeface(fonts.regular);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        btn.setTextColor(p.muted);
        btn.setBackground(pressedBox(ctx, p, 0x00000000, p.line, 1f, p.hoverHighlight, p.surfaceStyle.radiusControlDp));
        btn.setPadding(dp(ctx, 20), dp(ctx, 8), dp(ctx, 20), dp(ctx, 8));
        btn.setMinimumHeight(dp(ctx, 40));
        btn.setStateListAnimator(null);
        btn.setElevation(0f);
    }

    /** `.danger-button`: solid --danger fill, --danger-ink text. */
    static void styleDangerButton(Button btn, Context ctx, ThemePalette p, Fonts fonts) {
        btn.setAllCaps(false);
        btn.setTypeface(fonts.regular);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        btn.setTextColor(p.background);
        int dangerPressed = ThemePalette.mix(p.danger, p.foreground, 86);
        btn.setBackground(pressedBox(ctx, p, p.danger, p.danger, 0f, dangerPressed, p.surfaceStyle.radiusControlDp));
        btn.setPadding(dp(ctx, 20), dp(ctx, 10), dp(ctx, 20), dp(ctx, 10));
        btn.setMinimumHeight(dp(ctx, 40));
        btn.setStateListAnimator(null);
        btn.setElevation(0f);
    }

    /** Borderless dialog text action button. */
    static void styleTextButton(Button btn, Context ctx, ThemePalette p, int color, Fonts fonts) {
        btn.setAllCaps(false);
        btn.setTypeface(fonts.regular);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        btn.setTextColor(color);
        btn.setBackground(pressedBox(ctx, p, 0x00000000, 0, 0f, (color & 0x00FFFFFF) | 0x1A000000, p.surfaceStyle.radiusControlDp));
        btn.setPadding(dp(ctx, 14), dp(ctx, 8), dp(ctx, 14), dp(ctx, 8));
        btn.setMinimumHeight(dp(ctx, 40));
        btn.setMinimumWidth(0);
        btn.setMinWidth(0);
        btn.setStateListAnimator(null);
        btn.setElevation(0f);
    }

    /** Full-screen edge-to-edge Dialog (100% x 100%, no title bar, 0 elevation). */
    /** A full-screen page whose Back can be given to the page (onBack), so it can close with its own motion. */
    static final class PageDialog extends Dialog {
        Runnable onBack;

        PageDialog(Context ctx) { super(ctx, android.R.style.Theme_NoTitleBar); }

        PageDialog(Context ctx, int themeResId) { super(ctx, themeResId); }

        @Override
        public void onBackPressed() {
            if (onBack != null) onBack.run();
            else super.onBackPressed();
        }
    }

    // ---- card-page-motion.js, simplified: a saved task's or note's page grows out of the card tapped on the board
    // and shrinks back into it, 340ms cubic(.3,0,.1,1), its face fading in over the card as it grows. ----

    /** The screen rectangle of the card just tapped, taken by the page that opens next. */
    static android.graphics.Rect pendingCard;
    private static String pendingTaskId;
    private static java.lang.ref.WeakReference<View> pendingCardView;
    private static final java.util.WeakHashMap<Dialog, android.graphics.Rect> pageCards = new java.util.WeakHashMap<>();
    private static final java.util.WeakHashMap<Dialog, String> pageTaskIds = new java.util.WeakHashMap<>();
    private static final java.util.WeakHashMap<Dialog, java.lang.ref.WeakReference<View>> pageCardViews = new java.util.WeakHashMap<>();
    private static final java.util.WeakHashMap<Dialog, Boolean> closingDialogs = new java.util.WeakHashMap<>();
    private static String hiddenCardTaskId;
    private static java.lang.ref.WeakReference<View> hiddenCardView;

    // The parts that travel on their own from the card to the page: checkbox, title and text (card-page-motion.js
    // PARTS). Each is kept as left, top, width, height, padding left, padding top and text size on the screen.
    static final String PART_CHECK = "card-page-check", PART_TITLE = "card-page-title", PART_TEXT = "card-page-text";
    private static java.util.Map<String, float[]> pendingParts = new java.util.HashMap<>();
    private static final java.util.WeakHashMap<Dialog, java.util.Map<String, float[]>> cardParts = new java.util.WeakHashMap<>();
    private static final java.util.WeakHashMap<Dialog, View[]> pageParts = new java.util.WeakHashMap<>();

    private static float[] box(View v) {
        int[] loc = new int[2];
        v.getLocationOnScreen(loc);
        float size = v instanceof android.widget.TextView ? ((android.widget.TextView) v).getTextSize() : 0f;
        return new float[]{loc[0], loc[1], v.getWidth(), v.getHeight(), v.getPaddingLeft(), v.getPaddingTop(), size};
    }

    private static void collectParts(View v, java.util.Map<String, float[]> into) {
        Object tag = v.getTag();
        if ((PART_CHECK.equals(tag) || PART_TITLE.equals(tag) || PART_TEXT.equals(tag)) && v.getWidth() > 0) {
            into.put((String) tag, box(v));
        }
        if (v instanceof ViewGroup) {
            ViewGroup g = (ViewGroup) v;
            for (int i = 0; i < g.getChildCount(); i++) collectParts(g.getChildAt(i), into);
        }
    }

    /** Names the page's own checkbox, title and text, so each travels from its place on the card. Before show(). */
    static void cardPageParts(Dialog d, View check, View title, View text) {
        pageParts.put(d, new View[]{check, title, text});
    }
    private static final android.view.animation.Interpolator CARD_PAGE_EASE =
            new android.view.animation.PathInterpolator(.3f, 0f, .1f, 1f);

    static void noteCard(View card) {
        noteCard(card, null);
    }

    static void noteCard(View card, String taskId) {
        int[] loc = new int[2];
        card.getLocationOnScreen(loc);
        pendingCard = new android.graphics.Rect(loc[0], loc[1], loc[0] + card.getWidth(), loc[1] + card.getHeight());
        pendingTaskId = taskId;
        pendingCardView = new java.lang.ref.WeakReference<>(card);
        pendingParts = new java.util.HashMap<>();
        collectParts(card, pendingParts);
    }

    // Parts the card doesn't use are GONE and stay so: shown, a note's empty title would take up space, and show the
    // text of the note the recycled card drew before.
    private static void setCardContentHidden(View card, boolean hidden) {
        if (!(card instanceof ViewGroup)) return;
        ViewGroup g = (ViewGroup) card;
        int from = hidden ? View.VISIBLE : View.INVISIBLE, to = hidden ? View.INVISIBLE : View.VISIBLE;
        for (int i = 0; i < g.getChildCount(); i++) {
            View part = g.getChildAt(i);
            if (part.getVisibility() == from) part.setVisibility(to);
        }
    }

    /** Hides a newly bound card's contents while its full-screen page is open or closing back into it. */
    static void applyCardHiddenState(String taskId, View card) {
        if (taskId != null && taskId.equals(hiddenCardTaskId)) {
            hiddenCardView = new java.lang.ref.WeakReference<>(card);
            setCardContentHidden(card, true);
        } else {
            // A card hidden for one item may be recycled to draw another.
            setCardContentHidden(card, false);
        }
    }

    private static void hideCard(String taskId, View card) {
        if (hiddenCardTaskId != null && !hiddenCardTaskId.equals(taskId)) revealHiddenCard();
        hiddenCardTaskId = taskId;
        if (card != null) {
            hiddenCardView = new java.lang.ref.WeakReference<>(card);
            setCardContentHidden(card, true);
        }
    }

    static void revealHiddenCard() {
        // A page that took the place of the item's other page keeps its card hidden as that one goes.
        for (java.util.Map.Entry<Dialog, String> page : pageTaskIds.entrySet()) {
            if (page.getValue().equals(hiddenCardTaskId) && page.getKey().isShowing()
                    && !Boolean.TRUE.equals(closingDialogs.get(page.getKey()))) return;
        }
        hiddenCardTaskId = null;
        if (hiddenCardView != null) {
            View v = hiddenCardView.get();
            hiddenCardView = null;
            if (v != null) setCardContentHidden(v, false);
        }
    }

    // Where the title and text of a page giving way to the other kind's page were on screen, or null if none is.
    private static float[][] pendingSwapFrom;
    // The page giving way to the other kind's page, kept on screen until the replacement has committed its first frame.
    private static Dialog pendingSwapOut;

    /**
     * Readies the item's page that is about to give way to the other kind's page: that one, shown next, takes over its
     * card, appears at once, and slides its title and text over from where these were.
     */
    static void passPageOn(Dialog from) {
        pendingSwapOut = from;
        pendingCard = pageCards.remove(from);
        pendingTaskId = pageTaskIds.remove(from);
        pendingCardView = pageCardViews.remove(from);
        java.util.Map<String, float[]> onCard = cardParts.remove(from);
        pendingParts = onCard != null ? onCard : new java.util.HashMap<>();
        View[] parts = pageParts.get(from);
        pendingSwapFrom = new float[][]{screenAt(parts != null ? parts[1] : null), screenAt(parts != null ? parts[2] : null)};
    }

    /** Dismisses the outgoing page immediately if no replacement page was shown after {@link #passPageOn(Dialog)}. */
    static void finishSwap(Dialog page) {
        if (pendingSwapOut == page) {
            pendingSwapOut = null;
            dismissAtOnce(page);
        }
    }

    /** Whether {@code d} is already on its way out. */
    static boolean isClosing(Dialog d) {
        return Boolean.TRUE.equals(closingDialogs.get(d));
    }

    /**
     * Dismisses {@code outgoing} once {@code incoming} has drawn and committed its first frame to the compositor, so
     * swapping between a task's and a note's full-screen pages never drops the content for a few frames.
     */
    private static void dismissAfterFirstFrame(Dialog incoming, Dialog outgoing) {
        closingDialogs.put(outgoing, Boolean.TRUE);
        Runnable dismiss = new Runnable() {
            private boolean done;
            @Override
            public void run() {
                if (done) return;
                done = true;
                if (outgoing.isShowing()) dismissAtOnce(outgoing);
            }
        };
        Window w = incoming.getWindow();
        if (w == null) {
            dismiss.run();
            return;
        }
        View decor = w.getDecorView();
        // Safety net if the incoming dialog is dismissed or detached before a frame commits.
        decor.postDelayed(dismiss, 150);
        decor.getViewTreeObserver().addOnPreDrawListener(new android.view.ViewTreeObserver.OnPreDrawListener() {
            @Override
            public boolean onPreDraw() {
                decor.getViewTreeObserver().removeOnPreDrawListener(this);
                decor.getViewTreeObserver().registerFrameCommitCallback(() -> {
                    decor.removeCallbacks(dismiss);
                    dismiss.run();
                });
                return true;
            }
        });
    }

    /** Drops the card a page was to grow out of, for a page that shows without one. */
    static void forgetPendingCard() {
        pendingCard = null;
        pendingTaskId = null;
        pendingCardView = null;
        pendingSwapFrom = null;
    }

    /** Takes a page off the screen at once, without its closing motion. */
    static void dismissAtOnce(Dialog d) {
        closingDialogs.put(d, Boolean.TRUE);
        Window w = d.getWindow();
        if (w != null) w.setWindowAnimations(0);
        d.dismiss();
    }

    /** The showing item's page that a card's item is open on, or null. */
    static Dialog openPageOf(String taskId) {
        for (java.util.Map.Entry<Dialog, String> page : pageTaskIds.entrySet()) {
            if (page.getValue().equals(taskId) && page.getKey().isShowing()
                    && !Boolean.TRUE.equals(closingDialogs.get(page.getKey()))) return page.getKey();
        }
        return null;
    }

    private static float[] screenAt(View v) {
        if (v == null || !v.isShown()) return null;
        int[] loc = new int[2];
        v.getLocationOnScreen(loc);
        return new float[]{loc[0], loc[1]};
    }

    /** Call before show(): the page grows out of the card noted last, or rises into place if none was. */
    static void growFromCard(Dialog d) {
        android.graphics.Rect card = pendingCard;
        String taskId = pendingTaskId;
        java.lang.ref.WeakReference<View> cardViewRef = pendingCardView;
        java.util.Map<String, float[]> parts = pendingParts;
        float[][] swapFrom = pendingSwapFrom;
        pendingCard = null;
        pendingTaskId = null;
        pendingCardView = null;
        pendingParts = new java.util.HashMap<>();
        pendingSwapFrom = null;
        Window w = d.getWindow();
        if (w == null) return;
        // Disable default dialog window animations and use a translucent surface before show() even when opening
        // without a card (e.g. from search results), so rise-in and sink-away composite cleanly over the board.
        w.setWindowAnimations(0);
        w.setFormat(android.graphics.PixelFormat.TRANSLUCENT);
        View decor = w.getDecorView();
        if (card == null) {
            if (taskId != null) pageTaskIds.put(d, taskId);
            if (swapFrom != null) {
                slideInPlace(d, decor, swapFrom);
                return;
            }
            if (android.animation.ValueAnimator.areAnimatorsEnabled()) {
                decor.setAlpha(0f);
                decor.setTranslationY(dp(d.getContext(), 32));
                decor.getViewTreeObserver().addOnPreDrawListener(new android.view.ViewTreeObserver.OnPreDrawListener() {
                    @Override
                    public boolean onPreDraw() {
                        decor.getViewTreeObserver().removeOnPreDrawListener(this);
                        if (Boolean.TRUE.equals(closingDialogs.get(d))) return true;
                        decor.animate()
                                .alpha(1f)
                                .translationY(0f)
                                .setDuration(340)
                                .setInterpolator(CARD_PAGE_EASE)
                                .start();
                        return true;
                    }
                });
            }
            return;
        }
        pageCards.put(d, card);
        if (taskId != null) pageTaskIds.put(d, taskId);
        if (cardViewRef != null) pageCardViews.put(d, cardViewRef);
        cardParts.put(d, parts);
        if (swapFrom != null) {
            hideCard(taskId, cardViewRef != null ? cardViewRef.get() : null);
            slideInPlace(d, decor, swapFrom);
            return;
        }
        decor.setAlpha(0f);
        hideCard(taskId, cardViewRef != null ? cardViewRef.get() : null);
        decor.getViewTreeObserver().addOnPreDrawListener(new android.view.ViewTreeObserver.OnPreDrawListener() {
            @Override
            public boolean onPreDraw() {
                decor.getViewTreeObserver().removeOnPreDrawListener(this);
                cardPageMotion(d, decor, card, true, null);
                return true;
            }
        });
    }

    // The title and text of a page that took the other kind's place slide over from where they were there, and its
    // checkbox fades in (app.js openTurnedPage).
    private static void slideInPlace(Dialog d, View decor, float[][] from) {
        decor.getViewTreeObserver().addOnPreDrawListener(new android.view.ViewTreeObserver.OnPreDrawListener() {
            @Override
            public boolean onPreDraw() {
                decor.getViewTreeObserver().removeOnPreDrawListener(this);
                View[] parts = pageParts.get(d);
                if (parts == null || !android.animation.ValueAnimator.areAnimatorsEnabled()) return true;
                for (int i = 0; i < 2; i++) {
                    View part = parts[i + 1];
                    float[] at = screenAt(part);
                    if (at == null || from[i] == null) continue;
                    part.setTranslationX(from[i][0] - at[0]);
                    part.setTranslationY(from[i][1] - at[1]);
                    part.animate().translationX(0).translationY(0).setDuration(200).setInterpolator(TURN_EASE).start();
                }
                if (parts[0] != null) {
                    parts[0].setAlpha(0f);
                    parts[0].setScaleX(.6f);
                    parts[0].setScaleY(.6f);
                    parts[0].animate().alpha(1f).scaleX(1f).scaleY(1f)
                            .setStartDelay(75).setDuration(160).setInterpolator(TURN_EASE).start();
                }
                return true;
            }
        });
    }
    private static final android.view.animation.Interpolator TURN_EASE =
            new android.view.animation.PathInterpolator(.2f, .8f, .2f, 1f);

    private static void prepareDialogClose(Dialog d, Window w) {
        w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);
        View focus = d.getCurrentFocus();
        if (focus != null) {
            focus.clearFocus();
            android.view.inputmethod.InputMethodManager imm = (android.view.inputmethod.InputMethodManager)
                    focus.getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.hideSoftInputFromWindow(focus.getWindowToken(), 0);
        }
    }

    /** Closes the page by sinking and fading away when its card is gone (deleted or off screen). */
    static void sinkAway(Dialog d, Runnable dismiss) {
        if (Boolean.TRUE.equals(closingDialogs.get(d))) return;
        closingDialogs.put(d, Boolean.TRUE);
        pageCards.remove(d);
        pageTaskIds.remove(d);
        pageCardViews.remove(d);
        Window w = d.getWindow();
        if (w == null || !d.isShowing()) {
            revealHiddenCard();
            dismiss.run();
            return;
        }
        w.setWindowAnimations(0);
        prepareDialogClose(d, w);
        revealHiddenCard();
        View decor = w.getDecorView();
        decor.animate().cancel();
        if (!android.animation.ValueAnimator.areAnimatorsEnabled()) {
            dismiss.run();
            return;
        }
        float shift = dp(d.getContext(), 32);
        decor.animate()
                .alpha(0f)
                .translationY(shift)
                .setDuration(340)
                .setInterpolator(CARD_PAGE_EASE)
                .withEndAction(dismiss)
                .start();
    }

    /** Closes the page into the card it came from, or sinks away if it has none on screen. */
    static void shrinkIntoCard(Dialog d, Runnable dismiss) {
        if (Boolean.TRUE.equals(closingDialogs.get(d))) return;
        android.graphics.Rect card = pageCards.remove(d);
        String taskId = pageTaskIds.remove(d);
        java.lang.ref.WeakReference<View> cardViewRef = pageCardViews.remove(d);
        Window w = d.getWindow();
        if (w == null || !d.isShowing()) {
            closingDialogs.put(d, Boolean.TRUE);
            revealHiddenCard();
            dismiss.run();
            return;
        }
        if (card == null) {
            sinkAway(d, dismiss);
            return;
        }
        View liveCard = (hiddenCardView != null && (taskId == null || taskId.equals(hiddenCardTaskId)))
                ? hiddenCardView.get() : null;
        if (liveCard == null && cardViewRef != null) liveCard = cardViewRef.get();
        if (liveCard != null && liveCard.isAttachedToWindow() && liveCard.getWidth() > 0 && liveCard.getHeight() > 0) {
            int[] loc = new int[2];
            liveCard.getLocationOnScreen(loc);
            card = new android.graphics.Rect(loc[0], loc[1], loc[0] + liveCard.getWidth(), loc[1] + liveCard.getHeight());
            java.util.Map<String, float[]> freshParts = new java.util.HashMap<>();
            collectParts(liveCard, freshParts);
            if (!freshParts.isEmpty()) cardParts.put(d, freshParts);
        }
        View decor = w.getDecorView();
        int[] decorLoc = new int[2];
        decor.getLocationOnScreen(decorLoc);
        android.graphics.Rect decorRect = new android.graphics.Rect(
                decorLoc[0], decorLoc[1], decorLoc[0] + decor.getWidth(), decorLoc[1] + decor.getHeight());
        if (!android.graphics.Rect.intersects(card, decorRect)) {
            sinkAway(d, dismiss);
            return;
        }
        closingDialogs.put(d, Boolean.TRUE);
        if (hiddenCardTaskId == null && (taskId != null || liveCard != null)) {
            hideCard(taskId, liveCard);
        }
        prepareDialogClose(d, w);
        cardPageMotion(d, decor, card, false, dismiss);
    }

    private static void collectChrome(View v, java.util.Set<View> moverAncestors, java.util.List<View> into) {
        if (v.getVisibility() != View.VISIBLE) return;
        if (!moverAncestors.contains(v)) {
            into.add(v);
            return;
        }
        if (v instanceof ViewGroup) {
            ViewGroup g = (ViewGroup) v;
            for (int i = 0; i < g.getChildCount(); i++) collectChrome(g.getChildAt(i), moverAncestors, into);
        }
    }

    private static void cardPageMotion(Dialog d, View decor, android.graphics.Rect card, boolean opening, Runnable end) {
        // Each part's start on the card, as an offset and scale from where it sits on the page.
        java.util.List<View> movers = new java.util.ArrayList<>();
        java.util.List<float[]> offsets = new java.util.ArrayList<>();
        java.util.Map<String, float[]> onCard = cardParts.get(d);
        View[] onPage = pageParts.get(d);
        String[] names = {PART_CHECK, PART_TITLE, PART_TEXT};
        if (onCard != null && onPage != null) {
            for (int i = 0; i < names.length; i++) {
                float[] from = onCard.get(names[i]);
                View to = i < onPage.length ? onPage[i] : null;
                if (from == null || to == null || to.getWidth() == 0 || !to.isShown()) continue;
                if (to instanceof android.widget.EditText && ((android.widget.EditText) to).getText().length() == 0) continue;
                to.setTranslationX(0);
                to.setTranslationY(0);
                to.setScaleX(1);
                to.setScaleY(1);
                float[] at = box(to);
                float scale = from[6] > 0 && at[6] > 0 ? from[6] / at[6] : (at[2] > 0 ? from[2] / at[2] : 1f);
                float dx = from[0] + from[4] - (at[0] + at[4] * scale);
                float dy = from[1] + from[5] - (at[1] + at[5] * scale);
                to.setPivotX(0);
                to.setPivotY(0);
                movers.add(to);
                offsets.add(new float[]{dx, dy, scale});
            }
        }
        // Relax clipping on mover ancestors so traveling parts aren't sliced by their row or ScrollView
        // while staying cleanly clipped by decor's morphing clipBounds.
        java.util.Set<View> moverAncestors = new java.util.HashSet<>(movers);
        java.util.List<ViewGroup> relaxedGroups = new java.util.ArrayList<>();
        java.util.List<boolean[]> savedClips = new java.util.ArrayList<>();
        for (View m : movers) {
            android.view.ViewParent p = m.getParent();
            while (p instanceof ViewGroup && p != decor) {
                ViewGroup g = (ViewGroup) p;
                if (moverAncestors.add(g)) {
                    relaxedGroups.add(g);
                    savedClips.add(new boolean[]{g.getClipChildren(), g.getClipToPadding()});
                    g.setClipChildren(false);
                    g.setClipToPadding(false);
                }
                p = g.getParent();
            }
        }
        java.util.List<View> chrome = new java.util.ArrayList<>();
        if (!opening) {
            View content = d.findViewById(android.R.id.content);
            if (content instanceof ViewGroup) {
                moverAncestors.add(content);
                collectChrome(content, moverAncestors, chrome);
            }
        }
        int[] loc = new int[2];
        decor.getLocationOnScreen(loc);
        android.graphics.Rect from = new android.graphics.Rect(card);
        from.offset(-loc[0], -loc[1]);
        android.graphics.Rect full = new android.graphics.Rect(0, 0, decor.getWidth(), decor.getHeight());
        android.animation.ValueAnimator va = android.animation.ValueAnimator.ofFloat(0f, 1f);
        va.setDuration(340);
        va.setInterpolator(new android.view.animation.LinearInterpolator());
        android.graphics.Rect clip = new android.graphics.Rect();
        final boolean[] revealed = {false};
        va.addUpdateListener(a -> {
            float p = (float) a.getAnimatedValue();
            float t = CARD_PAGE_EASE.getInterpolation(p);
            float f = opening ? t : 1f - t;
            clip.set(Math.round(from.left + (full.left - from.left) * f), Math.round(from.top + (full.top - from.top) * f),
                    Math.round(from.right + (full.right - from.right) * f), Math.round(from.bottom + (full.bottom - from.bottom) * f));
            decor.setClipBounds(clip);
            if (opening) {
                decor.setAlpha(Math.min(1f, f * 2.5f));
            } else {
                // Dissolve page-only chrome right away so headers and controls don't get sliced by the shrinking box.
                float cu = Math.min(1f, p / 0.25f);
                float chromeAlpha = (1f - cu) * (1f - cu);
                for (int i = 0; i < chrome.size(); i++) chrome.get(i).setAlpha(chromeAlpha);
                // Once the box has nearly reached the card, reveal the live card underneath and cross-fade decor out.
                if (p >= 0.55f) {
                    if (!revealed[0]) {
                        revealed[0] = true;
                        revealHiddenCard();
                    }
                    float du = Math.min(1f, (p - 0.55f) / 0.45f);
                    decor.setAlpha(1f - du * du * (3f - 2f * du));
                } else {
                    decor.setAlpha(1f);
                }
            }
            for (int i = 0; i < movers.size(); i++) {
                float[] o = offsets.get(i);
                View m = movers.get(i);
                m.setTranslationX(o[0] * (1f - f));
                m.setTranslationY(o[1] * (1f - f));
                float sc = o[2] + (1f - o[2]) * f;
                m.setScaleX(sc);
                m.setScaleY(sc);
            }
        });
        va.addListener(new android.animation.AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(android.animation.Animator a) {
                if (opening) {
                    decor.setClipBounds(null);
                    decor.setAlpha(1f);
                    for (View m : movers) {
                        m.setTranslationX(0);
                        m.setTranslationY(0);
                        m.setScaleX(1);
                        m.setScaleY(1);
                    }
                    for (int i = 0; i < relaxedGroups.size(); i++) {
                        relaxedGroups.get(i).setClipChildren(savedClips.get(i)[0]);
                        relaxedGroups.get(i).setClipToPadding(savedClips.get(i)[1]);
                    }
                } else {
                    decor.setAlpha(0f);
                    revealHiddenCard();
                }
                if (end != null) end.run();
            }
        });
        va.start();
    }

    /** .task-screen-panel: content cut off at the bottom fades out over 32px, and the fade goes as the end scrolls in. */
    static android.widget.ScrollView bottomFadeScroll(Context ctx) {
        android.widget.ScrollView v = new android.widget.ScrollView(ctx) {
            @Override protected float getTopFadingEdgeStrength() { return 0f; }
        };
        v.setVerticalFadingEdgeEnabled(true);
        v.setFadingEdgeLength(dp(ctx, 32));
        return v;
    }

    // account-keys.js minimumPasswordLength: a new password needs 12 characters (counted as the web counts them).
    static final int MIN_PASSWORD = 12;

    static int passwordChars(CharSequence s) {
        return s.toString().codePointCount(0, s.length());
    }

    /** text.js passwordLength: the live hint under a new password, ticked in green once it is long enough. */
    static void bindPasswordHint(android.widget.EditText field, android.widget.TextView hint, ThemePalette p) {
        Runnable update = () -> {
            int n = passwordChars(field.getText());
            boolean met = n >= MIN_PASSWORD;
            hint.setText(n == 0 ? "Use at least " + MIN_PASSWORD + " characters."
                    : !met ? n + " of " + MIN_PASSWORD + " characters" : "✓ Long enough");
            hint.setTextColor(met ? p.success : p.muted);
        };
        field.addTextChangedListener(new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence c, int a, int b, int d) {}
            @Override public void onTextChanged(CharSequence c, int a, int b, int d) {}
            @Override public void afterTextChanged(android.text.Editable e) { update.run(); }
        });
        update.run();
    }

    /** text.js passwordTooShort, or null when the password is long enough. */
    static String passwordProblem(CharSequence s) {
        int n = passwordChars(s);
        return n < MIN_PASSWORD ? "Use at least " + MIN_PASSWORD + " characters. This one has " + n + "." : null;
    }

    static void markFieldInvalid(EditText et, ThemePalette p, boolean invalid) {
        if (invalid == Boolean.TRUE.equals(et.getTag())) return;
        et.setTag(invalid);
        et.setBackground(controlBox(et.getContext(), p, 0, invalid ? p.danger : p.fieldLine, invalid ? 2f : 1f));
    }

    static void clearInvalidOnEdit(EditText et, ThemePalette p) {
        et.addTextChangedListener(new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence c, int a, int b, int d) {}
            @Override public void onTextChanged(CharSequence c, int a, int b, int d) {}
            @Override public void afterTextChanged(android.text.Editable e) { markFieldInvalid(et, p, false); }
        });
    }

    static final class PasswordBox {
        final FrameLayout view;
        final Runnable hide;

        PasswordBox(FrameLayout view, Runnable hide) {
            this.view = view;
            this.hide = hide;
        }
    }

    /** Wraps a password EditText with a trailing 44dp eye visibility toggle button. */
    static PasswordBox wrapPasswordWithEye(Context ctx, EditText et, int heightPx, ThemePalette p, Fonts fonts) {
        FrameLayout box = new FrameLayout(ctx);
        et.setPadding(et.getPaddingLeft(), et.getPaddingTop(), dp(ctx, 48), et.getPaddingBottom());
        box.addView(et, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, heightPx));
        final boolean[] visible = {false};
        NoticasIcons.IconView eye = new NoticasIcons.IconView(ctx, "eye", 20f, p.muted);
        eye.setContentDescription("Show password");
        Runnable apply = () -> {
            int sel = et.getSelectionEnd();
            et.setInputType(InputType.TYPE_CLASS_TEXT | (visible[0]
                    ? InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD : InputType.TYPE_TEXT_VARIATION_PASSWORD));
            et.setTypeface(fonts.regular);
            if (sel >= 0) et.setSelection(Math.min(sel, et.length()));
            eye.setIcon(visible[0] ? "eye-off" : "eye");
            eye.setContentDescription(visible[0] ? "Hide password" : "Show password");
        };
        Runnable hide = () -> {
            if (!visible[0]) return;
            visible[0] = false;
            apply.run();
        };
        eye.setOnClickListener(v -> {
            visible[0] = !visible[0];
            apply.run();
        });
        FrameLayout.LayoutParams elp = new FrameLayout.LayoutParams(
                dp(ctx, 44), dp(ctx, 44), Gravity.END | Gravity.CENTER_VERTICAL);
        elp.rightMargin = dp(ctx, 2);
        box.addView(eye, elp);
        return new PasswordBox(box, hide);
    }

    /** Live watcher showing whether confirm password matches password. */
    static void bindPasswordMatchHint(EditText password, EditText confirm, TextView match, ThemePalette p) {
        match.setVisibility(View.GONE);
        Runnable update = () -> {
            String typed = confirm.getText().toString();
            String first = password.getText().toString();
            boolean matches = !typed.isEmpty() && typed.equals(first);
            boolean wrong = !matches && !typed.isEmpty() && passwordChars(typed) >= passwordChars(first);
            match.setText(matches ? "✓ The passwords match" : wrong ? "The passwords don’t match." : "");
            match.setTextColor(matches ? p.success : wrong ? p.danger : p.muted);
            match.setVisibility(matches || wrong ? View.VISIBLE : View.GONE);
        };
        android.text.TextWatcher w = new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence c, int a, int b, int d) {}
            @Override public void onTextChanged(CharSequence c, int a, int b, int d) {}
            @Override public void afterTextChanged(android.text.Editable e) { update.run(); }
        };
        password.addTextChangedListener(w);
        confirm.addTextChangedListener(w);
    }

    /** Submits on IME Done or hardware Enter key-up (keeping key-down from leaking to the next screen). */
    static void submitOnDone(EditText et, Runnable onSubmit) {
        et.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_DONE);
        et.setOnEditorActionListener((v, id, ev) -> {
            if (ev != null) {
                if (ev.getKeyCode() != android.view.KeyEvent.KEYCODE_ENTER) return false;
                if (ev.getAction() == android.view.KeyEvent.ACTION_UP) onSubmit.run();
                return true;
            }
            if (id == android.view.inputmethod.EditorInfo.IME_ACTION_DONE) {
                onSubmit.run();
                return true;
            }
            return false;
        });
    }

    static Dialog createFullScreenDialog(Context ctx, int bgColor, int softInputMode) {
        Dialog d = new PageDialog(ctx);
        Window w = d.getWindow();
        if (w != null) {
            w.setBackgroundDrawable(new ColorDrawable(bgColor));
            w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            w.setSoftInputMode(softInputMode);
            w.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            w.setStatusBarColor(bgColor);
            w.setNavigationBarColor(bgColor);
        }
        fitSystemBars(d, bgColor);
        return d;
    }

    /** Translucent full-screen Dialog so a sliding page reveals the live board underneath with no black flash. */
    static Dialog createTranslucentFullScreenDialog(Context ctx, int bgColor, int softInputMode) {
        Dialog d = new PageDialog(ctx, android.R.style.Theme_Translucent_NoTitleBar);
        Window w = d.getWindow();
        if (w != null) {
            w.setBackgroundDrawable(new ColorDrawable(0x00000000));
            w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            w.setSoftInputMode(softInputMode);
            w.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            w.setStatusBarColor(0x00000000);
            w.setNavigationBarColor(0x00000000);
            android.view.WindowInsetsController ctrl = w.getInsetsController();
            if (ctrl != null) {
                boolean light = (bgColor >>> 24) > 0x80 && luminance(bgColor) > 0.5;
                int flags = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                ctrl.setSystemBarsAppearance(light ? flags : 0, flags);
            }
        }
        return d;
    }

    /**
     * Keeps a full-screen dialog's content clear of the status bar, navigation bar and keyboard, as the old app padded
     * its pages with the safe areas: Android draws these windows edge to edge, so the bars would cover the content.
     * The bar icons follow how light the background is.
     */
    static void fitSystemBars(Dialog d, int bgColor) {
        Window w = d.getWindow();
        if (w == null) return;
        View content = w.getDecorView().findViewById(android.R.id.content);
        if (content == null) return;
        content.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets bars = insets.getInsets(
                    android.view.WindowInsets.Type.systemBars() | android.view.WindowInsets.Type.displayCutout());
            android.graphics.Insets ime = insets.getInsets(android.view.WindowInsets.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            return android.view.WindowInsets.CONSUMED;
        });
        android.view.WindowInsetsController ctrl = w.getInsetsController();
        if (ctrl != null) {
            boolean light = (bgColor >>> 24) > 0x80 && luminance(bgColor) > 0.5;
            int flags = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            ctrl.setSystemBarsAppearance(light ? flags : 0, flags);
        }
    }

    private static double luminance(int c) {
        return (0.2126 * ((c >> 16) & 0xFF) + 0.7152 * ((c >> 8) & 0xFF) + 0.0722 * (c & 0xFF)) / 255.0;
    }

    /** Centered Omarchy modal confirmation dialog (max 350dp, 2dp solid accent border, 0dp corners). */
    /** dialog-in: 200ms --ease, from 0 opacity, 8px lower and .985 the size. */
    static void dialogIn(Dialog d, View root) {
        Window w = d.getWindow();
        if (w != null) w.setWindowAnimations(0);
        root.setAlpha(0f);
        root.setTranslationY(dp(root.getContext(), 8));
        root.setScaleX(.985f);
        root.setScaleY(.985f);
        root.animate().alpha(1f).translationY(0f).scaleX(1f).scaleY(1f).setDuration(200)
                .setInterpolator(EASE).start();
    }

    /**
     * The web's pulse kinds as system feedback, as the WebView bridge mapped them: "step" when a swipe or drag crosses
     * into another list or category, "list", softer, when a swipe lands on another list, "slot" when dragging moves the other items aside, "pickup" when a held item lifts.
     */
    static int haptic(String kind) {
        boolean u = android.os.Build.VERSION.SDK_INT >= 34;
        switch (kind) {
            case "confirm": return android.view.HapticFeedbackConstants.CONFIRM;
            case "reject": return android.view.HapticFeedbackConstants.REJECT;
            case "pickup": return u ? android.view.HapticFeedbackConstants.DRAG_START : android.view.HapticFeedbackConstants.LONG_PRESS;
            case "list":
            case "slot": return u ? android.view.HapticFeedbackConstants.SEGMENT_FREQUENT_TICK : android.view.HapticFeedbackConstants.CLOCK_TICK;
            case "step": return u ? android.view.HapticFeedbackConstants.SEGMENT_TICK : android.view.HapticFeedbackConstants.CLOCK_TICK;
            case "threshold": return u ? android.view.HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE : android.view.HapticFeedbackConstants.CONTEXT_CLICK;
            default: return android.view.HapticFeedbackConstants.CLOCK_TICK;
        }
    }

    /** Single-edge hairline/bar border drawn on top of `bg` along `gravity` (TOP, BOTTOM, LEFT, RIGHT). */
    static Drawable edgeRule(Drawable bg, int edgeColor, int thicknessPx, int gravity) {
        Drawable base = bg != null ? bg : new ColorDrawable(0);
        GradientDrawable rule = new GradientDrawable();
        rule.setColor(edgeColor);
        LayerDrawable ld = new LayerDrawable(new Drawable[]{base, rule});
        int g = gravity & Gravity.HORIZONTAL_GRAVITY_MASK;
        int v = gravity & Gravity.VERTICAL_GRAVITY_MASK;
        if (v == Gravity.TOP) {
            ld.setLayerGravity(1, Gravity.TOP | Gravity.FILL_HORIZONTAL);
            ld.setLayerHeight(1, thicknessPx);
        } else if (v == Gravity.BOTTOM) {
            ld.setLayerGravity(1, Gravity.BOTTOM | Gravity.FILL_HORIZONTAL);
            ld.setLayerHeight(1, thicknessPx);
        } else if (g == Gravity.LEFT || g == Gravity.START) {
            ld.setLayerGravity(1, Gravity.LEFT | Gravity.FILL_VERTICAL);
            ld.setLayerWidth(1, thicknessPx);
        } else {
            ld.setLayerGravity(1, Gravity.RIGHT | Gravity.FILL_VERTICAL);
            ld.setLayerWidth(1, thicknessPx);
        }
        return ld;
    }

    /** Formats a person's display string as `"Name (email)"`, falling back to whichever is non-empty. */
    static String formatPerson(String name, String email) {
        String n = name != null ? name.trim() : "";
        String e = email != null ? email.trim() : "";
        if (!n.isEmpty() && !e.isEmpty()) return n + " (" + e + ")";
        return !n.isEmpty() ? n : e;
    }

    static void hideKeyboard(View v) {
        if (v == null) return;
        InputMethodManager imm = (InputMethodManager) v.getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm != null) imm.hideSoftInputFromWindow(v.getWindowToken(), 0);
    }

    static EditText styledInput(
            Context ctx, ThemePalette p, Fonts fonts, String hint, String value, int inputType) {
        EditText et = new EditText(ctx);
        et.setHint(hint);
        et.setHintTextColor(p.subtle);
        et.setText(value != null ? value : "");
        et.setTextColor(p.foreground);
        et.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        // Single line first: setting it after the input type would drop a password's masking.
        et.setSingleLine(true);
        et.setInputType(inputType);
        et.setTypeface(fonts.regular);
        et.setBackground(controlBox(ctx, p, 0x00000000, p.fieldLine, 1f));
        et.setPadding(dp(ctx, 12), 0, dp(ctx, 12), 0);
        return et;
    }

    /** Radius-aware button/control background with a pressed fill state and 120ms exit fade. */
    static StateListDrawable pressedBox(
            Context ctx, ThemePalette p, int fillColor, int strokeColor, float strokeDp,
            int pressedFillColor, float radiusDp) {
        int strokePx = (strokeColor != 0 && strokeDp > 0f) ? dp(ctx, strokeDp) : 0;
        float r = dp(ctx, radiusDp);
        StateListDrawable d = new StateListDrawable();
        d.setExitFadeDuration(120);
        d.addState(new int[]{android.R.attr.state_pressed},
                surfaceBox(pressedFillColor, 0, strokeColor, strokePx, r));
        d.addState(new int[]{}, surfaceBox(fillColor, 0, strokeColor, strokePx, r));
        return d;
    }

    /** Radius-aware transparent control that highlights with --hover-highlight on press. */
    static StateListDrawable pressedControl(Context ctx, ThemePalette p) {
        return pressedBox(ctx, p, 0x00000000, 0, 0f, p.hoverHighlight, p.surfaceStyle.radiusControlDp);
    }

    /**
     * Radius-aware card slice (task row, note card, completed header/more) that layers --hover-highlight
     * over the slice fill while pressed, preserving top/bottom outer corners.
     */
    static StateListDrawable interactiveCardSlice(
            Context ctx, ThemePalette p, int fillColor, boolean roundTop, boolean roundBottom) {
        GradientDrawable base = cardSliceBox(ctx, p, fillColor, roundTop, roundBottom);
        GradientDrawable overlay = cardSliceBox(ctx, p, p.hoverHighlight, roundTop, roundBottom);
        LayerDrawable pressed = new LayerDrawable(new Drawable[]{
                cardSliceBox(ctx, p, fillColor, roundTop, roundBottom), overlay
        });
        StateListDrawable d = new StateListDrawable();
        d.setExitFadeDuration(120);
        d.addState(new int[]{android.R.attr.state_pressed}, pressed);
        d.addState(new int[]{}, base);
        return d;
    }

    /** Centered 36x36dp (--toolbar-highlight-size) radius-aware highlight for toolbar/chrome icon buttons. */
    static Drawable pressedToolbarSquare(Context ctx, ThemePalette p) {
        int sizePx = dp(ctx, 36);
        float r = dp(ctx, p.surfaceStyle.radiusControlDp);
        GradientDrawable box = surfaceBox(p.hoverHighlight, 0, 0, 0, r);
        LayerDrawable centered = new LayerDrawable(new Drawable[]{box});
        centered.setLayerSize(0, sizePx, sizePx);
        centered.setLayerGravity(0, Gravity.CENTER);
        StateListDrawable d = new StateListDrawable();
        d.setExitFadeDuration(120);
        d.addState(new int[]{android.R.attr.state_pressed}, centered);
        d.addState(new int[]{}, new ColorDrawable(0x00000000));
        return d;
    }

    /** Radius-aware filled button that darkens to --primary-fill-pressed (86% fill, 14% ink) while pressed. */
    static Drawable pressedFillBox(Context ctx, int fill, int ink, float radiusDp) {
        float r = dp(ctx, radiusDp);
        int pressed = androidx.core.graphics.ColorUtils.blendARGB(fill, ink, .14f);
        StateListDrawable d = new StateListDrawable();
        d.setExitFadeDuration(120);
        d.addState(new int[]{android.R.attr.state_pressed}, surfaceBox(pressed, 0, 0, 0, r));
        d.addState(new int[]{}, surfaceBox(fill, 0, 0, 0, r));
        return d;
    }

    static View lineView(Context ctx, int color) {
        View v = new View(ctx);
        v.setBackgroundColor(color);
        v.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(ctx, 1)));
        return v;
    }

    static Dialog showConfirmDialog(
            Context ctx, ThemePalette p, Fonts fonts,
            String title, String body, String cancelText, String confirmText,
            boolean danger, Runnable onConfirm) {
        return buildConfirmDialog(ctx, p, fonts, title, body, cancelText, confirmText, danger, false, onConfirm);
    }

    /**
     * The web's `.discard-confirmation`: asked over a screen before something is lost (a draft, unsaved edits, the
     * trash, completed tasks, signing out). Roomier than a compact dialog, no rule above its actions, and the action
     * a `.danger-text` button: red words, no fill.
     */
    static Dialog showDiscardDialog(
            Context ctx, ThemePalette p, Fonts fonts,
            String title, String body, String cancelText, String confirmText, Runnable onConfirm) {
        return buildConfirmDialog(ctx, p, fonts, title, body, cancelText, confirmText, true, true, onConfirm);
    }

    private static Dialog buildConfirmDialog(
            Context ctx, ThemePalette p, Fonts fonts,
            String title, String body, String cancelText, String confirmText,
            boolean danger, boolean discard, Runnable onConfirm) {
        CompactDialog cd = new CompactDialog(ctx, p);
        Dialog d = cd.dialog;
        LinearLayout root = cd.root;

        TextView titleView = new TextView(ctx);
        titleView.setText(title);
        titleView.setTypeface(fonts.bold);
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        titleView.setTextColor(p.foreground);
        // .compact-dialog: h2 16/16/12, body 3/16/16, actions 12/16 under a 1px --panel-line.
        titleView.setPadding(dp(ctx, 16), dp(ctx, 16), dp(ctx, 16), dp(ctx, 12));
        if (discard) {
            // h2 24/24/16 on a 21.25px line.
            titleView.setIncludeFontPadding(false);
            titleView.setPadding(dp(ctx, 24), dp(ctx, 24), dp(ctx, 24), dp(ctx, 16));
            titleView.setHeight(dp(ctx, 24 + 16) + Math.round(21.25f * ctx.getResources().getDisplayMetrics().density));
            titleView.setGravity(Gravity.CENTER_VERTICAL);
        }
        root.addView(titleView);

        if (body != null && !body.isEmpty()) {
            TextView bodyView = new TextView(ctx);
            bodyView.setText(body);
            bodyView.setTypeface(fonts.regular);
            bodyView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            bodyView.setTextColor(p.muted);
            cssLines(bodyView, 13 * 1.45f);
            if (discard) {
                // cssLines owns the vertical padding, so the 16 under the text is a margin.
                bodyView.setPadding(dp(ctx, 24), bodyView.getPaddingTop(), dp(ctx, 24), bodyView.getPaddingBottom());
                LinearLayout.LayoutParams bl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                bl.bottomMargin = dp(ctx, 16);
                root.addView(bodyView, bl);
            } else {
                bodyView.setPadding(dp(ctx, 16), bodyView.getPaddingTop() + dp(ctx, 3), dp(ctx, 16), bodyView.getPaddingBottom() + dp(ctx, 16));
                root.addView(bodyView);
            }
        }

        LinearLayout actions = new LinearLayout(ctx);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        actions.setPadding(dp(ctx, 16), dp(ctx, 12), dp(ctx, 16), dp(ctx, 12));
        if (discard) actions.setPadding(dp(ctx, 20), dp(ctx, 8), dp(ctx, 20), dp(ctx, 14));
        else root.addView(lineView(ctx, p.selection));

        Button cancelBtn = new Button(ctx);
        cancelBtn.setText(cancelText != null ? cancelText : "Cancel");
        styleTextButton(cancelBtn, ctx, p, p.foreground, fonts);
        cancelBtn.setBackground(pressedControl(ctx, p));
        cancelBtn.setTypeface(fonts.regular);
        cancelBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        cancelBtn.setPadding(dp(ctx, 20), 0, dp(ctx, 20), 0);
        cancelBtn.setMinHeight(dp(ctx, 44));
        cancelBtn.setMinimumHeight(dp(ctx, 44));
        cancelBtn.setOnClickListener(v -> d.dismiss());
        actions.addView(cancelBtn);

        Button okBtn = new Button(ctx);
        okBtn.setText(confirmText);
        if (danger) {
            styleDangerButton(okBtn, ctx, p, fonts);
        } else {
            stylePrimaryButton(okBtn, ctx, p, fonts);
        }
        okBtn.setPadding(dp(ctx, 20), 0, dp(ctx, 20), 0);
        okBtn.setMinHeight(dp(ctx, 44));
        okBtn.setMinimumHeight(dp(ctx, 44));
        okBtn.setMinWidth(0);
        okBtn.setMinimumWidth(0);
        LinearLayout.LayoutParams olp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        olp.leftMargin = dp(ctx, 8);
        if (discard) {
            styleTextButton(okBtn, ctx, p, p.danger, fonts);
            okBtn.setBackground(pressedControl(ctx, p));
            for (Button b : new Button[] {cancelBtn, okBtn}) {
                b.setTypeface(fonts.regular);
                b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                b.setPadding(dp(ctx, 14), 0, dp(ctx, 14), 0);
                b.setMinHeight(dp(ctx, 44));
                b.setMinimumHeight(dp(ctx, 44));
            }
        }
        okBtn.setOnClickListener(v -> {
            d.dismiss();
            if (onConfirm != null) onConfirm.run();
        });
        actions.addView(okBtn, olp);
        root.addView(actions);

        cd.show(350, discard ? 48 : 24);
        return d;
    }

    /** Applies Omarchy 2dp solid accent border, 0dp corners, and JetBrains Mono typography to an AlertDialog. */
    static AlertDialog showStyled(AlertDialog dialog, ThemePalette palette, Fonts fonts) {
        show(dialog);
        Window window = dialog.getWindow();
        if (window != null) {
            Context ctx = dialog.getContext();
            window.setBackgroundDrawable(panelBox(ctx, palette));
            window.setElevation(dp(ctx, palette.surfaceStyle.panelElevationDp));
            applyWindowBlur(window, ctx, palette);
            View decor = window.getDecorView();
            if (decor != null && fonts != null) {
                applyFontTree(decor, fonts.regular, palette);
            }
        }
        styleDialogButton(dialog.getButton(DialogInterface.BUTTON_POSITIVE), palette.accentText, fonts != null ? fonts.bold : null);
        styleDialogButton(dialog.getButton(DialogInterface.BUTTON_NEGATIVE), palette.muted, fonts != null ? fonts.regular : null);
        styleDialogButton(dialog.getButton(DialogInterface.BUTTON_NEUTRAL), palette.danger, fonts != null ? fonts.regular : null);
        return dialog;
    }

    private static void styleDialogButton(Button btn, int color, Typeface font) {
        if (btn == null) return;
        btn.setAllCaps(false);
        btn.setTextColor(color);
        if (font != null) btn.setTypeface(font);
    }

    private static void applyFontTree(View v, Typeface font, ThemePalette palette) {
        if (v instanceof TextView && !(v instanceof Button)) {
            TextView tv = (TextView) v;
            if (tv.getTypeface() == null || tv.getTypeface() == Typeface.DEFAULT || tv.getTypeface() == Typeface.DEFAULT_BOLD) {
                tv.setTypeface(font);
            }
            int id = tv.getId();
            if (id == android.R.id.title || id == android.R.id.message || id == android.R.id.text1) {
                tv.setTextColor(palette.foreground);
            }
        }
        if (v instanceof ViewGroup) {
            ViewGroup vg = (ViewGroup) v;
            for (int i = 0; i < vg.getChildCount(); i++) {
                applyFontTree(vg.getChildAt(i), font, palette);
            }
        }
    }

    /** 52x30dp square/rounded toggle switch matching `.settings-switch` in `dialogs.css`. */
    static final class OmarchySwitchView extends View {
        private final float density;
        private final Paint trackFill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint trackStroke = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint knobPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private boolean checked;
        private float progress;
        private android.animation.ValueAnimator anim;
        private ThemePalette palette;

        OmarchySwitchView(Context ctx, ThemePalette palette, boolean checked) {
            super(ctx);
            this.density = ctx.getResources().getDisplayMetrics().density;
            this.palette = palette;
            this.checked = checked;
            this.progress = checked ? 1f : 0f;
            trackFill.setStyle(Paint.Style.FILL);
            trackStroke.setStyle(Paint.Style.STROKE);
            trackStroke.setStrokeWidth(1f * density);
            knobPaint.setStyle(Paint.Style.FILL);
        }

        void setChecked(boolean c) {
            if (this.checked == c) return;
            this.checked = c;
            if (anim != null) anim.cancel();
            float target = c ? 1f : 0f;
            if (!isAttachedToWindow() || !android.animation.ValueAnimator.areAnimatorsEnabled()) {
                this.progress = target;
                invalidate();
                return;
            }
            anim = android.animation.ValueAnimator.ofFloat(progress, target);
            anim.setDuration(150);
            anim.setInterpolator(EASE);
            anim.addUpdateListener(a -> {
                progress = (float) a.getAnimatedValue();
                invalidate();
            });
            anim.start();
        }

        boolean isChecked() { return checked; }

        @Override
        protected void onMeasure(int wSpec, int hSpec) {
            setMeasuredDimension(Math.round(52f * density), Math.round(30f * density));
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float w = getWidth();
            float h = getHeight();
            float halfStroke = 0.5f * density;
            float r = palette.surfaceStyle.radiusControlDp * density;
            if (progress > 0f) {
                int fillAlpha = Math.round(255f * progress);
                trackFill.setColor((palette.primaryFill & 0x00FFFFFF) | (fillAlpha << 24));
                if (r > 0f) canvas.drawRoundRect(0, 0, w, h, r, r, trackFill);
                else canvas.drawRect(0, 0, w, h, trackFill);
            }
            if (progress < 1f) {
                int strokeColor = androidx.core.graphics.ColorUtils.blendARGB(palette.muted, palette.primaryFill, progress);
                trackStroke.setColor(strokeColor);
                if (r > 0f) canvas.drawRoundRect(halfStroke, halfStroke, w - halfStroke, h - halfStroke, r, r, trackStroke);
                else canvas.drawRect(halfStroke, halfStroke, w - halfStroke, h - halfStroke, trackStroke);
            }
            knobPaint.setColor(androidx.core.graphics.ColorUtils.blendARGB(palette.muted, palette.primaryInk, progress));
            float pad = 5f * density;
            float knob = 20f * density;
            float offLeft = pad;
            float onLeft = w - pad - knob;
            float left = offLeft + (onLeft - offLeft) * progress;
            float top = (h - knob) * 0.5f;
            float kr = Math.max(0f, r - 3f * density);
            if (kr > 0f) canvas.drawRoundRect(left, top, left + knob, top + knob, kr, kr, knobPaint);
            else canvas.drawRect(left, top, left + knob, top + knob, knobPaint);
        }
    }
}
