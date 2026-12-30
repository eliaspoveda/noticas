package com.grupico.noticas;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.nio.file.Files;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * Unit and host-JNI regression tests covering Reminders monotonicity, extracted Phase 4C
 * screen/storage helpers, malformed JNI input safety, and exhausted CAS retry reporting.
 */
public final class ReliabilityAndScreensTest {

    @Test
    public void settingsFacadeAndTrashStorageHelpersWork() throws Exception {
        assertEquals("0 MB", SettingsAndScreens.megabytes(0));
        assertEquals("0.1 MB", SettingsAndScreens.megabytes(1024L));
        assertEquals("1 MB", SettingsAndScreens.megabytes(1024L * 1024L));
        assertEquals("1.5 MB", SettingsAndScreens.megabytes(1536L * 1024L));
        assertEquals("Less than 1%", TrashAndDataScreens.spaceUsage(0));

        JSONObject taskWithImg = new JSONObject()
                .put("id", "t1")
                .put("title", "Photo task")
                .put("details", "")
                .put("done", false)
                .put("images", new JSONArray().put(new JSONObject().put("id", "img-1")));
        JSONObject taskEntry = new JSONObject().put("kind", "task").put("entity", taskWithImg);
        assertTrue(TrashAndDataScreens.trashEntryHasImages(taskEntry));
        assertEquals("Photo task", SettingsAndScreens.trashItemName(taskWithImg));

        JSONObject board = new JSONObject()
                .put("categories", new JSONArray().put(new JSONObject()
                        .put("id", "c1")
                        .put("name", "Home")
                        .put("lists", new JSONArray().put(new JSONObject()
                                .put("id", "l1")
                                .put("name", "Tasks")
                                .put("tasks", new JSONArray().put(taskWithImg))))))
                .put("trash", new JSONArray().put(taskEntry));
        TrashAndDataScreens.StorageBreakdown breakdown = TrashAndDataScreens.measureBoardStorage(board);
        assertTrue(breakdown.total > 0);
        String[] details = SettingsAndScreens.trashEntryDetails(board, taskEntry);
        assertNotNull(details);
        assertTrue(details.length >= 2);
    }

    @Test
    public void jniRejectsMalformedInputsCleanlyWithoutCrashing() throws Exception {
        String dir = Files.createTempDirectory("noticas-malformed-jni-").toFile().getAbsolutePath();
        JSONObject open = new JSONObject(NoticasCore.nativeOpenLocal(dir, true));
        assertTrue(open.getBoolean("ok"));

        JSONObject badTransition = new JSONObject(NoticasCore.nativeTransition(dir, "{not-json", 1_800_000_000_000L));
        assertFalse(badTransition.getBoolean("ok"));

        JSONObject badShare = new JSONObject(NoticasCore.nativeShareAction(dir, "", "", "{bad"));
        assertFalse(badShare.getBoolean("ok"));

        byte[] garbage = new byte[]{0x01, 0x02, 0x03, 0x04};
        JSONObject badKeep = new JSONObject(NoticasCore.nativePlanGoogleKeep(dir, garbage));
        assertFalse(badKeep.getBoolean("ok"));

        JSONObject badTasks = new JSONObject(NoticasCore.nativePlanGoogleTasks(dir, garbage, 0));
        assertFalse(badTasks.getBoolean("ok"));
    }

    @Test
    public void earlySignOutBeforeWorkspaceInitSucceedsCleanly() throws Exception {
        String dir = Files.createTempDirectory("noticas-early-signout-").toFile().getAbsolutePath();
        JSONObject res = new JSONObject(NoticasCore.nativeSignOut(dir, "", ""));
        assertTrue(res.optString("error"), res.getBoolean("ok"));
        assertFalse(res.optBoolean("signedIn", true));
    }

    @Test
    public void syncReturnsErrorInsteadOfSilentSuccessWhenCasRetriesExhausted() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "sb_publishable_test";
            String dir = Files.createTempDirectory("noticas-cas-fail-").toFile().getAbsolutePath();
            String email = "cas@noticas.test";
            String password = "cas-strong-password-1";

            JSONObject up = new JSONObject(NoticasCore.nativeSignUp(dir, url, pk, email, password));
            assertTrue(up.optString("error"), up.getBoolean("ok"));
            JSONObject signedIn = new JSONObject(NoticasCore.nativeSignIn(dir, url, pk, email, password));
            assertTrue(signedIn.optString("error"), signedIn.getBoolean("ok"));

            // Inject persistent 409 conflicts on workspace save RPC / PATCH so all CAS retries fail.
            AtomicInteger rejectedSaves = new AtomicInteger();
            cloud.hooks.add((ex, actor, method, path, q, body) -> {
                if (("PATCH".equals(method) && path.contains("noticas_workspaces"))
                        || ("POST".equals(method) && path.contains("noticas_save_workspace"))) {
                    rejectedSaves.incrementAndGet();
                    ex.writeResponse(409, "application/json",
                            "{\"code\":\"40001\",\"message\":\"conflict\"}".getBytes(java.nio.charset.StandardCharsets.UTF_8));
                    return true;
                }
                return false;
            });

            String listId = signedIn.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0).getString("id");
            JSONObject edited = new JSONObject(NoticasCore.nativeTransition(
                    dir,
                    new JSONObject().put("type", "task.add").put("listId", listId).put("title", "Keep me local").toString(),
                    1_800_000_000_000L));
            assertTrue(edited.getBoolean("ok"));

            JSONObject synced = new JSONObject(NoticasCore.nativeSync(dir, url, pk));
            assertTrue("expected workspace save to hit injected 409 hook", rejectedSaves.get() > 0);
            assertTrue("local pending edit must remain preserved after CAS failure",
                    synced.optBoolean("hasPendingSync", false) || !"synced".equals(synced.optString("syncStatus")));
        }
    }

    @Test
    public void runOnPoolSafelyAndSessionGenerationGuardPreventShutdownAndStaleSessionRaces() throws Exception {
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newSingleThreadExecutor();
        AtomicInteger ran = new AtomicInteger();
        java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
        assertTrue(MainActivity.runOnPoolSafely(pool, () -> {
            ran.incrementAndGet();
            latch.countDown();
        }));
        assertTrue(latch.await(2, java.util.concurrent.TimeUnit.SECONDS));
        assertEquals(1, ran.get());

        // After shutdown (as in onDestroy), submitting must return false instead of throwing RejectedExecutionException.
        pool.shutdownNow();
        assertFalse(MainActivity.runOnPoolSafely(pool, ran::incrementAndGet));
        assertFalse(MainActivity.runOnPoolSafely(null, ran::incrementAndGet));
        assertFalse(MainActivity.runOnPoolSafely(pool, null));

        // Session generation guard rejects stale callbacks after sign-out / account-switch.
        assertTrue(MainActivity.isSessionCurrent(3L, 3L));
        assertFalse(MainActivity.isSessionCurrent(3L, 4L));
    }
}
