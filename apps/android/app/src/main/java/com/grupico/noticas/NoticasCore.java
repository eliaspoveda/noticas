package com.grupico.noticas;

/**
 * Direct JNI bridge to `libnoticas_core.so` (pure Rust crypto, 3-way merge, backups, reminders, and Supabase sync).
 * Zero reflection: every method binds to a C-ABI `Java_com_grupico_noticas_NoticasCore_*` symbol.
 */
public final class NoticasCore {
    static {
        System.loadLibrary("noticas_core");
    }

    private NoticasCore() {}

    public static native String nativeOpenLocal(String storageDir, boolean demoMode);

    public static native String nativeEnableLocalMode(String storageDir);

    public static native String nativeClearLocalMode(String storageDir);

    public static native String nativeTransition(String storageDir, String actionJson, long nowMs);

    public static native String nativeApplyReminderAction(
            String storageDir, String actionType, String taskId, long nowMs);

    public static native String nativeSearch(String storageDir, String query);

    public static native String nativeIngestShare(
            String storageDir, String listId, String subject, String text, String imagesJson, long nowMs);

    public static native String nativeSignIn(
            String storageDir, String supabaseUrl, String publishableKey, String email, String password);

    public static native String nativeSignUp(
            String storageDir, String supabaseUrl, String publishableKey, String email, String password);

    public static native String nativeAuthStep(
            String storageDir, String supabaseUrl, String publishableKey, String stepJson);

    public static native String nativeSignOut(
            String storageDir, String supabaseUrl, String publishableKey);

    public static native String nativeSync(
            String storageDir, String supabaseUrl, String publishableKey);

    public static native void nativeResetNetworkPool();

    public static native String nativeSyncBoard(
            String storageDir, String supabaseUrl, String publishableKey);

    public static native String nativeSyncMaintenance(
            String storageDir, String supabaseUrl, String publishableKey);

    /** {"ok":true,"used":bytes} for the account's images on the server, or {"error":...}. */
    public static native String nativeImageUsage(
            String storageDir, String supabaseUrl, String publishableKey);

    public static native String nativeGenerateRecoveryCode(
            String storageDir, String supabaseUrl, String publishableKey);

    public static native String nativeShareAction(
            String storageDir, String supabaseUrl, String publishableKey, String actionJson);

    public static native String nativeAttachImage(
            String storageDir, String supabaseUrl, String publishableKey,
            String taskId, byte[] jpegBytes, int width, int height, long nowMs);

    /** Keeps an edited picture on this device as a new image; returns its reference, or an error, as JSON. */
    public static native String nativeStoreImage(String storageDir, byte[] jpegBytes, int width, int height);

    public static native byte[] nativeLoadImage(
            String storageDir, String supabaseUrl, String publishableKey,
            String listSharedId, String imageRefJson);

    public static native byte[] nativeExportBackup(
            String storageDir, String supabaseUrl, String publishableKey, String format);

    public static native String nativeImportBackup(String storageDir, byte[] backupBytes);
    /** Adds a Google Tasks export's lists (.zip or Tasks.json) in a new category; a Noticas backup chosen here is refused. */
    public static native String nativeImportGoogleTasks(String storageDir, byte[] fileBytes);
    /** Adds a Google Tasks export's lists using the device's timezone offset (minutes) for scheduled_time reminders. */
    public static native String nativeImportGoogleTasksWithTz(String storageDir, byte[] fileBytes, int tzOffsetMinutes);
    /** Previews a Google Tasks import (.zip or Tasks.json) without saving anything: lists, tasks, completed, leftOut. */
    public static native String nativePlanGoogleTasks(String storageDir, byte[] fileBytes, int tzOffsetMinutes);
    /** Previews a Google Keep import (.zip or Keep .json) without saving anything: lists, notes, tasks, images, imageEntries. */
    public static native String nativePlanGoogleKeep(String storageDir, byte[] fileBytes);
    /** Adds a Google Keep export (.zip or Keep .json) in a new category, attaching any stored images by zip entry name. */
    public static native String nativeImportGoogleKeep(String storageDir, byte[] fileBytes, String storedImagesJson);
    /** What a Noticas backup holds, read without saving anything: lists, tasks, notes, shared lists and pictures. */
    public static native String nativeBackupSummary(byte[] backupBytes);
}
