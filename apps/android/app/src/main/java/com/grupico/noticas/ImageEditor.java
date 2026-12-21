package com.grupico.noticas;

import android.app.Dialog;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.drawable.GradientDrawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.function.Consumer;

/**
 * Editing a picture of a note or task, as the web's image-editor.js: turning it left, cropping it and drawing on it,
 * with Undo. Saved, the edited picture goes to `onSaved`; the caller keeps it as a new image in the old one's place,
 * as a picture never changes once stored.
 */
final class ImageEditor {
    // The web's PEN_COLORS: red, yellow, green, blue, black and white.
    static final int[] PEN_COLORS = {0xFFE5322D, 0xFFFFD60A, 0xFF2FB84F, 0xFF2F7CF6, 0xFF111111, 0xFFFFFFFF};
    private static final String[] PEN_NAMES = {"Red", "Yellow", "Green", "Blue", "Black", "White"};
    // Steps the editor can go back; each keeps a copy of the picture, at most 1600 pixels a side.
    private static final int UNDO_STEPS = 6;
    // A crop smaller than this share of the picture's side is too small to be meant.
    private static final float MIN_CROP = 0.05f;

    private ImageEditor() {}

    static void show(Context ctx, Bitmap source, UiStyle.Fonts fonts, Consumer<Bitmap> onSaved) {
        if (source == null) return;
        Dialog d = UiStyle.createFullScreenDialog(ctx, 0xFF000000, WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN);
        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xFF000000);

        Bitmap editable = source.copy(Bitmap.Config.ARGB_8888, true);
        if (editable == null) return;
        EditorView editor = new EditorView(ctx, editable);

        // Header: Cancel, the title, Undo and Save.
        LinearLayout hdr = new LinearLayout(ctx);
        hdr.setOrientation(LinearLayout.HORIZONTAL);
        hdr.setGravity(Gravity.CENTER_VERTICAL);
        hdr.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 8));
        NoticasIcons.IconView cancel = new NoticasIcons.IconView(ctx, "close", 22f, 0xFFFFFFFF);
        cancel.setContentDescription("Cancel");
        cancel.setOnClickListener(v -> d.dismiss());
        hdr.addView(cancel, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));
        TextView title = new TextView(ctx);
        title.setText("Edit image");
        title.setTypeface(fonts.semiBold);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        title.setTextColor(0xFFFFFFFF);
        title.setGravity(Gravity.CENTER);
        hdr.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        NoticasIcons.IconView undo = new NoticasIcons.IconView(ctx, "undo", 22f, 0xFFFFFFFF);
        undo.setContentDescription("Undo");
        hdr.addView(undo, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));
        TextView save = new TextView(ctx);
        save.setText("Save");
        save.setTypeface(fonts.semiBold);
        save.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        save.setTextColor(0xFF000000);
        save.setGravity(Gravity.CENTER);
        save.setPadding(UiStyle.dp(ctx, 16), 0, UiStyle.dp(ctx, 16), 0);
        GradientDrawable saveBg = new GradientDrawable();
        saveBg.setColor(0xFFFFFFFF);
        saveBg.setCornerRadius(UiStyle.dp(ctx, 4));
        save.setBackground(saveBg);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 40));
        slp.leftMargin = UiStyle.dp(ctx, 8);
        hdr.addView(save, slp);
        root.addView(hdr);

        FrameLayout stage = new FrameLayout(ctx);
        stage.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 12));
        stage.addView(editor, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(stage, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // Footer: Rotate, Crop and Draw, then the pen's colours while drawing.
        LinearLayout footer = new LinearLayout(ctx);
        footer.setOrientation(LinearLayout.HORIZONTAL);
        footer.setGravity(Gravity.CENTER);
        footer.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 16));
        NoticasIcons.IconView rotate = new NoticasIcons.IconView(ctx, "rotate", 22f, 0xFFFFFFFF);
        rotate.setContentDescription("Rotate left");
        NoticasIcons.IconView crop = new NoticasIcons.IconView(ctx, "crop", 22f, 0xFFFFFFFF);
        crop.setContentDescription("Crop");
        NoticasIcons.IconView draw = new NoticasIcons.IconView(ctx, "edit", 22f, 0xFFFFFFFF);
        draw.setContentDescription("Draw");
        for (View tool : new View[]{rotate, crop, draw}) {
            footer.addView(tool, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 44), UiStyle.dp(ctx, 44)));
        }
        LinearLayout colors = new LinearLayout(ctx);
        colors.setOrientation(LinearLayout.HORIZONTAL);
        colors.setGravity(Gravity.CENTER_VERTICAL);
        // The pen's colours and, while cropping, in their place, a button that cuts the picture and goes back to drawing.
        FrameLayout toolOptions = new FrameLayout(ctx);
        toolOptions.addView(colors, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 44), Gravity.CENTER));
        TextView applyCrop = new TextView(ctx);
        applyCrop.setText("Apply crop");
        applyCrop.setTypeface(fonts.semiBold);
        applyCrop.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        applyCrop.setTextColor(0xFF000000);
        applyCrop.setGravity(Gravity.CENTER);
        applyCrop.setPadding(UiStyle.dp(ctx, 16), 0, UiStyle.dp(ctx, 16), 0);
        GradientDrawable applyBg = new GradientDrawable();
        applyBg.setColor(0xFFFFFFFF);
        applyBg.setCornerRadius(UiStyle.dp(ctx, 4));
        applyCrop.setBackground(applyBg);
        toolOptions.addView(applyCrop, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 40), Gravity.CENTER));
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(ctx, 44));
        clp.leftMargin = UiStyle.dp(ctx, 12);
        footer.addView(toolOptions, clp);
        View[] swatches = new View[PEN_COLORS.length];
        Runnable showColors = () -> {
            for (int i = 0; i < swatches.length; i++) {
                boolean chosen = PEN_COLORS[i] == editor.color;
                GradientDrawable bg = new GradientDrawable();
                bg.setShape(GradientDrawable.OVAL);
                bg.setColor(PEN_COLORS[i]);
                bg.setStroke(UiStyle.dp(ctx, chosen ? 3 : 2), chosen ? 0xFFFFFFFF : 0x8CFFFFFF);
                swatches[i].setBackground(bg);
                swatches[i].setScaleX(chosen ? 1.15f : 1f);
                swatches[i].setScaleY(chosen ? 1.15f : 1f);
                swatches[i].setSelected(chosen);
            }
        };
        for (int i = 0; i < PEN_COLORS.length; i++) {
            final int color = PEN_COLORS[i];
            View swatch = new View(ctx);
            swatch.setContentDescription(PEN_NAMES[i]);
            swatch.setOnClickListener(v -> {
                editor.color = color;
                showColors.run();
            });
            swatches[i] = swatch;
            // 28dp circles in 40dp touch targets.
            FrameLayout target = new FrameLayout(ctx);
            target.addView(swatch, new FrameLayout.LayoutParams(UiStyle.dp(ctx, 28), UiStyle.dp(ctx, 28), Gravity.CENTER));
            target.setOnClickListener(v -> swatch.performClick());
            colors.addView(target, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 40), UiStyle.dp(ctx, 40)));
        }
        root.addView(footer);

        Runnable refresh = () -> {
            boolean changed = editor.changed();
            undo.setAlpha(editor.canUndo() ? 1f : 0.35f);
            undo.setEnabled(editor.canUndo());
            save.setAlpha(changed ? 1f : 0.4f);
            save.setEnabled(changed);
            crop.setBackground(editor.cropping ? pressed(ctx) : null);
            draw.setBackground(editor.cropping ? null : pressed(ctx));
            // Kept in its place while cropping, so the tools don't move under the finger.
            colors.setVisibility(editor.cropping ? View.INVISIBLE : View.VISIBLE);
            applyCrop.setVisibility(editor.cropping ? View.VISIBLE : View.GONE);
            applyCrop.setEnabled(editor.isCropped());
            applyCrop.setAlpha(editor.isCropped() ? 1f : 0.4f);
        };
        editor.onChange = refresh;
        undo.setOnClickListener(v -> editor.undo());
        rotate.setOnClickListener(v -> editor.rotateLeft());
        crop.setOnClickListener(v -> editor.setCropping(true));
        draw.setOnClickListener(v -> editor.setCropping(false));
        applyCrop.setOnClickListener(v -> editor.setCropping(false));
        save.setOnClickListener(v -> {
            editor.applyCrop();
            if (!editor.canUndo()) {
                d.dismiss();
                return;
            }
            Bitmap result = editor.bitmap;
            editor.bitmap = null;
            d.dismiss();
            onSaved.accept(result);
        });

        d.setOnDismissListener(dlg -> editor.release());
        showColors.run();
        refresh.run();
        d.setContentView(root);
        UiStyle.show(d);
    }

    private static GradientDrawable pressed(Context ctx) {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0x2EFFFFFF);
        bg.setCornerRadius(UiStyle.dp(ctx, 4));
        return bg;
    }

    /** The picture, as large as fits, with what is being drawn or the crop box over it. */
    static final class EditorView extends View {
        Bitmap bitmap;
        int color = PEN_COLORS[0];
        boolean cropping = false;
        Runnable onChange = () -> {};

        private final Deque<Bitmap> history = new ArrayDeque<>();
        private final Paint bitmapPaint = new Paint(Paint.FILTER_BITMAP_FLAG);
        private final Paint pen = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint shade = new Paint();
        private final Paint frame = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint dashedFrame = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint cornerDot = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF shown = new RectF();
        private final RectF bmpRect = new RectF();
        private final RectF cropBoxRect = new RectF();
        private final Path cornersPath = new Path();
        private final Matrix toBitmap = new Matrix();
        private final float density;
        // The crop, as shares of the picture's width and height.
        private final RectF crop = new RectF(0, 0, 1, 1);
        private final RectF cropFrom = new RectF();
        private Canvas canvas;
        private float lastX, lastY, startU, startV;
        private String dragging; // "move", "nw", "ne", "sw", "se", or null

        EditorView(Context ctx, Bitmap bitmap) {
            super(ctx);
            this.bitmap = bitmap;
            this.canvas = new Canvas(bitmap);
            density = ctx.getResources().getDisplayMetrics().density;
            pen.setStyle(Paint.Style.STROKE);
            pen.setStrokeCap(Paint.Cap.ROUND);
            pen.setStrokeJoin(Paint.Join.ROUND);
            shade.setColor(0x8C000000);
            frame.setStyle(Paint.Style.STROKE);
            frame.setColor(Color.WHITE);
            dashedFrame.setStyle(Paint.Style.STROKE);
            dashedFrame.setColor(0xD9FFFFFF);
            dashedFrame.setStrokeWidth(2 * density);
            dashedFrame.setPathEffect(new android.graphics.DashPathEffect(new float[]{4 * density, 4 * density}, 0));
            cornerDot.setStyle(Paint.Style.FILL);
            cornerDot.setColor(Color.WHITE);
        }

        boolean canUndo() { return !history.isEmpty(); }

        boolean changed() { return canUndo() || isCropped(); }

        boolean isCropped() {
            return crop.left > 0.001f || crop.top > 0.001f || crop.right < 0.999f || crop.bottom < 0.999f;
        }

        private void remember() {
            if (bitmap == null) return;
            Bitmap copy = bitmap.copy(Bitmap.Config.ARGB_8888, true);
            if (copy == null) return;
            history.push(copy);
            while (history.size() > UNDO_STEPS) history.removeLast().recycle();
        }

        private void replace(Bitmap next) {
            if (bitmap != null && bitmap != next) bitmap.recycle();
            bitmap = next;
            canvas = new Canvas(bitmap);
            invalidate();
            onChange.run();
        }

        void undo() {
            if (history.isEmpty()) return;
            crop.set(0, 0, 1, 1);
            replace(history.pop());
        }

        void release() {
            while (!history.isEmpty()) {
                Bitmap b = history.pop();
                if (b != null && !b.isRecycled()) b.recycle();
            }
            if (bitmap != null && !bitmap.isRecycled()) {
                bitmap.recycle();
                bitmap = null;
            }
        }

        void rotateLeft() {
            applyCrop();
            remember();
            Matrix m = new Matrix();
            m.postRotate(-90);
            Bitmap rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), m, true);
            Bitmap mutable = rotated.isMutable() && rotated.getConfig() == Bitmap.Config.ARGB_8888
                    ? rotated : rotated.copy(Bitmap.Config.ARGB_8888, true);
            if (mutable != rotated) rotated.recycle();
            replace(mutable);
        }

        void setCropping(boolean on) {
            if (cropping && !on) applyCrop();
            cropping = on;
            invalidate();
            onChange.run();
        }

        /** Cuts the picture to the crop, as leaving the crop tool, turning it or saving does. */
        void applyCrop() {
            if (!isCropped()) return;
            remember();
            int x = Math.round(crop.left * bitmap.getWidth()), y = Math.round(crop.top * bitmap.getHeight());
            int w = Math.max(1, Math.min(bitmap.getWidth() - x, Math.round(crop.width() * bitmap.getWidth())));
            int h = Math.max(1, Math.min(bitmap.getHeight() - y, Math.round(crop.height() * bitmap.getHeight())));
            crop.set(0, 0, 1, 1);
            Bitmap cropped = Bitmap.createBitmap(bitmap, x, y, w, h);
            Bitmap mutable = cropped.isMutable() && cropped.getConfig() == Bitmap.Config.ARGB_8888
                    ? cropped : cropped.copy(Bitmap.Config.ARGB_8888, true);
            if (mutable != cropped) cropped.recycle();
            replace(mutable);
        }

        @Override
        protected void onDraw(Canvas c) {
            if (bitmap == null || bitmap.isRecycled()) return;
            float scale = Math.min((float) getWidth() / bitmap.getWidth(), (float) getHeight() / bitmap.getHeight());
            float w = bitmap.getWidth() * scale, h = bitmap.getHeight() * scale;
            shown.set((getWidth() - w) / 2f, (getHeight() - h) / 2f, (getWidth() + w) / 2f, (getHeight() + h) / 2f);
            bmpRect.set(0, 0, bitmap.getWidth(), bitmap.getHeight());
            toBitmap.setRectToRect(shown, bmpRect, Matrix.ScaleToFit.FILL);
            c.drawBitmap(bitmap, null, shown, bitmapPaint);
            if (!cropping) return;
            RectF box = cropBox();
            // Outside the box is dimmed; the box has a dotted/dashed frame and handlers at each corner.
            c.drawRect(shown.left, shown.top, shown.right, box.top, shade);
            c.drawRect(shown.left, box.bottom, shown.right, shown.bottom, shade);
            c.drawRect(shown.left, box.top, box.left, box.bottom, shade);
            c.drawRect(box.right, box.top, shown.right, box.bottom, shade);
            c.drawRect(box, dashedFrame);
            frame.setStrokeWidth(3 * density);
            float arm = 22 * density, inset = 1.5f * density;
            cornersPath.reset();
            cornersPath.moveTo(box.left + inset, box.top + arm); cornersPath.lineTo(box.left + inset, box.top + inset); cornersPath.lineTo(box.left + arm, box.top + inset);
            cornersPath.moveTo(box.right - arm, box.top + inset); cornersPath.lineTo(box.right - inset, box.top + inset); cornersPath.lineTo(box.right - inset, box.top + arm);
            cornersPath.moveTo(box.left + inset, box.bottom - arm); cornersPath.lineTo(box.left + inset, box.bottom - inset); cornersPath.lineTo(box.left + arm, box.bottom - inset);
            cornersPath.moveTo(box.right - arm, box.bottom - inset); cornersPath.lineTo(box.right - inset, box.bottom - inset); cornersPath.lineTo(box.right - inset, box.bottom - arm);
            c.drawPath(cornersPath, frame);
            float hs = 4 * density;
            c.drawRect(box.left - hs, box.top - hs, box.left + hs, box.top + hs, cornerDot);
            c.drawRect(box.right - hs, box.top - hs, box.right + hs, box.top + hs, cornerDot);
            c.drawRect(box.left - hs, box.bottom - hs, box.left + hs, box.bottom + hs, cornerDot);
            c.drawRect(box.right - hs, box.bottom - hs, box.right + hs, box.bottom + hs, cornerDot);
        }

        private RectF cropBox() {
            cropBoxRect.set(shown.left + crop.left * shown.width(), shown.top + crop.top * shown.height(),
                    shown.left + crop.right * shown.width(), shown.top + crop.bottom * shown.height());
            return cropBoxRect;
        }

        private float u(float x) { return Math.max(0, Math.min(1, (x - shown.left) / shown.width())); }
        private float v(float y) { return Math.max(0, Math.min(1, (y - shown.top) / shown.height())); }

        @Override
        public boolean onTouchEvent(MotionEvent ev) {
            if (bitmap == null || shown.isEmpty()) return false;
            return cropping ? cropTouch(ev) : drawTouch(ev);
        }

        // Drawing: a line follows the finger, as thick as a felt pen on the picture whatever its size.
        private boolean drawTouch(MotionEvent ev) {
            float[] p = {ev.getX(), ev.getY()};
            toBitmap.mapPoints(p);
            switch (ev.getActionMasked()) {
                case MotionEvent.ACTION_DOWN: {
                    if (!shown.contains(ev.getX(), ev.getY())) return false;
                    getParent().requestDisallowInterceptTouchEvent(true);
                    remember();
                    pen.setColor(color);
                    pen.setStrokeWidth(Math.max(2, Math.round(Math.max(bitmap.getWidth(), bitmap.getHeight()) / 160f)));
                    lastX = p[0];
                    lastY = p[1];
                    canvas.drawPoint(lastX, lastY, pen);
                    invalidate();
                    onChange.run();
                    return true;
                }
                case MotionEvent.ACTION_MOVE: {
                    float[] q = new float[2];
                    for (int i = 0; i < ev.getHistorySize(); i++) {
                        q[0] = ev.getHistoricalX(i);
                        q[1] = ev.getHistoricalY(i);
                        toBitmap.mapPoints(q);
                        canvas.drawLine(lastX, lastY, q[0], q[1], pen);
                        lastX = q[0];
                        lastY = q[1];
                    }
                    canvas.drawLine(lastX, lastY, p[0], p[1], pen);
                    lastX = p[0];
                    lastY = p[1];
                    invalidate();
                    return true;
                }
                default:
                    return true;
            }
        }

        // Cropping: the box moves when dragged from inside and is resized from near its corners.
        private boolean cropTouch(MotionEvent ev) {
            float x = ev.getX(), y = ev.getY();
            switch (ev.getActionMasked()) {
                case MotionEvent.ACTION_DOWN: {
                    RectF box = cropBox();
                    float reach = 32 * density;
                    boolean left = Math.abs(x - box.left) < reach, right = Math.abs(x - box.right) < reach;
                    boolean top = Math.abs(y - box.top) < reach, bottom = Math.abs(y - box.bottom) < reach;
                    if (top && left) dragging = "nw";
                    else if (top && right) dragging = "ne";
                    else if (bottom && left) dragging = "sw";
                    else if (bottom && right) dragging = "se";
                    else if (box.contains(x, y)) dragging = "move";
                    else dragging = null;
                    if (dragging == null) return false;
                    getParent().requestDisallowInterceptTouchEvent(true);
                    startU = u(x);
                    startV = v(y);
                    cropFrom.set(crop);
                    return true;
                }
                case MotionEvent.ACTION_MOVE: {
                    if (dragging == null) return false;
                    float du = u(x) - startU, dv = v(y) - startV;
                    if ("move".equals(dragging)) {
                        float l = Math.max(0, Math.min(1 - cropFrom.width(), cropFrom.left + du));
                        float t = Math.max(0, Math.min(1 - cropFrom.height(), cropFrom.top + dv));
                        crop.set(l, t, l + cropFrom.width(), t + cropFrom.height());
                    } else {
                        float l = cropFrom.left, t = cropFrom.top, r = cropFrom.right, b = cropFrom.bottom;
                        if (dragging.contains("w")) l = Math.max(0, Math.min(r - MIN_CROP, l + du));
                        if (dragging.contains("e")) r = Math.min(1, Math.max(l + MIN_CROP, r + du));
                        if (dragging.contains("n")) t = Math.max(0, Math.min(b - MIN_CROP, t + dv));
                        if (dragging.contains("s")) b = Math.min(1, Math.max(t + MIN_CROP, b + dv));
                        crop.set(l, t, r, b);
                    }
                    invalidate();
                    onChange.run();
                    return true;
                }
                default:
                    dragging = null;
                    return true;
            }
        }
    }
}
