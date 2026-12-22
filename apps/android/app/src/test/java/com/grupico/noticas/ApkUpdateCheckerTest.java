package com.grupico.noticas;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public class ApkUpdateCheckerTest {
    private static final long DAY_MS = 24L * 60 * 60 * 1000;
    private static final int INSTALLED = 1_016_002; // 1.16.2

    private static String releaseJson(String version, int code, String url, Integer majorCode) {
        StringBuilder sb = new StringBuilder();
        sb.append("{\"version\":\"").append(version)
                .append("\",\"code\":").append(code)
                .append(",\"url\":\"").append(url).append("\"");
        if (majorCode != null) sb.append(",\"majorCode\":").append(majorCode);
        sb.append("}");
        return sb.toString();
    }

    @Test
    public void versionCodeMatchesSemverFormula() {
        assertEquals(1_016_002, ApkUpdateChecker.versionCode("1.16.2"));
        assertEquals(999_999_999, ApkUpdateChecker.versionCode("999.999.999"));
        assertEquals(-1, ApkUpdateChecker.versionCode(null));
        assertEquals(-1, ApkUpdateChecker.versionCode("1.16"));
        assertEquals(-1, ApkUpdateChecker.versionCode("1.16.2.0"));
        assertEquals(-1, ApkUpdateChecker.versionCode("1.1000.0"));
        assertEquals(-1, ApkUpdateChecker.versionCode("v1.16.2"));
    }

    @Test
    public void parseResponseDistinguishesUpToDateFromCaptivePortalOrInvalid() {
        String url = ApkUpdateChecker.expectedReleaseUrl("1.17.0");
        ApkUpdateChecker.ParseResult normal = ApkUpdateChecker.parseResponse(
                releaseJson("1.17.0", 1_017_000, url, null), INSTALLED);
        assertTrue(normal.valid);
        assertNotNull(normal.update);
        assertEquals("1.17.0", normal.update.version);
        assertEquals(1_017_000, normal.update.code);
        assertEquals(url, normal.update.url);
        assertEquals(0, normal.update.majorCode);

        ApkUpdateChecker.ParseResult major = ApkUpdateChecker.parseResponse(
                releaseJson("1.17.0", 1_017_000, url, 1_017_000), INSTALLED);
        assertTrue(major.valid);
        assertNotNull(major.update);
        assertEquals(1_017_000, major.update.majorCode);

        // Same or older version is valid, just up to date.
        ApkUpdateChecker.ParseResult same = ApkUpdateChecker.parseResponse(
                releaseJson("1.16.2", INSTALLED, ApkUpdateChecker.expectedReleaseUrl("1.16.2"), INSTALLED), INSTALLED);
        assertTrue(same.valid);
        assertNull(same.update);

        ApkUpdateChecker.ParseResult noRelease = ApkUpdateChecker.parseResponse("null", INSTALLED);
        assertTrue(noRelease.valid);
        assertNull(noRelease.update);

        // Captive portal HTML, malformed JSON, mismatched code/url, or out-of-range majorCode are invalid.
        assertFalse(ApkUpdateChecker.parseResponse("<html><body>Sign in to Wi-Fi</body></html>", INSTALLED).valid);
        assertFalse(ApkUpdateChecker.parseResponse("", INSTALLED).valid);
        assertFalse(ApkUpdateChecker.parseResponse(releaseJson("1.17.0", 1_017_001, url, null), INSTALLED).valid);
        assertFalse(ApkUpdateChecker.parseResponse(
                releaseJson("1.17.0", 1_017_000, "https://example.com/noticas.apk", null), INSTALLED).valid);
        assertFalse(ApkUpdateChecker.parseResponse(releaseJson("1.17.0", 1_017_000, url, 1_017_001), INSTALLED).valid);
        assertFalse(ApkUpdateChecker.parseResponse(releaseJson("1.17.0", 1_017_000, url, 0), INSTALLED).valid);
    }

    @Test
    public void normalReleaseWaitsForSevenDayCooldown() {
        ApkUpdateChecker.Release next = new ApkUpdateChecker.Release(
                "1.16.3", 1_016_003, ApkUpdateChecker.expectedReleaseUrl("1.16.3"), 0);
        long day0 = 1_700_000_000_000L;

        // Day 0 and Day 3: still within the 7-day cooldown.
        assertFalse(ApkUpdateChecker.shouldShowBanner(next, INSTALLED, day0, 0, day0));
        assertFalse(ApkUpdateChecker.shouldShowBanner(next, INSTALLED, day0, 0, day0 + 3 * DAY_MS));
        assertFalse(ApkUpdateChecker.shouldShowBanner(next, INSTALLED, day0, 0, day0 + 7 * DAY_MS - 1));

        // Day 7: cooldown elapsed -> show banner.
        assertTrue(ApkUpdateChecker.shouldShowBanner(next, INSTALLED, day0, 0, day0 + 7 * DAY_MS));

        // Dismissed at Day 7: same release stays hidden even a week later.
        assertFalse(ApkUpdateChecker.shouldShowBanner(next, INSTALLED, day0 + 7 * DAY_MS, 1_016_003, day0 + 14 * DAY_MS));

        // A newer release published after dismissal waits another 7 days from dismissal.
        ApkUpdateChecker.Release newer = new ApkUpdateChecker.Release(
                "1.16.4", 1_016_004, ApkUpdateChecker.expectedReleaseUrl("1.16.4"), 0);
        assertFalse(ApkUpdateChecker.shouldShowBanner(newer, INSTALLED, day0 + 7 * DAY_MS, 1_016_003, day0 + 10 * DAY_MS));
        assertTrue(ApkUpdateChecker.shouldShowBanner(newer, INSTALLED, day0 + 7 * DAY_MS, 1_016_003, day0 + 14 * DAY_MS));

        // Clock moving backwards does not falsely trigger the banner.
        assertFalse(ApkUpdateChecker.shouldShowBanner(next, INSTALLED, day0, 0, day0 - DAY_MS));
    }

    @Test
    public void majorCodeSurvivesSubsequentHotfixesAndTriggersOnce() {
        long day0 = 1_700_000_000_000L;
        // 2.0.0 was --major; 2.0.1 is a normal hotfix carrying majorCode = 2_000_000.
        ApkUpdateChecker.Release hotfixAfterMajor = new ApkUpdateChecker.Release(
                "2.0.1", 2_000_001, ApkUpdateChecker.expectedReleaseUrl("2.0.1"), 2_000_000);

        // User on 1.16.2 is notified immediately even on Day 0.
        assertTrue(ApkUpdateChecker.shouldShowBanner(hotfixAfterMajor, INSTALLED, day0, 0, day0));

        // Once dismissed for 2.0.1 (or if user already dismissed 2.0.0), it stops bypassing the cooldown.
        assertFalse(ApkUpdateChecker.shouldShowBanner(hotfixAfterMajor, INSTALLED, day0, 2_000_001, day0 + 10 * DAY_MS));
        assertFalse(ApkUpdateChecker.shouldShowBanner(hotfixAfterMajor, INSTALLED, day0, 2_000_000, day0 + 2 * DAY_MS));
        assertTrue(ApkUpdateChecker.shouldShowBanner(hotfixAfterMajor, INSTALLED, day0, 2_000_000, day0 + 7 * DAY_MS));

        // User already on 2.0.0 treats 2.0.1 as a normal release (waits 7 days).
        assertFalse(ApkUpdateChecker.shouldShowBanner(hotfixAfterMajor, 2_000_000, day0, 0, day0 + 2 * DAY_MS));
        assertTrue(ApkUpdateChecker.shouldShowBanner(hotfixAfterMajor, 2_000_000, day0, 0, day0 + 7 * DAY_MS));
    }
}
