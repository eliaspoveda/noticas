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
