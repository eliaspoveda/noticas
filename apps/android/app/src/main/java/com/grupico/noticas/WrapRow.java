package com.grupico.noticas;

import android.content.Context;
import android.view.View;
import android.widget.LinearLayout;

/** A row that wraps its children onto new lines, as the web's flex-wrap with a gap does. Margins are ignored. */
final class WrapRow extends LinearLayout {
    private final int hGap, vGap;

    WrapRow(Context ctx, int hGapPx, int vGapPx) {
        super(ctx);
        hGap = hGapPx;
        vGap = vGapPx;
        setOrientation(HORIZONTAL);
    }

    @Override
    protected void onMeasure(int widthSpec, int heightSpec) {
        int maxW = MeasureSpec.getSize(widthSpec) - getPaddingLeft() - getPaddingRight();
        int x = 0, y = 0, lineH = 0, used = 0;
        for (int i = 0; i < getChildCount(); i++) {
            View c = getChildAt(i);
            if (c.getVisibility() == GONE) continue;
            LayoutParams lp = (LayoutParams) c.getLayoutParams();
            int cw = lp.width >= 0 ? MeasureSpec.makeMeasureSpec(Math.min(lp.width, maxW), MeasureSpec.EXACTLY)
                    : MeasureSpec.makeMeasureSpec(maxW, MeasureSpec.AT_MOST);
            int ch = lp.height >= 0 ? MeasureSpec.makeMeasureSpec(lp.height, MeasureSpec.EXACTLY)
                    : MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED);
            c.measure(cw, ch);
            if (x > 0 && x + c.getMeasuredWidth() > maxW) { x = 0; y += lineH + vGap; lineH = 0; }
            x += c.getMeasuredWidth() + hGap;
            used = Math.max(used, x - hGap);
            lineH = Math.max(lineH, c.getMeasuredHeight());
        }
        int h = y + lineH + getPaddingTop() + getPaddingBottom();
        int w = MeasureSpec.getMode(widthSpec) == MeasureSpec.EXACTLY ? MeasureSpec.getSize(widthSpec)
                : used + getPaddingLeft() + getPaddingRight();
        setMeasuredDimension(w, resolveSize(h, heightSpec));
    }

    @Override
    protected void onLayout(boolean changed, int l, int t, int r, int b) {
        int maxW = r - l - getPaddingLeft() - getPaddingRight();
        int x = 0, y = 0, lineH = 0;
        for (int i = 0; i < getChildCount(); i++) {
            View c = getChildAt(i);
            if (c.getVisibility() == GONE) continue;
            if (x > 0 && x + c.getMeasuredWidth() > maxW) { x = 0; y += lineH + vGap; lineH = 0; }
            int left = getPaddingLeft() + x, top = getPaddingTop() + y;
            c.layout(left, top, left + c.getMeasuredWidth(), top + c.getMeasuredHeight());
            x += c.getMeasuredWidth() + hGap;
            lineH = Math.max(lineH, c.getMeasuredHeight());
        }
    }
}
