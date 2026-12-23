package com.grupico.noticas;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.view.View;
import android.view.accessibility.AccessibilityNodeInfo;

/**
 * A 20px square checkbox as the web's `.preference input` draws it with `accent-color: var(--ink)`: an empty box in
 * the field line, and filled in ink with a check in the page colour once ticked.
 */
final class SquareCheck extends View {
    interface OnChange { void changed(boolean checked); }

    private final Paint box = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint tick = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path path = new Path();
    private final float density;
    private boolean checked;
    private int ink;
    private int line;
    private float radiusDp;
    private OnChange onChange;

    SquareCheck(Context ctx, int ink, int line, int page) {
        this(ctx, ink, line, page, 0f);
    }

    SquareCheck(Context ctx, int ink, int line, int page, float radiusDp) {
        super(ctx);
        density = ctx.getResources().getDisplayMetrics().density;
        this.ink = ink;
        this.line = line;
        this.radiusDp = radiusDp;
        box.setStyle(Paint.Style.STROKE);
        box.setStrokeWidth(1.5f * density);
        fill.setStyle(Paint.Style.FILL);
        tick.setStyle(Paint.Style.STROKE);
        tick.setStrokeWidth(2f * density);
        tick.setStrokeCap(Paint.Cap.SQUARE);
        tick.setColor(page);
        setClickable(true);
        setFocusable(true);
        setOnClickListener(v -> setChecked(!checked));
    }

    boolean isChecked() { return checked; }

    void setChecked(boolean on) {
        if (checked == on) return;
        checked = on;
        invalidate();
        if (onChange != null) onChange.changed(on);
    }

    void setOnChange(OnChange l) { onChange = l; }

    /** .needs-attention: the box in --danger for a moment. */
    void setColors(int ink, int line) {
        this.ink = ink;
        this.line = line;
        invalidate();
    }

    @Override
    protected void onDraw(Canvas c) {
        float w = getWidth(), h = getHeight();
        float s = Math.min(w, h);
        float l = (w - s) / 2f, t = (h - s) / 2f;
        float half = box.getStrokeWidth() / 2f;
        float r = radiusDp * density;
        if (checked) {
            fill.setColor(ink);
            if (r > 0f) c.drawRoundRect(l, t, l + s, t + s, r, r, fill);
            else c.drawRect(l, t, l + s, t + s, fill);
            path.reset();
            path.moveTo(l + s * .24f, t + s * .52f);
            path.lineTo(l + s * .42f, t + s * .70f);
            path.lineTo(l + s * .76f, t + s * .32f);
            c.drawPath(path, tick);
        } else {
            box.setColor(line);
            if (r > 0f) c.drawRoundRect(l + half, t + half, l + s - half, t + s - half, r, r, box);
            else c.drawRect(l + half, t + half, l + s - half, t + s - half, box);
        }
    }

    @Override
    public void onInitializeAccessibilityNodeInfo(AccessibilityNodeInfo info) {
        super.onInitializeAccessibilityNodeInfo(info);
        info.setClassName(android.widget.CheckBox.class.getName());
        info.setCheckable(true);
        info.setChecked(checked);
    }
}
