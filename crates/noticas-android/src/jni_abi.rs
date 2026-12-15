// Minimal, zero-dependency, non-reflective JNI C-ABI helpers.
// Uses native UTF-16 (`NewString` / `GetStringChars`) so 4-byte emoji and supplementary Unicode
// characters round-trip with 100% fidelity (unlike JNI Modified UTF-8).
use std::cell::RefCell;
use std::ffi::c_void;

thread_local! {
    static UTF16_SCRATCH: RefCell<Vec<u16>> = const { RefCell::new(Vec::new()) };
}

pub type JniEnv = *mut *const *const c_void;
pub type JClass = *mut c_void;
pub type JString = *mut c_void;
pub type JByteArray = *mut c_void;
pub type JSize = i32;
pub type JBoolean = u8;
pub type JLong = i64;
pub type JInt = i32;

const SLOT_NEW_STRING: usize = 163;
const SLOT_GET_STRING_LENGTH: usize = 164;
const SLOT_GET_STRING_CHARS: usize = 165;
const SLOT_RELEASE_STRING_CHARS: usize = 166;
const SLOT_GET_ARRAY_LENGTH: usize = 171;
const SLOT_NEW_BYTE_ARRAY: usize = 176;
const SLOT_GET_BYTE_ARRAY_REGION: usize = 200;
const SLOT_SET_BYTE_ARRAY_REGION: usize = 208;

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
    if len <= 0 {
        return String::new();
    }
    let ptr = get_chars(env, s, std::ptr::null_mut());
    if ptr.is_null() {
        return String::new();
    }
    let slice = std::slice::from_raw_parts(ptr, len as usize);
    let out = String::from_utf16_lossy(slice);
    release_chars(env, s, ptr);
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
        let out = new_str(env, buf.as_ptr(), buf.len() as JSize);
        // Shrink if an unusually huge payload inflated the scratch buffer (> 1 MiB).
        if buf.capacity() > 512 * 1024 {
            buf.clear();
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
    if len <= 0 {
        return Vec::new();
    }
    let mut out = vec![0u8; len as usize];
    get_region(env, arr, 0, len, out.as_mut_ptr() as *mut i8);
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

    let len = bytes.len() as JSize;
    let arr = new_arr(env, len);
    if !arr.is_null() && len > 0 {
        set_region(env, arr, 0, len, bytes.as_ptr() as *const i8);
    }
    arr
}
