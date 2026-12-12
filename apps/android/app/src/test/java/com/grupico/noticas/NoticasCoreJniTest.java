package com.grupico.noticas;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.io.File;
import java.nio.file.Files;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * Live host-JVM JNI integration tests exercising `libnoticas_core.so` directly through `NoticasCore`.
 */
public final class NoticasCoreJniTest {
    private static File tempDir() throws Exception {
        return Files.createTempDirectory("noticas-jni-test-").toFile();
    }

    @Test
    public void demoWorkspaceTransitionsSearchShareAndBackupsWorkOverJni() throws Exception {
        File dir = tempDir();
        String path = dir.getAbsolutePath();
        long now = 1_800_000_000_000L;

        // 1. Open demo workspace
        JSONObject opened = new JSONObject(NoticasCore.nativeOpenLocal(path, true));
        assertTrue(opened.getBoolean("ok"));
        JSONObject board = opened.getJSONObject("board");
        JSONArray cats = board.getJSONArray("categories");
        assertTrue(cats.length() >= 3);
        String listId = cats.getJSONObject(0).getJSONArray("lists").getJSONObject(0).getString("id");

        // 2. Add task with emoji (verifies lossless UTF-16 JNI round-trip)
        JSONObject added = new JSONObject(NoticasCore.nativeTransition(
                path,
                new JSONObject()
                        .put("type", "task.add")
                        .put("listId", listId)
                        .put("id", "jni-task-1")
                        .put("title", "Launch native Android 🚀")
                        .put("details", "Zero WebView overhead")
                        .put("reminder", new JSONObject().put("date", "2031-06-15").put("time", "09:30"))
                        .toString(),
                now));
        assertTrue(added.getBoolean("ok"));
        assertTrue(added.getJSONArray("pendingReminders").length() >= 1);

        // 3. Search finds the new task
        JSONObject search = new JSONObject(NoticasCore.nativeSearch(path, "WebView"));
        assertTrue(search.getBoolean("ok"));
        assertEquals(1, search.getJSONArray("results").length());
        assertEquals("Launch native Android 🚀", search.getJSONArray("results").getJSONObject(0).getString("title"));

        // 4. Attach encrypted image and decrypt it back via JNI
        byte[] fakeJpeg = new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, 1, 2, 3, 4, 5};
        JSONObject withImg = new JSONObject(NoticasCore.nativeAttachImage(
                path, "", "", "jni-task-1", fakeJpeg, 800, 600, now + 1000));
        assertTrue(withImg.getBoolean("ok"));
        JSONObject ref = withImg.getJSONObject("board")
                .getJSONArray("categories").getJSONObject(0)
                .getJSONArray("lists").getJSONObject(0)
                .getJSONArray("tasks").getJSONObject(0)
                .getJSONArray("images").getJSONObject(0);
        byte[] decrypted = NoticasCore.nativeLoadImage(path, "", "", "", ref.toString());
        assertArrayEquals(fakeJpeg, decrypted);

        // 5. Reminder notification action ("done") mutates persisted workspace directly
        JSONObject doneRes = new JSONObject(NoticasCore.nativeApplyReminderAction(path, "done", "jni-task-1", now + 2000));
        assertTrue(doneRes.getBoolean("ok"));
        assertTrue(doneRes.getJSONObject("board")
                .getJSONArray("categories").getJSONObject(0)
                .getJSONArray("lists").getJSONObject(0)
                .getJSONArray("tasks").getJSONObject(0)
                .getBoolean("done"));

        // 6. Incoming share ingestion
        JSONObject shared = new JSONObject(NoticasCore.nativeIngestShare(
                path, listId, "Shared Article", "https://noticas.org", "[]", now + 3000));
        assertTrue(shared.getBoolean("ok"));
        JSONObject searchShared = new JSONObject(NoticasCore.nativeSearch(path, "Shared Article"));
        assertEquals(1, searchShared.getJSONArray("results").length());

        // 7. Export .zip backup & import into a fresh directory
        byte[] zipBytes = NoticasCore.nativeExportBackup(path, "", "", "backup");
        assertTrue(zipBytes.length > 100);
        File dir2 = tempDir();
        JSONObject restored = new JSONObject(NoticasCore.nativeImportBackup(dir2.getAbsolutePath(), zipBytes));
        assertTrue(restored.getBoolean("ok"));
        JSONObject searchRestored = new JSONObject(NoticasCore.nativeSearch(dir2.getAbsolutePath(), "WebView"));
        assertEquals(1, searchRestored.getJSONArray("results").length());

        // 8. Personal mode starts logged out when no account exists
        File dir3 = tempDir();
        JSONObject loggedOut = new JSONObject(NoticasCore.nativeOpenLocal(dir3.getAbsolutePath(), false));
        assertTrue(loggedOut.getBoolean("ok"));
        assertFalse(loggedOut.getBoolean("signedIn"));
    }
}
