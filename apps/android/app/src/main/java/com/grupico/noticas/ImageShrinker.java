package com.grupico.noticas;

import android.content.ContentResolver;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.net.Uri;
import android.provider.OpenableColumns;

import androidx.exifinterface.media.ExifInterface;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;

/**
 * Decodes, EXIF-orients, composites transparency onto white, downscales (max 1600px on longest edge),
 * and re-encodes images to JPEG <= 1,000,000 bytes (matching Web's image-shrink.js).
 */
final class ImageShrinker {
    private static final int MAX_EDGE = 1600;
    static final int MAX_IMAGE_BYTES = 1_000_000;
    private static final int[] QUALITIES = { 85, 70, 50 };
    private static final int MAX_SCALE_PASSES = 6;

    static final class Shrunk {
        final byte[] jpeg;
        final int width;
        final int height;
        final String displayName;

        Shrunk(byte[] jpeg, int width, int height) {
            this(jpeg, width, height, null);
        }

        Shrunk(byte[] jpeg, int width, int height, String displayName) {
            this.jpeg = jpeg;
            this.width = width;
            this.height = height;
            this.displayName = displayName;
        }
    }

    private ImageShrinker() {}

    private static final int MAX_RAW_IMAGE_BYTES = 32 * 1024 * 1024;

    static Shrunk shrink(ContentResolver resolver, Uri uri) throws IOException {
        return shrink(resolver, uri, true);
    }

    static Shrunk shrink(ContentResolver resolver, Uri uri, boolean includeDisplayName) throws IOException {
        byte[] raw;
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) throw new IOException("Cannot open image stream");
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            byte[] chunk = new byte[16 * 1024];
            int total = 0;
            int read;
            while ((read = in.read(chunk)) != -1) {
                total += read;
                if (total > MAX_RAW_IMAGE_BYTES) throw new IOException("Image is too large");
                buffer.write(chunk, 0, read);
            }
            raw = buffer.toByteArray();
        }
        Shrunk shrunk = shrinkBytes(raw);
        String name = includeDisplayName ? queryDisplayName(resolver, uri) : null;
        return name == null ? shrunk : new Shrunk(shrunk.jpeg, shrunk.width, shrunk.height, name);
    }

    private static String queryDisplayName(ContentResolver resolver, Uri uri) {
        if (uri == null) return null;
        if (ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) {
            try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    if (idx >= 0) return cursor.getString(idx);
                }
            } catch (RuntimeException ignored) {}
            return null;
        }
        if (ContentResolver.SCHEME_FILE.equals(uri.getScheme())) {
            return uri.getLastPathSegment();
        }
        return null;
    }

    /** Decodes, EXIF-orients, scales, and compresses raw image bytes to JPEG <= MAX_IMAGE_BYTES. */
    static Shrunk shrinkBytes(byte[] raw) throws IOException {
        if (raw == null || raw.length == 0) throw new IOException("Empty image");
        int orientation = ExifInterface.ORIENTATION_NORMAL;
        try (java.io.ByteArrayInputStream in = new java.io.ByteArrayInputStream(raw)) {
            ExifInterface exif = new ExifInterface(in);
            orientation = exif.getAttributeInt(
                    ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
        } catch (IOException ignored) {
            // Non-EXIF image (e.g. PNG/WebP); proceed with normal orientation.
        }

        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(raw, 0, raw.length, bounds);
        int w = bounds.outWidth;
        int h = bounds.outHeight;
        if (w <= 0 || h <= 0) throw new IOException("Unsupported image");

        int sample = 1;
        while ((w / sample) > MAX_EDGE * 2 || (h / sample) > MAX_EDGE * 2) {
            sample *= 2;
        }
        BitmapFactory.Options decode = new BitmapFactory.Options();
        decode.inSampleSize = sample;
        Bitmap bmp = BitmapFactory.decodeByteArray(raw, 0, raw.length, decode);
        if (bmp == null) throw new IOException("Failed to decode image");

        Bitmap oriented;
        try {
            oriented = applyOrientation(bmp, orientation);
        } catch (OutOfMemoryError oom) {
            bmp.recycle();
            throw new IOException("Out of memory orienting image", oom);
        }
        if (oriented != bmp) bmp.recycle();

        try {
            return shrinkBitmap(oriented);
        } finally {
            oriented.recycle();
        }
    }

    /** Scales, flattens alpha onto white, and compresses a bitmap to JPEG <= MAX_IMAGE_BYTES. Does not recycle {@code src}. */
    static Shrunk shrinkBitmap(Bitmap src) throws IOException {
        int srcW = src.getWidth();
        int srcH = src.getHeight();
        if (srcW <= 0 || srcH <= 0) throw new IOException("Unsupported image");

        float scale = Math.min(1f, (float) MAX_EDGE / Math.max(srcW, srcH));
        for (int pass = 0; pass < MAX_SCALE_PASSES; pass++) {
            int nw = Math.max(1, Math.round(srcW * scale));
            int nh = Math.max(1, Math.round(srcH * scale));
            Bitmap candidate;
            if (src.hasAlpha()) {
                candidate = Bitmap.createBitmap(nw, nh, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(candidate);
                canvas.drawColor(Color.WHITE);
                Bitmap scaled = (nw == srcW && nh == srcH) ? src : Bitmap.createScaledBitmap(src, nw, nh, true);
                canvas.drawBitmap(scaled, 0, 0, null);
                if (scaled != src) scaled.recycle();
            } else if (nw == srcW && nh == srcH) {
                candidate = src;
            } else {
                candidate = Bitmap.createScaledBitmap(src, nw, nh, true);
            }
            try {
                for (int quality : QUALITIES) {
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    candidate.compress(Bitmap.CompressFormat.JPEG, quality, out);
                    byte[] bytes = out.toByteArray();
                    if (bytes.length <= MAX_IMAGE_BYTES) {
                        return new Shrunk(bytes, nw, nh);
                    }
                }
            } finally {
                if (candidate != src) candidate.recycle();
            }
            scale *= 0.7f;
        }
        throw new IOException("Image could not be shrunk under 1 MB");
    }

    private static Bitmap applyOrientation(Bitmap bmp, int orientation) {
        Matrix m = new Matrix();
        switch (orientation) {
            case ExifInterface.ORIENTATION_ROTATE_90:
                m.postRotate(90);
                break;
            case ExifInterface.ORIENTATION_ROTATE_180:
                m.postRotate(180);
                break;
            case ExifInterface.ORIENTATION_ROTATE_270:
                m.postRotate(270);
                break;
            case ExifInterface.ORIENTATION_FLIP_HORIZONTAL:
                m.postScale(-1, 1);
                break;
            case ExifInterface.ORIENTATION_FLIP_VERTICAL:
                m.postScale(1, -1);
                break;
            case ExifInterface.ORIENTATION_TRANSPOSE:
                m.postRotate(90);
                m.postScale(-1, 1);
                break;
            case ExifInterface.ORIENTATION_TRANSVERSE:
                m.postRotate(270);
                m.postScale(-1, 1);
                break;
            default:
                return bmp;
        }
        return Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true);
    }

    /**
     * Decodes a JPEG/PNG byte array downsampled via {@code inSampleSize} so neither edge exceeds
     * {@code maxEdgePx} by more than 2x, dramatically reducing memory and decode time for thumbnails.
     */
    static Bitmap decodeSampled(byte[] bytes, int maxEdgePx) {
        if (bytes == null || bytes.length == 0) return null;
        if (maxEdgePx <= 0) {
            return BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
        }
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
        int w = bounds.outWidth;
        int h = bounds.outHeight;
        int sample = 1;
        if (w > 0 && h > 0) {
            while ((w / (sample * 2)) >= maxEdgePx || (h / (sample * 2)) >= maxEdgePx) {
                sample *= 2;
            }
        }
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sample;
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.length, opts);
    }
}
