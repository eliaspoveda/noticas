//! The device's local time zone: reminders are kept as wall-clock dates and times.

use noticas_core::reminders::reminder_moment_ms;

const DAY_MS: i64 = 86_400_000;

/// How far the local clock is ahead of UTC at a moment (in milliseconds).
fn offset_ms(utc_ms: i64) -> i64 {
    #[cfg(unix)]
    {
        #[allow(irrefutable_let_patterns)]
        if let Ok(secs) = libc::time_t::try_from(utc_ms.div_euclid(1000)) {
            // SAFETY: `tm` is plain data that `localtime_r` fills in; both pointers live through the call.
            unsafe {
                let mut tm: libc::tm = std::mem::zeroed();
                if !libc::localtime_r(&secs, &mut tm).is_null() {
                    return tm.tm_gmtoff as i64 * 1000;
                }
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::{FILETIME, SYSTEMTIME};
        use windows_sys::Win32::System::Time::{
            FileTimeToSystemTime, SystemTimeToFileTime, SystemTimeToTzSpecificLocalTime,
        };
        // Windows FILETIME epoch is 1601-01-01 (11644473600 seconds before Unix epoch), in 100ns ticks.
        const UNIX_TO_WINDOWS_100NS: i128 = 116_444_736_000_000_000;
        let utc_ticks = (utc_ms as i128) * 10_000 + UNIX_TO_WINDOWS_100NS;
        if utc_ticks >= 0 && utc_ticks <= u64::MAX as i128 {
            let u = utc_ticks as u64;
            let utc_ft = FILETIME {
                dwLowDateTime: u as u32,
                dwHighDateTime: (u >> 32) as u32,
            };
            // SAFETY: Win32 time conversion functions initialize the output structs.
            unsafe {
                let mut utc_st: SYSTEMTIME = std::mem::zeroed();
                let mut local_st: SYSTEMTIME = std::mem::zeroed();
                let mut local_ft: FILETIME = std::mem::zeroed();
                if FileTimeToSystemTime(&utc_ft, &mut utc_st) != 0
                    && SystemTimeToTzSpecificLocalTime(std::ptr::null(), &utc_st, &mut local_st)
                        != 0
                    && SystemTimeToFileTime(&local_st, &mut local_ft) != 0
                {
                    let local_ticks = ((local_ft.dwHighDateTime as u64) << 32)
                        | (local_ft.dwLowDateTime as u64);
                    return ((local_ticks as i128 - utc_ticks) / 10_000) as i64;
                }
            }
        }
    }
    0
}

/// The local wall clock as if it were UTC, the frame `next_reminder` works in.
pub fn wall_clock_ms(utc_ms: i64) -> i64 {
    utc_ms + offset_ms(utc_ms)
}

/// When a reminder is due, as JS `new Date(y, m - 1, d, h, min)` has it: a time that happens
/// twice is the first one, and a time the clocks skip moves forward by what they skipped.
pub fn reminder_due_ms(date: &str, time: Option<&str>) -> Option<i64> {
    Some(wall_to_utc(reminder_moment_ms(date, time)?, offset_ms))
}

fn wall_to_utc(wall: i64, offset_at: impl Fn(i64) -> i64) -> i64 {
    let before = offset_at(wall - DAY_MS);
    let after = offset_at(wall + DAY_MS);
    let first = wall - before;
    let second = wall - after;
    if offset_at(first) != before && offset_at(second) == after {
        second
    } else {
        first
    }
}
