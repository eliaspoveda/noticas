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
}
