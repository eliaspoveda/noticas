package com.grupico.noticas;

import android.content.SharedPreferences;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Checks https://noticas.org/android.json for newer sideloaded APK releases (never enabled in Google Play builds).
 *
 * Normal releases wait for a 7-day cooldown from install/update or the last dismissal so frequent builds don't nag.
 * Releases carrying a {@code majorCode} higher than both the installed and dismissed versions bypass the 7-day wait
 * once, even if subsequent hotfixes were published without {@code --major}.
 */
final class ApkUpdateChecker {
    static final String RELEASE_INDEX_URL = "https://noticas.org/android.json";
    private static final String RELEASE_URL_PREFIX = "https://github.com/eliaspoveda/noticas/releases/download/v";
    static final long COOLDOWN_MS = 7L * 24 * 60 * 60 * 1000;
    static final long CHECK_INTERVAL_MS = 12L * 60 * 60 * 1000;
    private static final long RETRY_GAP_MS = 15L * 60 * 1000;
    private static final int TIMEOUT_MS = 10_000;
    private static final int MAX_RESPONSE_BYTES = 8 * 1024;

    private static final String KEY_SEEN_CODE = "apk_update_seen_code";
    private static final String KEY_BASELINE_MS = "apk_update_baseline_ms";
    private static final String KEY_DISMISSED_CODE = "apk_update_dismissed_code";
    private static final String KEY_LAST_CHECK_MS = "apk_update_last_check_ms";
    private static final String KEY_CACHED_JSON = "apk_update_cached_json";

    static final class Release {
        final String version;
        final int code;
        final String url;
        final int majorCode;

        Release(String version, int code, String url, int majorCode) {
            this.version = version;
            this.code = code;
            this.url = url;
            this.majorCode = majorCode;
        }
    }

    static final class ParseResult {
        static final ParseResult INVALID = new ParseResult(false, null);
        static final ParseResult UP_TO_DATE = new ParseResult(true, null);

        final boolean valid;
        final Release update;

        private ParseResult(boolean valid, Release update) {
            this.valid = valid;
            this.update = update;
        }

        static ParseResult update(Release release) {
            return new ParseResult(true, release);
        }
    }

    private final SharedPreferences prefs;
    private final int installedCode;
    private final AtomicBoolean inFlight = new AtomicBoolean(false);
    private volatile long lastAttemptMs = Long.MIN_VALUE;
    private volatile Release available;

    ApkUpdateChecker(SharedPreferences prefs, int installedCode) {
        this.prefs = prefs;
        this.installedCode = installedCode;
        String cached = prefs.getString(KEY_CACHED_JSON, null);
        this.available = cached != null ? parseRelease(cached, installedCode) : null;
    }

    /** Records the running version so a fresh install or update starts a new 7-day cooldown window. */
    void recordCurrentVersion(long nowMs) {
        int seenCode = prefs.getInt(KEY_SEEN_CODE, 0);
        long baselineMs = prefs.getLong(KEY_BASELINE_MS, 0L);
        if (seenCode != installedCode) {
            SharedPreferences.Editor ed = prefs.edit()
                    .putInt(KEY_SEEN_CODE, installedCode)
                    .putLong(KEY_BASELINE_MS, nowMs)
                    .putInt(KEY_DISMISSED_CODE, 0);
            if (available == null) ed.remove(KEY_CACHED_JSON);
            ed.apply();
        } else if (baselineMs <= 0L || baselineMs > nowMs) {
            prefs.edit().putLong(KEY_BASELINE_MS, nowMs).apply();
        }
    }

    /** Returns the latest known release newer than this app, or null. */
    Release available() {
        return available;
    }

    /** Whether the board notice banner should be shown right now. */
    boolean shouldShowBanner(long nowMs) {
        long baselineMs = prefs.getLong(KEY_BASELINE_MS, 0L);
        int dismissedCode = prefs.getInt(KEY_DISMISSED_CODE, 0);
        return shouldShowBanner(available, installedCode, baselineMs, dismissedCode, nowMs);
    }

    /** Records that the user dismissed or acted on the notice for {@code code}, restarting the 7-day cooldown. */
    void dismiss(int code, long nowMs) {
        int prevDismissed = prefs.getInt(KEY_DISMISSED_CODE, 0);
        prefs.edit()
                .putInt(KEY_DISMISSED_CODE, Math.max(prevDismissed, code))
                .putLong(KEY_BASELINE_MS, nowMs)
                .apply();
    }

    /** Fetches /android.json in the background if at least {@link #CHECK_INTERVAL_MS} has passed since the last check. */
    void checkIfDue(long nowMs, Runnable onUpdated) {
        long lastCheckMs = prefs.getLong(KEY_LAST_CHECK_MS, 0L);
        if (lastCheckMs > 0L && nowMs >= lastCheckMs && nowMs - lastCheckMs < CHECK_INTERVAL_MS) return;
        if (lastAttemptMs != Long.MIN_VALUE && nowMs >= lastAttemptMs && nowMs - lastAttemptMs < RETRY_GAP_MS) return;
        if (!inFlight.compareAndSet(false, true)) return;
        lastAttemptMs = nowMs;
        Thread t = new Thread(() -> {
            try {
                String body = fetchIndex();
                if (body == null) return;
                ParseResult result = parseResponse(body, installedCode);
                // Invalid responses (e.g. captive-portal HTML returning HTTP 200) keep the last known state.
                if (!result.valid) return;
                Release next = result.update;
                Release prev = available;
                available = next;
                SharedPreferences.Editor ed = prefs.edit().putLong(KEY_LAST_CHECK_MS, System.currentTimeMillis());
                if (next != null) ed.putString(KEY_CACHED_JSON, body);
                else ed.remove(KEY_CACHED_JSON);
                ed.apply();
                boolean changed = (prev == null) != (next == null)
                        || (prev != null && next != null && (prev.code != next.code || prev.majorCode != next.majorCode || !Objects.equals(prev.url, next.url)));
                if (changed && onUpdated != null) onUpdated.run();
            } finally {
                inFlight.set(false);
            }
        }, "noticas-apk-update");
        t.setDaemon(true);
        t.start();
    }

    private static String fetchIndex() {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(RELEASE_INDEX_URL).openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(TIMEOUT_MS);
            conn.setReadTimeout(TIMEOUT_MS);
            conn.setUseCaches(false);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Cache-Control", "no-cache");
            if (conn.getResponseCode() != HttpURLConnection.HTTP_OK) return null;
            try (InputStream in = conn.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[1024];
                int total = 0;
                int n;
                while ((n = in.read(buf)) != -1) {
                    total += n;
                    if (total > MAX_RESPONSE_BYTES) return null;
                    out.write(buf, 0, n);
                }
                return out.toString(StandardCharsets.UTF_8.name());
            }
        } catch (Exception ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    /** Computes the Android versionCode for an X.Y.Z version string, or -1 if invalid. */
    static int versionCode(String version) {
        if (version == null) return -1;
        String[] parts = version.split("\\.", -1);
        if (parts.length != 3) return -1;
        int[] nums = new int[3];
        for (int i = 0; i < 3; i++) {
            String p = parts[i];
            if (p.isEmpty() || p.length() > 3) return -1;
            for (int j = 0; j < p.length(); j++) {
                char c = p.charAt(j);
                if (c < '0' || c > '9') return -1;
            }
            nums[i] = Integer.parseInt(p);
        }
        return nums[0] * 1_000_000 + nums[1] * 1_000 + nums[2];
    }

    static String expectedReleaseUrl(String version) {
        return RELEASE_URL_PREFIX + version + "/noticas-" + version + ".apk";
    }

    /**
     * Parses /android.json and distinguishes a valid up-to-date response from malformed/captive-portal payloads.
     */
    static ParseResult parseResponse(String json, int installedCode) {
        if (json == null) return ParseResult.INVALID;
        String trimmed = json.trim();
        if (trimmed.isEmpty()) return ParseResult.INVALID;
        if ("null".equals(trimmed)) return ParseResult.UP_TO_DATE;
        try {
            JSONObject obj = new JSONObject(trimmed);
            String version = obj.optString("version", "");
            int expectedCode = versionCode(version);
            if (expectedCode <= 0) return ParseResult.INVALID;
            int code = obj.optInt("code", -1);
            if (code != expectedCode) return ParseResult.INVALID;
            String url = obj.optString("url", "");
            if (!expectedReleaseUrl(version).equals(url)) return ParseResult.INVALID;
            int majorCode = 0;
            if (obj.has("majorCode") && !obj.isNull("majorCode")) {
                majorCode = obj.optInt("majorCode", -1);
                if (majorCode <= 0 || majorCode > code) return ParseResult.INVALID;
            }
            if (code <= installedCode) return ParseResult.UP_TO_DATE;
            return ParseResult.update(new Release(version, code, url, majorCode));
        } catch (Exception ignored) {
            return ParseResult.INVALID;
        }
    }

    static Release parseRelease(String json, int installedCode) {
        ParseResult res = parseResponse(json, installedCode);
        return res.valid ? res.update : null;
    }

    /** Pure decision function for whether the update banner should be shown. */
    static boolean shouldShowBanner(Release release, int installedCode, long baselineMs, int dismissedCode, long nowMs) {
        if (release == null || release.code <= installedCode || release.code <= dismissedCode) return false;
        if (release.majorCode > Math.max(installedCode, dismissedCode)) return true;
        if (baselineMs <= 0L || nowMs < baselineMs) return false;
        return nowMs - baselineMs >= COOLDOWN_MS;
    }
}
