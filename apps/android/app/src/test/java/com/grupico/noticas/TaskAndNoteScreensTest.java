package com.grupico.noticas;

import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

import static com.grupico.noticas.TaskAndNoteScreens.ImageRemoveAction;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

/**
 * Unit tests for Wave 3 editor state & lifecycle safety helpers (#5 Android, #23).
 */
public final class TaskAndNoteScreensTest {

    @Test
    public void bug5_removingLastImageOnImageOnlyNoteWithLiveTextFlushesInsteadOfDeleting() {
        // Image-only note opened (savedTitle="", savedDetails=""), user types live caption, then removes last image.
        ImageRemoveAction actWithTitle = TaskAndNoteScreens.decideNoteAfterImageRemoval(
                0, "Live title typed before save", "", "", "");
        assertEquals(ImageRemoveAction.FLUSH_TEXT_THEN_UPDATE_IMAGES, actWithTitle);

        ImageRemoveAction actWithDetails = TaskAndNoteScreens.decideNoteAfterImageRemoval(
                0, "", "Live details only", "", "");
        assertEquals(ImageRemoveAction.FLUSH_TEXT_THEN_UPDATE_IMAGES, actWithDetails);

        // Truly empty (no remaining images, no saved or live text) -> delete note.
        ImageRemoveAction actEmpty = TaskAndNoteScreens.decideNoteAfterImageRemoval(
                0, "   ", "\n  ", "", "");
        assertEquals(ImageRemoveAction.DELETE_NOTE, actEmpty);

        // User cleared previously saved text and removed last image -> live text is empty -> delete note.
        ImageRemoveAction actClearedAll = TaskAndNoteScreens.decideNoteAfterImageRemoval(
                0, "", "", "Previous title", "");
        assertEquals(ImageRemoveAction.DELETE_NOTE, actClearedAll);

        // Removing one image when another remains and text is unchanged -> update images only.
        ImageRemoveAction actUnchangedWithImage = TaskAndNoteScreens.decideNoteAfterImageRemoval(
                1, "Saved title", "Saved body", "Saved title", "Saved body");
        assertEquals(ImageRemoveAction.UPDATE_IMAGES_ONLY, actUnchangedWithImage);
    }

    @Test
    public void bug23_subtaskEditTrackerUpdatesBaselineAcrossConsecutiveCommitsAndRejectsBlank() {
        TaskAndNoteScreens.SubtaskEditTracker tracker = new TaskAndNoteScreens.SubtaskEditTracker("Initial");
        assertEquals("Initial", tracker.savedTitle());
        assertNull(tracker.tryCommitNonEmpty("  Initial  "));

        assertEquals("Renamed once", tracker.tryCommitNonEmpty("  Renamed once "));
        assertEquals("Renamed once", tracker.savedTitle());

        // Blank edit must return null and leave savedTitle at the latest committed title, not "Initial".
        assertNull(tracker.tryCommitNonEmpty("   "));
        assertEquals("Renamed once", tracker.savedTitle());

        assertEquals("Renamed twice", tracker.tryCommitNonEmpty("Renamed twice"));
        assertEquals("Renamed twice", tracker.savedTitle());
    }

    @Test
    public void bug23_taskAndNoteAutoSaveGuardsPreventDestructiveEmptyWrites() {
        assertEquals("Keep saved title", TaskAndNoteScreens.flushTaskEditTitle("   ", "Keep saved title"));
        assertEquals("New title", TaskAndNoteScreens.flushTaskEditTitle(" New title ", "Keep saved title"));

        assertFalse(TaskAndNoteScreens.shouldAutoSaveNote("   ", " \n "));
        assertTrue(TaskAndNoteScreens.shouldAutoSaveNote("Draft title", ""));
        assertTrue(TaskAndNoteScreens.shouldAutoSaveNote("", "Draft body"));
        assertTrue(TaskAndNoteScreens.EDIT_AUTOSAVE_DEBOUNCE_MS > 0);
    }

    @Test
    public void bug23_drainAndShutdownWaitsForQueuedIoWorkInsteadOfInterruptingMidWrite() throws Exception {
        ExecutorService pool = Executors.newSingleThreadExecutor();
        AtomicInteger completed = new AtomicInteger(0);
        for (int i = 0; i < 3; i++) {
            pool.execute(() -> {
                try {
                    Thread.sleep(25);
                    completed.incrementAndGet();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            });
        }
        boolean drained = MainActivity.drainAndShutdown(pool, 1500L);
        assertTrue(drained);
        assertTrue(pool.isTerminated());
        assertEquals(3, completed.get());
    }

    @Test
    public void drainAndShutdownLeavesQueuedWritesToFinishAfterItsWait() throws Exception {
        ExecutorService pool = Executors.newSingleThreadExecutor();
        AtomicInteger completed = new AtomicInteger(0);
        java.util.concurrent.CountDownLatch slow = new java.util.concurrent.CountDownLatch(1);
        pool.execute(() -> {
            try {
                slow.await();
                completed.incrementAndGet();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        pool.execute(completed::incrementAndGet);
        assertFalse(MainActivity.drainAndShutdown(pool, 20L));
        slow.countDown();
        assertTrue(pool.awaitTermination(5, java.util.concurrent.TimeUnit.SECONDS));
        assertEquals(2, completed.get());
    }

    @Test
    public void remindersFromAnOlderSaveNeverReplaceNewerOnes() {
        assertTrue(Reminders.isNews("[1]", 5));
        assertFalse("the same list again", Reminders.isNews("[1]", 6));
        assertFalse("a late result from an older save", Reminders.isNews("[0]", 5));
        assertTrue(Reminders.isNews("[2]", 7));
    }

    @Test
    public void bug23_manifestHandlesUiModeAndKeyboardWithoutRecreatingActivity() throws Exception {
        Path manifest = Paths.get("src/main/AndroidManifest.xml");
        if (!Files.exists(manifest)) {
            manifest = Paths.get("apps/android/app/src/main/AndroidManifest.xml");
        }
        String xml = new String(Files.readAllBytes(manifest), StandardCharsets.UTF_8);
        assertTrue("Manifest should include uiMode in configChanges", xml.contains("uiMode"));
        assertTrue("Manifest should include keyboard in configChanges", xml.contains("keyboard|"));
    }

    @Test
    public void wave4_buildImageRemoveActionUsesRemoveIdAndCountsLiveSyncedImages() throws Exception {
        org.json.JSONArray imgs = new org.json.JSONArray()
                .put(new org.json.JSONObject().put("id", "img-1").put("key", "k1"))
                .put(new org.json.JSONObject().put("id", "img-2").put("key", "k2"));
        org.json.JSONObject action = TaskAndNoteScreens.buildImageRemoveAction("task-1", imgs, 0);
        assertEquals("task.images", action.getString("type"));
        assertEquals("task-1", action.getString("id"));
        assertEquals("img-1", action.getString("removeId"));
        assertFalse(action.has("images"));

        // Concurrently synced img-sync keeps remaining note image count non-zero even after local removes img-1.
        org.json.JSONObject liveNote = new org.json.JSONObject().put("images", new org.json.JSONArray()
                .put(new org.json.JSONObject().put("id", "img-1"))
                .put(new org.json.JSONObject().put("id", "img-sync")));
        java.util.Set<String> removed = new java.util.HashSet<>();
        removed.add("img-1");
        assertEquals(1, TaskAndNoteScreens.countRemainingNoteImages(liveNote, new org.json.JSONArray(), removed));
    }

    @Test
    public void newTaskTitleUsesFilenameForSingleImageAndCountForMultiple() {
        ImageShrinker.Shrunk receipt = new ImageShrinker.Shrunk(new byte[] { 1 }, 10, 10, "receipt.jpg");
        ImageShrinker.Shrunk dotted = new ImageShrinker.Shrunk(new byte[] { 1 }, 10, 10, "floor.plan.v2.png");
        ImageShrinker.Shrunk camera = new ImageShrinker.Shrunk(new byte[] { 1 }, 10, 10, null);
        ImageShrinker.Shrunk generic = new ImageShrinker.Shrunk(new byte[] { 1 }, 10, 10, "IMG_20261221_161000.jpg");
        ImageShrinker.Shrunk numeric = new ImageShrinker.Shrunk(new byte[] { 1 }, 10, 10, "1000012345.jpg");

        assertEquals("receipt", TaskAndNoteScreens.newTaskTitle("", java.util.Collections.singletonList(receipt)));
        assertEquals("floor.plan.v2", TaskAndNoteScreens.newTaskTitle("  ", java.util.Collections.singletonList(dotted)));
        assertEquals("Custom", TaskAndNoteScreens.newTaskTitle("Custom", java.util.Collections.singletonList(receipt)));
        assertEquals("Image", TaskAndNoteScreens.newTaskTitle("", java.util.Collections.singletonList(camera)));
        assertEquals("Image", TaskAndNoteScreens.newTaskTitle("", java.util.Collections.singletonList(generic)));
        assertEquals("Image", TaskAndNoteScreens.newTaskTitle("", java.util.Collections.singletonList(numeric)));
        assertEquals("2 images", TaskAndNoteScreens.newTaskTitle("", java.util.Arrays.asList(receipt, dotted)));
        assertEquals("3 images", TaskAndNoteScreens.newTaskTitle("", java.util.Arrays.asList(receipt, dotted, camera)));
        assertEquals("Screenshot_2026-12-21", TaskAndNoteScreens.imageTitleFromFile("Screenshot_2026-12-21.png"));
    }

    @Test
    public void canSaveNewItemAcceptsTitleDescriptionOrImage() {
        assertFalse(TaskAndNoteScreens.canSaveNewItem("", "", 0));
        assertFalse(TaskAndNoteScreens.canSaveNewItem("", "  \n ", 0));
        assertTrue(TaskAndNoteScreens.canSaveNewItem("   ", "Details only", 0));
        assertTrue(TaskAndNoteScreens.canSaveNewItem("Buy bread", "", 0));
        assertTrue(TaskAndNoteScreens.canSaveNewItem("", "", 1));
    }

    @Test
    public void promoteDetailsToTitlePromotesFirstLineAndKeepsRest() {
        String[] single = TaskAndNoteScreens.promoteDetailsToTitle("  Buy milk  ");
        assertEquals("Buy milk", single[0]);
        assertEquals("", single[1]);

        String[] multi = TaskAndNoteScreens.promoteDetailsToTitle("First line\nSecond line\nThird line");
        assertEquals("First line", multi[0]);
        assertEquals("Second line\nThird line", multi[1]);
    }

    @Test
    public void normalizeNoteFieldsMovesTitleOnlyIntoDetailsWhenNoImages() {
        String[] demoted = TaskAndNoteScreens.normalizeNoteFields("  Quick note  ", "   ", 0);
        assertEquals("", demoted[0]);
        assertEquals("Quick note", demoted[1]);

        String[] withDetails = TaskAndNoteScreens.normalizeNoteFields("Heading", "Body text", 0);
        assertEquals("Heading", withDetails[0]);
        assertEquals("Body text", withDetails[1]);

        String[] withImage = TaskAndNoteScreens.normalizeNoteFields("Caption", "", 1);
        assertEquals("Caption", withImage[0]);
        assertEquals("", withImage[1]);
    }

    @Test
    public void removingLastImageFromTitleOnlyNoteFlushesToDemoteTitleIntoDetails() {
        // Existing note had savedTitle="Receipt", savedDetails="", and 1 image; removing that image leaves 0 images
        // and unchanged text, so decideNoteAfterImageRemoval must still flush so normalizeNoteFields runs.
        ImageRemoveAction act = TaskAndNoteScreens.decideNoteAfterImageRemoval(
                0, "Receipt", "", "Receipt", "");
        assertEquals(ImageRemoveAction.FLUSH_TEXT_THEN_UPDATE_IMAGES, act);
    }

    @Test
    public void fieldHintsReflectTaskAndNoteModes() throws Exception {
        assertEquals("Task", TaskAndNoteScreens.titleHint(false));
        assertEquals("Add description", TaskAndNoteScreens.detailsHint(false));
        assertEquals("Title", TaskAndNoteScreens.titleHint(true));
        assertEquals("Note", TaskAndNoteScreens.detailsHint(true));
        assertEquals(15, TaskAndNoteScreens.detailsTextSp(false));
        assertEquals(17, TaskAndNoteScreens.detailsTextSp(true));
        assertEquals(24f, TaskAndNoteScreens.detailsLineHeightDp(false), 0.001f);
        assertEquals(26f, TaskAndNoteScreens.detailsLineHeightDp(true), 0.001f);
        assertEquals(10, TaskAndNoteScreens.detailsPadVerticalDp(false));
        assertEquals(9, TaskAndNoteScreens.detailsPadVerticalDp(true));

        Path screens = Paths.get("src/main/java/com/grupico/noticas/TaskAndNoteScreens.java");
        if (!Files.exists(screens)) {
            screens = Paths.get("apps/android/app/src/main/java/com/grupico/noticas/TaskAndNoteScreens.java");
        }
        String src = new String(Files.readAllBytes(screens), StandardCharsets.UTF_8);
        assertEquals(2, countOccurrences(src, "titleInput.setHint(isNote ? italicHint(titleHint(true)) : titleHint(false));"));
        assertEquals(2, countOccurrences(src, "titleInput.setHintTextColor(isNote ? p.subtle : p.muted);"));
        assertEquals(2, countOccurrences(src, "detailsInput.setHint(isNote ? detailsHint(true) : italicHint(detailsHint(false)));"));
        assertEquals(2, countOccurrences(src, "detailsInput.setHintTextColor(isNote ? p.muted : p.subtle);"));
        assertEquals(2, countOccurrences(src, "detailsInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, detailsTextSp(isNote));"));
    }

    private static int countOccurrences(String haystack, String needle) {
        int count = 0;
        int idx = 0;
        while ((idx = haystack.indexOf(needle, idx)) >= 0) {
            count++;
            idx += needle.length();
        }
        return count;
    }

    @Test
    public void imageEditorWiresPageDialogOnBackToRequestCancel() throws Exception {
        Path editor = Paths.get("src/main/java/com/grupico/noticas/ImageEditor.java");
        if (!Files.exists(editor)) {
            editor = Paths.get("apps/android/app/src/main/java/com/grupico/noticas/ImageEditor.java");
        }
        String src = new String(Files.readAllBytes(editor), StandardCharsets.UTF_8);
        assertTrue(
                "ImageEditor must wire PageDialog.onBack so predictive back on Android 13+ triggers discard confirmation",
                src.contains("((UiStyle.PageDialog) d).onBack = requestCancel;"));
    }

    @Test
    public void subtaskPartitionSeparatesActiveAndCompletedPreservingOrder() throws Exception {
        org.json.JSONArray tasks = new org.json.JSONArray()
                .put(new org.json.JSONObject().put("id", "parent").put("title", "Parent").put("done", false))
                .put(new org.json.JSONObject().put("id", "s1").put("parentId", "parent").put("title", "Active 1").put("done", false))
                .put(new org.json.JSONObject().put("id", "s2").put("parentId", "parent").put("title", "Done 1").put("done", true))
                .put(new org.json.JSONObject().put("id", "other").put("parentId", "someone-else").put("title", "Other").put("done", false))
                .put(new org.json.JSONObject().put("id", "s3").put("parentId", "parent").put("title", "Active 2").put("done", false))
                .put(new org.json.JSONObject().put("id", "s4").put("parentId", "parent").put("title", "Done 2").put("done", true));

        TaskAndNoteScreens.SubtaskPartition part = TaskAndNoteScreens.partitionSubtasks(tasks, "parent");
        assertEquals(2, part.active.size());
        assertEquals("s1", part.active.get(0).getString("id"));
        assertEquals("s3", part.active.get(1).getString("id"));
        assertEquals(2, part.completed.size());
        assertEquals("s2", part.completed.get(0).getString("id"));
        assertEquals("s4", part.completed.get(1).getString("id"));

        // Verify TaskAndNoteScreens renders active subtasks → Add subtask (+ nextRow) → completed subtasks,
        // and enables drag handles only for active subtasks.
        Path screens = Paths.get("src/main/java/com/grupico/noticas/TaskAndNoteScreens.java");
        if (!Files.exists(screens)) {
            screens = Paths.get("apps/android/app/src/main/java/com/grupico/noticas/TaskAndNoteScreens.java");
        }
        String src = new String(Files.readAllBytes(screens), StandardCharsets.UTF_8);
        int activeLoop = src.indexOf("for (JSONObject sub : activeSubs)");
        int addRow = src.indexOf("subtasksCol.addView(addSubRow);");
        int nextRow = src.indexOf("subtasksCol.addView(nextRow);");
        int completedLoop = src.indexOf("for (JSONObject sub : completedSubs)");
        assertTrue("active loop must exist", activeLoop > 0);
        assertTrue("addSubRow must follow active subtasks", addRow > activeLoop);
        assertTrue("nextRow must follow addSubRow", nextRow > addRow);
        assertTrue("completed subtasks must follow nextRow", completedLoop > nextRow);
        assertTrue("drag handles must depend only on activeSubs count",
                src.contains("boolean showGrip = reorderable && activeSubs.size() >= 2;"));
    }
}
