package com.grupico.noticas;

import android.content.ContentResolver;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.net.Uri;

import androidx.exifinterface.media.ExifInterface;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;

/**
 * Decodes, EXIF-orients, downscales (max 1600px on longest edge), and re-encodes images to JPEG @ 82% quality
 * to match the Web client's image attachment contract while keeping RAM usage bounded.
 */
final class ImageShrinker {
    private static final int MAX_EDGE = 1600;
    private static final int JPEG_QUALITY = 82;

    static final class Shrunk {
        final byte[] jpeg;
        final int width;
        final int height;

        Shrunk(byte[] jpeg, int width, int height) {
            this.jpeg = jpeg;
            this.width = width;
            this.height = height;
        }
    }

    private ImageShrinker() {}

    static Shrunk shrink(ContentResolver resolver, Uri uri) throws IOException {
        int orientation = ExifInterface.ORIENTATION_NORMAL;
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in != null) {
                ExifInterface exif = new ExifInterface(in);
                orientation = exif.getAttributeInt(
                        ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
            }
        } catch (IOException ignored) {
            // Non-EXIF image (e.g. PNG/WebP); proceed with normal orientation.
        }

        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) throw new IOException("Cannot open image stream");
            BitmapFactory.decodeStream(in, null, bounds);
        }
        int w = bounds.outWidth;
        int h = bounds.outHeight;
        if (w <= 0 || h <= 0) throw new IOException("Unsupported image");

        int sample = 1;
        while ((w / sample) > MAX_EDGE * 2 || (h / sample) > MAX_EDGE * 2) {
            sample *= 2;
        }
        BitmapFactory.Options decode = new BitmapFactory.Options();
        decode.inSampleSize = sample;
        Bitmap bmp;
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) throw new IOException("Cannot open image stream");
            bmp = BitmapFactory.decodeStream(in, null, decode);
        }
        if (bmp == null) throw new IOException("Failed to decode image");

        Bitmap oriented = applyOrientation(bmp, orientation);
        if (oriented != bmp) bmp.recycle();

        int maxDim = Math.max(oriented.getWidth(), oriented.getHeight());
        Bitmap finalBmp = oriented;
        if (maxDim > MAX_EDGE) {
            float scale = (float) MAX_EDGE / maxDim;
            int nw = Math.max(1, Math.round(oriented.getWidth() * scale));
            int nh = Math.max(1, Math.round(oriented.getHeight() * scale));
            finalBmp = Bitmap.createScaledBitmap(oriented, nw, nh, true);
            if (finalBmp != oriented) oriented.recycle();
        }

        ByteArrayOutputStream out = new ByteArrayOutputStream();
        finalBmp.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, out);
        int outW = finalBmp.getWidth();
        int outH = finalBmp.getHeight();
        finalBmp.recycle();
        return new Shrunk(out.toByteArray(), outW, outH);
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
