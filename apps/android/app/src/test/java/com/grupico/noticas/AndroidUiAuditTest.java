package com.grupico.noticas;

import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;

import static org.junit.Assert.assertEquals;

/**
 * Regression tests for the Android Java UI lifecycle, state, tablet parity, and edge-case audit.
 */
public final class AndroidUiAuditTest {

    static String readJavaSource(String fileName) throws Exception {
        Path p = Paths.get("src/main/java/com/grupico/noticas/" + fileName);
        if (!Files.exists(p)) {
            p = Paths.get("apps/android/app/src/main/java/com/grupico/noticas/" + fileName);
        }
        return new String(Files.readAllBytes(p), StandardCharsets.UTF_8);
    }

    @Test
    public void workspaceRestoredToastOnlyFiresAfterRecoveryRestore() throws Exception {
        String src = readJavaSource("TrashAndDataScreens.java");
        int count = 0;
        int idx = 0;
        String needle = "notice(\"Workspace restored.\")";
        while ((idx = src.indexOf(needle, idx)) >= 0) {
            count++;
            idx += needle.length();
        }
        assertEquals(
                "Only buildRestoreRecoveryPage should show the 'Workspace restored.' toast",
                1, count);
    }

    @Test
    public void settingsPanelRefDoesNotCollideWithToastStackTagAndBlocksBackWhileBusy() throws Exception {
        String settings = readJavaSource("SettingsAndScreens.java");
        org.junit.Assert.assertFalse(
                "Settings panel must not store itself in container.setTag(panel), which ToastStack overwrites",
                settings.contains("container.setTag(panel)"));
        org.junit.Assert.assertTrue(
                "Settings onBackPressed must block hardware/gesture Back while an AccountForm request is in flight",
                settings.contains("if (busyDialogs.contains(this)) return;"));

        String account = readJavaSource("AccountSettingsScreens.java");
        org.junit.Assert.assertTrue(
                "AccountForm.run must ignore callbacks after the dialog is dismissed or page is detached",
                account.contains("if ((dlg != null && !dlg.isShowing()) || !shell.isAttachedToWindow()) return;"));
    }

    @Test
    public void cancelManagerDragClearsReferenceEvenWhenHandlerDoesNotClearIt() {
        java.util.concurrent.atomic.AtomicInteger ran = new java.util.concurrent.atomic.AtomicInteger();
        SettingsAndScreens.cancelManagerDrag = ran::incrementAndGet;
        org.junit.Assert.assertTrue(SettingsAndScreens.cancelManagerDrag());
        org.junit.Assert.assertEquals(1, ran.get());
        org.junit.Assert.assertNull(SettingsAndScreens.cancelManagerDrag);
        org.junit.Assert.assertFalse(SettingsAndScreens.cancelManagerDrag());
    }

    @Test
    public void managerReorderUsesLiveAdapterPositionAndSafeAnimatedDismiss() throws Exception {
        String mgr = readJavaSource("CategoryAndListManagerScreens.java");
        org.junit.Assert.assertTrue(
                "Category/list accessibility reorder must read holder.getAdapterPosition()",
                mgr.contains("int cur = holder.getAdapterPosition();"));
        org.junit.Assert.assertTrue(
                "Slide-up manager open animation must bail if already closing",
                mgr.contains("if (leaving[0] || !dlg.isShowing()) return;"));
        String settings = readJavaSource("SettingsAndScreens.java");
        org.junit.Assert.assertTrue(
                "Settings dismiss must dismiss synchronously when host Activity is finishing or destroyed",
                settings.contains("if (isActivityEnding(ctx))"));
    }

    @Test
    public void uiStyleTracksAllShownDialogsAndMainActivityCleansUpOnDestroyAndSignOut() throws Exception {
        String ui = readJavaSource("UiStyle.java");
        org.junit.Assert.assertTrue(
                "UiStyle.show must guard against showing dialogs on a finishing/destroyed Activity",
                ui.contains("if (host != null && (host.isFinishing() || host.isDestroyed())) return;"));
        org.junit.Assert.assertTrue(
                "UiStyle must provide dismissAllDialogsFor(Activity) to prevent WindowLeaked",
                ui.contains("static void dismissAllDialogsFor(android.app.Activity activity)"));

        String welcome = readJavaSource("WelcomeScreen.java");
        org.junit.Assert.assertFalse(
                "WelcomeScreen must show its dialog through UiStyle.show so it is tracked for teardown",
                welcome.contains("dlg.show();"));

        String main = readJavaSource("MainActivity.java");
        org.junit.Assert.assertTrue(
                "MainActivity.onDestroy must stop boardGlide and cancel active carry drag",
                main.contains("stopBoardGlide();") && main.contains("if (carry != null) finishCarry(true);"));
        org.junit.Assert.assertTrue(
                "MainActivity must dismiss all tracked dialogs in onDestroy and sign-out",
                main.contains("UiStyle.dismissAllDialogsFor(this);"));
        org.junit.Assert.assertTrue(
                "MainActivity sign-out must cancel pending flushToggles and clear heldToggles",
                main.contains("mainHandler.removeCallbacks(flushToggles);"));
    }

    @Test
    public void allTaskIdsHandlesNullAndCorruptBoardEntriesWithoutNpe() throws Exception {
        org.json.JSONObject corrupt = new org.json.JSONObject()
                .put("categories", new org.json.JSONArray()
                        .put(org.json.JSONObject.NULL)
                        .put(new org.json.JSONObject().put("lists", new org.json.JSONArray()
                                .put(org.json.JSONObject.NULL)
                                .put(new org.json.JSONObject().put("tasks", new org.json.JSONArray()
                                        .put(org.json.JSONObject.NULL)
                                        .put(new org.json.JSONObject().put("id", "t-1")))))));
        java.util.Set<String> ids = MainActivity.allTaskIds(corrupt);
        assertEquals(1, ids.size());
        org.junit.Assert.assertTrue(ids.contains("t-1"));
        org.junit.Assert.assertTrue(MainActivity.allTaskIds(null).isEmpty());
    }

    @Test
    public void mainActivityRoutesIoWorkThroughRunIoAndGuardsNullCoreResults() throws Exception {
        String main = readJavaSource("MainActivity.java");
        int rawIoCount = 0;
        int idx = 0;
        while ((idx = main.indexOf("ioPool.execute(", idx)) >= 0) {
            rawIoCount++;
            idx += "ioPool.execute(".length();
        }
        // Only runIo() itself and drainAndShutdown's probe should call ioPool.execute directly.
        assertEquals("All MainActivity IO submissions must go through runIo()", 2, rawIoCount);
        org.junit.Assert.assertTrue(
                "openTaskById must guard against stacking duplicate dialogs for the same task",
                main.contains("UiStyle.openPageOf(taskId) != null"));
        org.junit.Assert.assertTrue(
                "applyImport must null-check obj before obj.optBoolean(\"ok\")",
                main.contains("if (obj != null && obj.optBoolean(\"ok\") && confirmation != null && toasts != null)"));
    }

    @Test
    public void imageEditorCropBoundsStayWithinSmallBitmapEdges() {
        // Previously width=10, left=0.95f rounded x to 10 == width and w to 1, crashing Bitmap.createBitmap.
        int[] edge = ImageEditor.computeCropBounds(10, 10, 0.95f, 0.95f, 1.0f, 1.0f);
        assertEquals(9, edge[0]);
        assertEquals(9, edge[1]);
        assertEquals(1, edge[2]);
        assertEquals(1, edge[3]);
        org.junit.Assert.assertTrue(edge[0] + edge[2] <= 10);
        org.junit.Assert.assertTrue(edge[1] + edge[3] <= 10);

        int[] tiny = ImageEditor.computeCropBounds(1, 1, 0.99f, 0.99f, 1.0f, 1.0f);
        assertEquals(0, tiny[0]);
        assertEquals(0, tiny[1]);
        assertEquals(1, tiny[2]);
        assertEquals(1, tiny[3]);
    }

    @Test
    public void searchScreenAndWelcomeScreenGuardStaleResultsEnterDoubleOpenAndNestedDialogs() throws Exception {
        String search = readJavaSource("SearchScreen.java");
        org.junit.Assert.assertTrue(
                "SearchScreen must guard open against double-triggering via closing[0]",
                search.contains("if (closing[0]) return;\n            closing[0] = true;"));
        org.junit.Assert.assertTrue(
                "SearchScreen must filter hardware Enter ACTION_DOWN so Enter opens only once",
                search.contains("if (ev != null && ev.getAction() != android.view.KeyEvent.ACTION_UP) return true;"));
        org.junit.Assert.assertTrue(
                "SearchScreen must guard searchPool.execute against shutdown/closing",
                search.contains("if (closing[0] || !dlg.isShowing() || searchPool.isShutdown()) return;"));

        String welcome = readJavaSource("WelcomeScreen.java");
        org.junit.Assert.assertTrue(
                "WelcomeScreen.go must end any running theme reveal overlay",
                welcome.contains("SettingsAndScreens.endRunningReveal();"));
        org.junit.Assert.assertTrue(
                "WelcomeScreen.Page.onMeasure must clamp room >= 0 so LayoutParams.height never goes negative",
                welcome.contains("int room = Math.max(0, height - top - actions.getMeasuredHeight());"));
        org.junit.Assert.assertTrue(
                "WelcomeScreen must track and dismiss nested Google import dialogs",
                welcome.contains("if (activeImportDialog != null && activeImportDialog.isShowing())"));
    }

    @Test
    public void optNonEmptyTreatsJsonNullAndFalseAsEmpty() throws Exception {
        org.json.JSONObject obj = new org.json.JSONObject()
                .put("nullField", org.json.JSONObject.NULL)
                .put("falseField", false)
                .put("trueField", true)
                .put("strField", "loading");
        assertEquals("", BoardAdapter.optNonEmpty(obj, "nullField"));
        assertEquals("", BoardAdapter.optNonEmpty(obj, "falseField"));
        assertEquals("", BoardAdapter.optNonEmpty(obj, "missing"));
        assertEquals("", BoardAdapter.optNonEmpty(null, "strField"));
        assertEquals("true", BoardAdapter.optNonEmpty(obj, "trueField"));
        assertEquals("loading", BoardAdapter.optNonEmpty(obj, "strField"));
    }

    @Test
    public void boardAdapterAndListTabBarGuardRecycleDragAndJumpPending() throws Exception {
        String board = readJavaSource("BoardAdapter.java");
        org.junit.Assert.assertTrue(
                "BoardAdapter must defer rebuild() while an ItemTouchHelper drag is active",
                board.contains("if (dragging) {\n                pendingRebuild = true;"));
        org.junit.Assert.assertTrue(
                "BoardAdapter posted highlight runnables must verify boundTaskId and attachment",
                board.contains("if (!row.taskId.equals(h.boundTaskId) || !slice.isAttachedToWindow()) return;"));
        org.junit.Assert.assertTrue(
                "BoardAdapter must track and cancel sync-cue overlays and checkbox pop animators on recycle",
                board.contains("cancelSyncCue(h.boundRowView);") && board.contains("cancelPop(((TaskRowHolder) h).cb);"));

        String tabs = readJavaSource("ListTabBarView.java");
        org.junit.Assert.assertTrue(
                "ListTabBarView.jumpTo must clear jumpPending even if tabs were emptied before onPreDraw",
                tabs.contains("if (!jumpPending) return;\n            jumpPending = false;\n            if (activeIndex >= tabViews.size()) return;"));
    }

    @Test
    public void trashEntryDetailsAndCountCompletedHandleNullAndCorruptJson() throws Exception {
        String[] nullBoard = TrashAndDataScreens.trashEntryDetails(null, new org.json.JSONObject().put("kind", "task"));
        assertEquals(5, nullBoard.length);
        String[] nullEntry = TrashAndDataScreens.trashEntryDetails(new org.json.JSONObject(), null);
        assertEquals(5, nullEntry.length);

        org.json.JSONObject corruptBoard = new org.json.JSONObject()
                .put("categories", new org.json.JSONArray()
                        .put(org.json.JSONObject.NULL)
                        .put(new org.json.JSONObject().put("lists", new org.json.JSONArray()
                                .put(org.json.JSONObject.NULL)
                                .put(new org.json.JSONObject().put("tasks", new org.json.JSONArray()
                                        .put(org.json.JSONObject.NULL)
                                        .put(new org.json.JSONObject().put("done", true)))))));
        assertEquals(1, TrashAndDataScreens.countCompleted(corruptBoard));
        assertEquals(0, TrashAndDataScreens.countCompleted(null));
    }

    @Test
    public void sharingAndConflictDialogsGuardDoubleTapAndDismissedCallbacks() throws Exception {
        String share = readJavaSource("ShareListDialog.java");
        org.junit.Assert.assertTrue(
                "ShareListDialog.confirmRemove must guard against re-entrant removals",
                share.contains("if (removing) return;"));
        org.junit.Assert.assertTrue(
                "ShareListDialog must not dispatch invite if dismissed while account_set_name was in flight",
                share.contains("if (!dialog.isShowing()) {\n                        busy = false;\n                        return;\n                    }"));

        String conflict = readJavaSource("SyncConflictDialog.java");
        org.junit.Assert.assertTrue(
                "SyncConflictDialog must guard action buttons with a busy flag",
                conflict.contains("private boolean busy;") && conflict.contains("if (busy) return;"));
    }
}
