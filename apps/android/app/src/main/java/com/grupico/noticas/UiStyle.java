package com.grupico.noticas;

import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.Button;
import android.widget.TextView;

/**
 * Shared Omarchy styling primitives: cached JetBrains Mono variable weights (400/500/600/700),
 * sharp 0dp bordered surfaces, and 2dp accent-framed dialog styling.
 */
final class UiStyle {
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

    private UiStyle() {}

    static int dp(Context ctx, float value) {
        return Math.round(value * ctx.getResources().getDisplayMetrics().density);
    }

    /** Sharp 0dp rectangle with solid fill and optional border. */
    static GradientDrawable sharpBox(int fillColor, int strokeColor, int strokePx) {
        GradientDrawable d = new GradientDrawable();
        d.setShape(GradientDrawable.RECTANGLE);
        d.setCornerRadius(0f);
        d.setColor(fillColor);
        if (strokePx > 0) {
            d.setStroke(strokePx, strokeColor);
        }
        return d;
    }

    /** Applies Omarchy 2dp solid accent border, 0dp corners, and JetBrains Mono typography to an AlertDialog. */
    static AlertDialog showStyled(AlertDialog dialog, ThemePalette palette, Fonts fonts) {
        dialog.show();
        Window window = dialog.getWindow();
        if (window != null) {
            Context ctx = dialog.getContext();
            window.setBackgroundDrawable(sharpBox(palette.background, palette.accent, dp(ctx, 2)));
            window.setElevation(0f);
            View decor = window.getDecorView();
            if (decor != null && fonts != null) {
                applyFontTree(decor, fonts.regular, palette);
            }
        }
        styleDialogButton(dialog.getButton(DialogInterface.BUTTON_POSITIVE), palette.accentText, fonts);
        styleDialogButton(dialog.getButton(DialogInterface.BUTTON_NEGATIVE), palette.muted, fonts);
        styleDialogButton(dialog.getButton(DialogInterface.BUTTON_NEUTRAL), palette.danger, fonts);
        return dialog;
    }

    private static void styleDialogButton(Button btn, int color, Fonts fonts) {
        if (btn == null) return;
        btn.setAllCaps(false);
        btn.setTextColor(color);
        if (fonts != null) btn.setTypeface(fonts.semiBold);
    }

    private static void applyFontTree(View v, Typeface font, ThemePalette palette) {
        if (v instanceof TextView && !(v instanceof Button)) {
            TextView tv = (TextView) v;
            if (tv.getTypeface() == null || tv.getTypeface() == Typeface.DEFAULT || tv.getTypeface() == Typeface.DEFAULT_BOLD) {
                tv.setTypeface(font);
            }
            // Keep explicit custom colors; recolor default OEM alert title/list text.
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
}
