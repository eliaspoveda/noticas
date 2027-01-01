#![allow(clippy::missing_safety_doc)]
use crate::auth::{
    auth_step_impl, generate_recovery_code_impl, sign_in_impl, sign_out_impl,
    sign_up_impl,
};
use crate::local_mode::{clear_local_workspace_impl, enable_local_mode_impl};
use crate::jni_abi::{
    make_jbytes, make_jstring, read_jbytes, read_jstring, JBoolean, JByteArray, JClass, JInt,
    JLong, JString, JniEnv,
};
use crate::store::{
    apply_reminder_action_impl, attach_image_impl, backup_summary_impl, import_backup_impl,
    import_google_keep_impl, import_google_tasks_impl, import_google_tasks_with_tz_impl,
    ingest_share_impl, load_image_impl, open_local_impl, plan_google_keep_impl,
    plan_google_tasks_impl, search_impl, store_image_impl, transition_impl,
};
use crate::sync::{
    export_backup_impl, image_usage_impl, share_action_impl, sync_board_impl, sync_impl,
    sync_maintenance_impl,
};
use std::panic::{catch_unwind, AssertUnwindSafe};
use zeroize::Zeroizing;

unsafe fn jni_str(env: JniEnv, f: impl FnOnce() -> String) -> JString {
    match catch_unwind(AssertUnwindSafe(|| {
        let s = f();
        make_jstring(env, &s)
    })) {
        Ok(jstr) => jstr,
        Err(_) => catch_unwind(AssertUnwindSafe(|| {
            make_jstring(env, r#"{"ok":false,"error":"Internal error."}"#)
        }))
        .unwrap_or(std::ptr::null_mut()),
    }
}

unsafe fn jni_bytes(env: JniEnv, f: impl FnOnce() -> Vec<u8>) -> JByteArray {
    match catch_unwind(AssertUnwindSafe(|| {
        let b = f();
        make_jbytes(env, &b)
    })) {
        Ok(jbytes) => jbytes,
        Err(_) => catch_unwind(AssertUnwindSafe(|| make_jbytes(env, &[])))
            .unwrap_or(std::ptr::null_mut()),
    }
}

unsafe fn jni_void(f: impl FnOnce()) {
    let _ = catch_unwind(AssertUnwindSafe(f));
}

// ============================================================================
// JNI C-ABI Exports (com.grupico.noticas.NoticasCore)
// ============================================================================

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeOpenLocal(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    demo_mode: JBoolean,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        open_local_impl(&dir, demo_mode != 0)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeEnableLocalMode(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        enable_local_mode_impl(&dir)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeClearLocalMode(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        clear_local_workspace_impl(&dir)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeTransition(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    action_json: JString,
    now_ms: JLong,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let act = read_jstring(env, action_json);
        transition_impl(&dir, &act, now_ms)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeApplyReminderAction(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    action_type: JString,
    task_id: JString,
    now_ms: JLong,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let kind = read_jstring(env, action_type);
        let tid = read_jstring(env, task_id);
        apply_reminder_action_impl(&dir, &kind, &tid, now_ms)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSearch(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    query: JString,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let q = read_jstring(env, query);
        search_impl(&dir, &q)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeIngestShare(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    list_id: JString,
    subject: JString,
    text: JString,
    images_json: JString,
    now_ms: JLong,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let lid = read_jstring(env, list_id);
        let sub = read_jstring(env, subject);
        let body = read_jstring(env, text);
        let imgs = read_jstring(env, images_json);
        ingest_share_impl(&dir, &lid, &sub, &body, &imgs, now_ms)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSignIn(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    email: JString,
    password: JString,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let url = read_jstring(env, supabase_url);
        let pk = read_jstring(env, pub_key);
        let em = read_jstring(env, email);
        let pw = Zeroizing::new(read_jstring(env, password));
        sign_in_impl(&dir, &url, &pk, &em, &pw)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSignUp(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    email: JString,
    password: JString,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let url = read_jstring(env, supabase_url);
        let pk = read_jstring(env, pub_key);
        let em = read_jstring(env, email);
        let pw = Zeroizing::new(read_jstring(env, password));
        sign_up_impl(&dir, &url, &pk, &em, &pw)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeAuthStep(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    step_json: JString,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let url = read_jstring(env, supabase_url);
        let pk = read_jstring(env, pub_key);
        let step = Zeroizing::new(read_jstring(env, step_json));
        auth_step_impl(&dir, &url, &pk, &step)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSignOut(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let url = read_jstring(env, supabase_url);
        let pk = read_jstring(env, pub_key);
        sign_out_impl(&dir, &url, &pk)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSync(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let url = read_jstring(env, supabase_url);
        let pk = read_jstring(env, pub_key);
        sync_impl(&dir, &url, &pk)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeResetNetworkPool(
    _env: JniEnv,
    _cls: JClass,
) {
    jni_void(|| {
        noticas_remote::reset_connection_pool();
    });
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSyncBoard(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let url = read_jstring(env, supabase_url);
        let pk = read_jstring(env, pub_key);
        sync_board_impl(&dir, &url, &pk)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSyncMaintenance(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let url = read_jstring(env, supabase_url);
        let pk = read_jstring(env, pub_key);
        sync_maintenance_impl(&dir, &url, &pk)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeImageUsage(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let url = read_jstring(env, supabase_url);
        let pk = read_jstring(env, pub_key);
        image_usage_impl(&dir, &url, &pk)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeGenerateRecoveryCode(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let url = read_jstring(env, supabase_url);
        let pk = read_jstring(env, pub_key);
        generate_recovery_code_impl(&dir, &url, &pk)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeShareAction(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    action_json: JString,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let url = read_jstring(env, supabase_url);
        let pk = read_jstring(env, pub_key);
        let act = read_jstring(env, action_json);
        share_action_impl(&dir, &url, &pk, &act)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeStoreImage(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    jpeg_bytes: JByteArray,
    width: JInt,
    height: JInt,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let bytes = read_jbytes(env, jpeg_bytes);
        store_image_impl(&dir, &bytes, width, height)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeAttachImage(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    task_id: JString,
    jpeg_bytes: JByteArray,
    width: JInt,
    height: JInt,
    now_ms: JLong,
) -> JString {
    jni_str(env, || {
        let _ = (supabase_url, pub_key);
        let dir = read_jstring(env, storage_dir);
        let tid = read_jstring(env, task_id);
        let bytes = read_jbytes(env, jpeg_bytes);
        attach_image_impl(&dir, &tid, &bytes, width, height, now_ms)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeLoadImage(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    list_shared_id: JString,
    image_ref_json: JString,
) -> JByteArray {
    jni_bytes(env, || {
        let dir = read_jstring(env, storage_dir);
        let url = read_jstring(env, supabase_url);
        let pk = read_jstring(env, pub_key);
        let sid = read_jstring(env, list_shared_id);
        let iref = read_jstring(env, image_ref_json);
        load_image_impl(&dir, &url, &pk, &sid, &iref)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeExportBackup(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    format: JString,
) -> JByteArray {
    jni_bytes(env, || {
        let dir = read_jstring(env, storage_dir);
        let url = read_jstring(env, supabase_url);
        let pk = read_jstring(env, pub_key);
        let fmt = read_jstring(env, format);
        export_backup_impl(&dir, &url, &pk, &fmt)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeImportBackup(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    backup_bytes: JByteArray,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let bytes = read_jbytes(env, backup_bytes);
        import_backup_impl(&dir, &bytes)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeImportGoogleTasks(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    file_bytes: JByteArray,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let bytes = read_jbytes(env, file_bytes);
        import_google_tasks_impl(&dir, &bytes)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeImportGoogleTasksWithTz(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    file_bytes: JByteArray,
    tz_offset_minutes: JInt,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let bytes = read_jbytes(env, file_bytes);
        import_google_tasks_with_tz_impl(&dir, &bytes, tz_offset_minutes)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativePlanGoogleTasks(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    file_bytes: JByteArray,
    tz_offset_minutes: JInt,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let bytes = read_jbytes(env, file_bytes);
        plan_google_tasks_impl(&dir, &bytes, tz_offset_minutes)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativePlanGoogleKeep(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    file_bytes: JByteArray,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let bytes = read_jbytes(env, file_bytes);
        plan_google_keep_impl(&dir, &bytes)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeImportGoogleKeep(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    file_bytes: JByteArray,
    stored_images_json: JString,
) -> JString {
    jni_str(env, || {
        let dir = read_jstring(env, storage_dir);
        let bytes = read_jbytes(env, file_bytes);
        let stored_images = read_jstring(env, stored_images_json);
        import_google_keep_impl(&dir, &bytes, &stored_images)
    })
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeBackupSummary(
    env: JniEnv,
    _cls: JClass,
    backup_bytes: JByteArray,
) -> JString {
    jni_str(env, || {
        let bytes = read_jbytes(env, backup_bytes);
        backup_summary_impl(&bytes)
    })
}
