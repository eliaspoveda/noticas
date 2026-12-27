// Minimal, zero-dependency, non-reflective JNI C-ABI helpers.
// Uses native UTF-16 (`NewString` / `GetStringChars`) so 4-byte emoji and supplementary Unicode
// characters round-trip with 100% fidelity (unlike JNI Modified UTF-8).
#![allow(clippy::missing_safety_doc)]
use std::cell::RefCell;
use std::ffi::{c_char, c_void};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicPtr, Ordering};
use zeroize::Zeroize;

thread_local! {
    static UTF16_SCRATCH: RefCell<Vec<u16>> = const { RefCell::new(Vec::new()) };
}

pub type JavaVm = *mut *const *const c_void;
pub type JniEnv = *mut *const *const c_void;
pub type JClass = *mut c_void;
pub type JObject = *mut c_void;
pub type JMethodId = *mut c_void;
pub type JString = *mut c_void;
pub type JByteArray = *mut c_void;
pub type JSize = i32;
pub type JBoolean = u8;
pub type JLong = i64;
pub type JInt = i32;

#[repr(C)]
#[derive(Copy, Clone)]
union JValue {
    l: JObject,
    _pad: u64,
}

const JNI_VERSION_1_6: JInt = 0x0001_0006;
const JNI_OK: JInt = 0;
const JNI_EDETACHED: JInt = -2;

const VM_SLOT_ATTACH_CURRENT_THREAD: usize = 4;
const VM_SLOT_DETACH_CURRENT_THREAD: usize = 5;
const VM_SLOT_GET_ENV: usize = 6;

const SLOT_FIND_CLASS: usize = 6;
const SLOT_EXCEPTION_CLEAR: usize = 17;
const SLOT_NEW_GLOBAL_REF: usize = 21;
const SLOT_DELETE_GLOBAL_REF: usize = 22;
const SLOT_DELETE_LOCAL_REF: usize = 23;
const SLOT_GET_STATIC_METHOD_ID: usize = 113;
const SLOT_CALL_STATIC_OBJECT_METHOD_A: usize = 116;
const SLOT_NEW_STRING: usize = 163;
const SLOT_GET_STRING_LENGTH: usize = 164;
const SLOT_GET_STRING_CHARS: usize = 165;
const SLOT_RELEASE_STRING_CHARS: usize = 166;
const SLOT_GET_ARRAY_LENGTH: usize = 171;
const SLOT_NEW_BYTE_ARRAY: usize = 176;
const SLOT_GET_BYTE_ARRAY_REGION: usize = 200;
const SLOT_SET_BYTE_ARRAY_REGION: usize = 208;
const SLOT_EXCEPTION_CHECK: usize = 228;

static JAVA_VM: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
static KEYSTORE_CLASS: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
static WRAP_METHOD: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
static UNWRAP_METHOD: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

#[no_mangle]
pub unsafe extern "system" fn JNI_OnLoad(vm: JavaVm, _reserved: *mut c_void) -> JInt {
    catch_unwind(AssertUnwindSafe(|| jni_on_load_inner(vm))).unwrap_or(JNI_VERSION_1_6)
}

unsafe fn jni_on_load_inner(vm: JavaVm) -> JInt {
    if vm.is_null() {
        return JNI_VERSION_1_6;
    }
    JAVA_VM.store(vm as *mut c_void, Ordering::Release);

    let vm_vtable = *vm;
    let get_env: extern "system" fn(JavaVm, *mut *mut c_void, JInt) -> JInt =
        std::mem::transmute(*vm_vtable.add(VM_SLOT_GET_ENV));
    let mut env_ptr: *mut c_void = std::ptr::null_mut();
    if get_env(vm, &mut env_ptr, JNI_VERSION_1_6) != JNI_OK || env_ptr.is_null() {
        return JNI_VERSION_1_6;
    }
    let env = env_ptr as JniEnv;
    let vtable = *env;
    let find_class: extern "system" fn(JniEnv, *const c_char) -> JClass =
        std::mem::transmute(*vtable.add(SLOT_FIND_CLASS));
    let new_global_ref: extern "system" fn(JniEnv, JObject) -> JObject =
        std::mem::transmute(*vtable.add(SLOT_NEW_GLOBAL_REF));
    let delete_global_ref: extern "system" fn(JniEnv, JObject) =
        std::mem::transmute(*vtable.add(SLOT_DELETE_GLOBAL_REF));
    let delete_local_ref: extern "system" fn(JniEnv, JObject) =
        std::mem::transmute(*vtable.add(SLOT_DELETE_LOCAL_REF));
    let get_static_method: extern "system" fn(JniEnv, JClass, *const c_char, *const c_char) -> JMethodId =
        std::mem::transmute(*vtable.add(SLOT_GET_STATIC_METHOD_ID));
    let exc_check: extern "system" fn(JniEnv) -> JBoolean =
        std::mem::transmute(*vtable.add(SLOT_EXCEPTION_CHECK));
    let exc_clear: extern "system" fn(JniEnv) =
        std::mem::transmute(*vtable.add(SLOT_EXCEPTION_CLEAR));

    let local_cls = find_class(env, c"com/grupico/noticas/DeviceKeyStore".as_ptr());
    if exc_check(env) != 0 || local_cls.is_null() {
        exc_clear(env);
        return JNI_VERSION_1_6;
    }
    let global_cls = new_global_ref(env, local_cls);
    delete_local_ref(env, local_cls);
    if exc_check(env) != 0 || global_cls.is_null() {
        exc_clear(env);
        return JNI_VERSION_1_6;
    }

    let wrap_id = get_static_method(env, global_cls, c"wrapKey".as_ptr(), c"([B[B)[B".as_ptr());
    if exc_check(env) != 0 || wrap_id.is_null() {
        exc_clear(env);
        delete_global_ref(env, global_cls);
        return JNI_VERSION_1_6;
    }
    let unwrap_id = get_static_method(env, global_cls, c"unwrapKey".as_ptr(), c"([B[B)[B".as_ptr());
    if exc_check(env) != 0 || unwrap_id.is_null() {
        exc_clear(env);
        delete_global_ref(env, global_cls);
        return JNI_VERSION_1_6;
    }

    KEYSTORE_CLASS.store(global_cls, Ordering::Release);
    WRAP_METHOD.store(wrap_id, Ordering::Release);
    UNWRAP_METHOD.store(unwrap_id, Ordering::Release);
    JNI_VERSION_1_6
}

unsafe fn call_keystore_method(method_ptr: *mut c_void, input: &[u8], aad: &[u8]) -> Option<Vec<u8>> {
    let vm = JAVA_VM.load(Ordering::Acquire) as JavaVm;
    let cls = KEYSTORE_CLASS.load(Ordering::Acquire) as JClass;
    if vm.is_null() || cls.is_null() || method_ptr.is_null() {
        return None;
    }
    let vm_vtable = *vm;
    let get_env: extern "system" fn(JavaVm, *mut *mut c_void, JInt) -> JInt =
        std::mem::transmute(*vm_vtable.add(VM_SLOT_GET_ENV));
    let attach: extern "system" fn(JavaVm, *mut *mut c_void, *mut c_void) -> JInt =
        std::mem::transmute(*vm_vtable.add(VM_SLOT_ATTACH_CURRENT_THREAD));
    let detach: extern "system" fn(JavaVm) -> JInt =
        std::mem::transmute(*vm_vtable.add(VM_SLOT_DETACH_CURRENT_THREAD));

    let mut env_ptr: *mut c_void = std::ptr::null_mut();
    let mut attached = false;
    let status = get_env(vm, &mut env_ptr, JNI_VERSION_1_6);
    if status == JNI_EDETACHED {
        if attach(vm, &mut env_ptr, std::ptr::null_mut()) != JNI_OK || env_ptr.is_null() {
            return None;
        }
        attached = true;
    } else if status != JNI_OK || env_ptr.is_null() {
        return None;
    }

    let env = env_ptr as JniEnv;
    let vtable = *env;
    let call_static: extern "system" fn(JniEnv, JClass, JMethodId, *const JValue) -> JObject =
        std::mem::transmute(*vtable.add(SLOT_CALL_STATIC_OBJECT_METHOD_A));
    let delete_local_ref: extern "system" fn(JniEnv, JObject) =
        std::mem::transmute(*vtable.add(SLOT_DELETE_LOCAL_REF));
    let exc_check: extern "system" fn(JniEnv) -> JBoolean =
        std::mem::transmute(*vtable.add(SLOT_EXCEPTION_CHECK));
    let exc_clear: extern "system" fn(JniEnv) =
        std::mem::transmute(*vtable.add(SLOT_EXCEPTION_CLEAR));

    let j_input = make_jbytes(env, input);
    let out = if exc_check(env) != 0 || j_input.is_null() {
        exc_clear(env);
        if !j_input.is_null() {
            delete_local_ref(env, j_input);
        }
        None
    } else {
        let j_aad = make_jbytes(env, aad);
        if exc_check(env) != 0 || j_aad.is_null() {
            exc_clear(env);
            delete_local_ref(env, j_input);
            if !j_aad.is_null() {
                delete_local_ref(env, j_aad);
            }
            None
        } else {
            let args = [JValue { l: j_input }, JValue { l: j_aad }];
            let result_obj = call_static(env, cls, method_ptr as JMethodId, args.as_ptr());
            delete_local_ref(env, j_input);
            delete_local_ref(env, j_aad);
            if exc_check(env) != 0 {
                exc_clear(env);
                if !result_obj.is_null() {
                    delete_local_ref(env, result_obj);
                }
                None
            } else if result_obj.is_null() {
                None
            } else {
                let bytes = read_jbytes(env, result_obj as JByteArray);
                delete_local_ref(env, result_obj);
                Some(bytes)
            }
        }
    };

    if attached {
        let _ = detach(vm);
    }
    out
}

pub fn jni_keystore_wrap(plain: &[u8], aad: &[u8]) -> Option<Vec<u8>> {
    unsafe { call_keystore_method(WRAP_METHOD.load(Ordering::Acquire), plain, aad) }
}

pub fn jni_keystore_unwrap(wrapped: &[u8], aad: &[u8]) -> Option<Vec<u8>> {
    unsafe { call_keystore_method(UNWRAP_METHOD.load(Ordering::Acquire), wrapped, aad) }
}

unsafe fn clear_if_exception(env: JniEnv) -> bool {
    let vtable = *env;
    let exc_check: extern "system" fn(JniEnv) -> JBoolean =
        std::mem::transmute(*vtable.add(SLOT_EXCEPTION_CHECK));
    if exc_check(env) != 0 {
        let exc_clear: extern "system" fn(JniEnv) =
            std::mem::transmute(*vtable.add(SLOT_EXCEPTION_CLEAR));
        exc_clear(env);
        return true;
    }
    false
}

/// Reads a Java `String` into a Rust `String` via UTF-16 (`GetStringChars`), returning `""` if null.
pub unsafe fn read_jstring(env: JniEnv, s: JString) -> String {
    if env.is_null() || s.is_null() {
        return String::new();
    }
    let vtable = *env;
    let get_len: extern "system" fn(JniEnv, JString) -> JSize =
        std::mem::transmute(*vtable.add(SLOT_GET_STRING_LENGTH));
    let get_chars: extern "system" fn(JniEnv, JString, *mut JBoolean) -> *const u16 =
        std::mem::transmute(*vtable.add(SLOT_GET_STRING_CHARS));
    let release_chars: extern "system" fn(JniEnv, JString, *const u16) =
        std::mem::transmute(*vtable.add(SLOT_RELEASE_STRING_CHARS));

    let len = get_len(env, s);
    if clear_if_exception(env) || len <= 0 {
        return String::new();
    }
    let ptr = get_chars(env, s, std::ptr::null_mut());
    if clear_if_exception(env) || ptr.is_null() {
        return String::new();
    }
    let slice = std::slice::from_raw_parts(ptr, len as usize);
    let out = String::from_utf16_lossy(slice);
    release_chars(env, s, ptr);
    let _ = clear_if_exception(env);
    out
}

/// Allocates a Java `String` from a Rust `&str` via UTF-16 (`NewString`), reusing a thread-local
/// scratch buffer to avoid repeated heap allocations on large board responses.
pub unsafe fn make_jstring(env: JniEnv, s: &str) -> JString {
    if env.is_null() {
        return std::ptr::null_mut();
    }
    let vtable = *env;
    let new_str: extern "system" fn(JniEnv, *const u16, JSize) -> JString =
        std::mem::transmute(*vtable.add(SLOT_NEW_STRING));
    UTF16_SCRATCH.with(|cell| {
        let mut buf = cell.borrow_mut();
        buf.clear();
        if buf.capacity() < s.len() {
            buf.reserve(s.len());
        }
        buf.extend(s.encode_utf16());
        let out = match JSize::try_from(buf.len()) {
            Ok(len) => new_str(env, buf.as_ptr(), len),
            Err(_) => std::ptr::null_mut(),
        };
        let out = if clear_if_exception(env) {
            std::ptr::null_mut()
        } else {
            out
        };
        // Wipe UTF-16 scratch buffer so recovery codes, tokens, and secrets do not linger in heap memory.
        buf.zeroize();
        // Shrink if an unusually huge payload inflated the scratch buffer (> 1 MiB).
        if buf.capacity() > 512 * 1024 {
            buf.shrink_to(64 * 1024);
        }
        out
    })
}

/// Reads a Java `byte[]` into a Rust `Vec<u8>`.
pub unsafe fn read_jbytes(env: JniEnv, arr: JByteArray) -> Vec<u8> {
    if env.is_null() || arr.is_null() {
        return Vec::new();
    }
    let vtable = *env;
    let get_len: extern "system" fn(JniEnv, JByteArray) -> JSize =
        std::mem::transmute(*vtable.add(SLOT_GET_ARRAY_LENGTH));
    let get_region: extern "system" fn(JniEnv, JByteArray, JSize, JSize, *mut i8) =
        std::mem::transmute(*vtable.add(SLOT_GET_BYTE_ARRAY_REGION));

    let len = get_len(env, arr);
    if clear_if_exception(env) || len <= 0 {
        return Vec::new();
    }
    let mut out = vec![0u8; len as usize];
    get_region(env, arr, 0, len, out.as_mut_ptr() as *mut i8);
    if clear_if_exception(env) {
        return Vec::new();
    }
    out
}

/// Allocates a Java `byte[]` from a Rust `&[u8]`.
pub unsafe fn make_jbytes(env: JniEnv, bytes: &[u8]) -> JByteArray {
    if env.is_null() {
        return std::ptr::null_mut();
    }
    let vtable = *env;
    let new_arr: extern "system" fn(JniEnv, JSize) -> JByteArray =
        std::mem::transmute(*vtable.add(SLOT_NEW_BYTE_ARRAY));
    let set_region: extern "system" fn(JniEnv, JByteArray, JSize, JSize, *const i8) =
        std::mem::transmute(*vtable.add(SLOT_SET_BYTE_ARRAY_REGION));

    let Ok(len) = JSize::try_from(bytes.len()) else {
        return std::ptr::null_mut();
    };
    let arr = new_arr(env, len);
    if clear_if_exception(env) || arr.is_null() {
        return std::ptr::null_mut();
    }
    if len > 0 {
        set_region(env, arr, 0, len, bytes.as_ptr() as *const i8);
        if clear_if_exception(env) {
            return std::ptr::null_mut();
        }
    }
    arr
}
