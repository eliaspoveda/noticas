package com.grupico.noticas;

import android.graphics.Bitmap;
import android.os.Handler;
import android.util.LruCache;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.function.Consumer;

/**
 * Unified image fetch pool, decode pool, raw-byte cache, and decoded-bitmap cache shared across
 * {@link MainActivity}, {@link BoardAdapter}, and {@link TaskAndNoteScreens}.
 */
final class ImageRepository {

    private static final long FAILED_RETRY_MS = 30_000L;

    // Shared bounded decode pool used by board cards and task/note screens.
    private static final ExecutorService decodePool = Executors.newFixedThreadPool(2, r -> {
        Thread t = new Thread(r, "noticas-img-decode");
        t.setDaemon(true);
        return t;
    });

    private static final LruCache<String, Bitmap> sharedBitmaps = new LruCache<String, Bitmap>(
            Math.max(4 * 1024 * 1024, Math.min(16 * 1024 * 1024, (int) (Runtime.getRuntime().maxMemory() / 12)))) {
        @Override
        protected int sizeOf(String key, Bitmap value) {
            return value == null ? 0 : value.getAllocationByteCount();
        }
    };

    static void runDecode(Runnable task) {
        decodePool.execute(task);
    }

    static Bitmap getBitmap(String key) {
        return sharedBitmaps.get(key);
    }

    static void putBitmap(String key, Bitmap bitmap) {
        if (key != null && bitmap != null) {
            sharedBitmaps.put(key, bitmap);
        }
    }

    static void clearBitmaps() {
        sharedBitmaps.evictAll();
    }

    private final Handler mainHandler;
    private final ExecutorService fetchPool = Executors.newFixedThreadPool(2, r -> {
        Thread t = new Thread(r, "noticas-img-io");
        t.setDaemon(true);
        return t;
    });
    private final LruCache<String, byte[]> imageBytes = new LruCache<String, byte[]>(24 * 1024 * 1024) {
        @Override
        protected int sizeOf(String key, byte[] value) {
            return value.length;
        }
    };
    private final Map<String, Long> imageFailedAt = new HashMap<>();
    private final Map<String, List<Consumer<byte[]>>> imageInFlight = new HashMap<>();

    ImageRepository(Handler mainHandler) {
        this.mainHandler = mainHandler;
    }

    void putBytes(String id, byte[] bytes) {
        if (id != null && !id.isEmpty() && bytes != null) {
            imageBytes.put(id, bytes);
        }
    }

    void trimBytesHalf() {
        imageBytes.trimToSize(imageBytes.maxSize() / 2);
    }

    void clearBytes() {
        imageBytes.evictAll();
    }

    void clearAll() {
        imageBytes.evictAll();
        imageFailedAt.clear();
        sharedBitmaps.evictAll();
    }

    void shutdown() {
        fetchPool.shutdownNow();
    }

    void loadImageAsync(String storageDir, String supabaseUrl, String pubKey,
                        String listSharedId, JSONObject imageRef, Consumer<byte[]> onLoaded) {
        String id = imageRef.optString("id");
        byte[] cached = id.isEmpty() ? null : imageBytes.get(id);
        if (cached != null) {
            onLoaded.accept(cached);
            return;
        }
        Long failed = imageFailedAt.get(id);
        if (failed != null && System.currentTimeMillis() - failed < FAILED_RETRY_MS) {
            onLoaded.accept(null);
            return;
        }
        final String flightKey = listSharedId + ":" + id;
        if (!id.isEmpty()) {
            List<Consumer<byte[]>> waiters = imageInFlight.get(flightKey);
            if (waiters != null) {
                waiters.add(onLoaded);
                return;
            }
            List<Consumer<byte[]>> list = new ArrayList<>(2);
            list.add(onLoaded);
            imageInFlight.put(flightKey, list);
        }
        final String refJson = imageRef.toString();
        boolean started = true;
        try {
            fetchPool.execute(() -> {
                byte[] bytes = NoticasCore.nativeLoadImage(storageDir, supabaseUrl, pubKey, listSharedId, refJson);
                mainHandler.post(() -> {
                    if (!id.isEmpty()) {
                        if (bytes != null && bytes.length > 0) {
                            imageBytes.put(id, bytes);
                            imageFailedAt.remove(id);
                        } else {
                            imageFailedAt.put(id, System.currentTimeMillis());
                        }
                        List<Consumer<byte[]>> waiters = imageInFlight.remove(flightKey);
                        if (waiters != null) {
                            for (Consumer<byte[]> cb : waiters) cb.accept(bytes);
                        }
                    } else {
                        onLoaded.accept(bytes);
                    }
                });
            });
        } catch (RejectedExecutionException ignored) {
            started = false;
        }
        if (!started && !id.isEmpty()) {
            synchronized (imageInFlight) {
                imageInFlight.remove(flightKey);
            }
        }
    }
}
