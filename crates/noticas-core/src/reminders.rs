use serde::{Deserialize, Serialize};

pub const DEFAULT_REMINDER_TIME: &str = "09:00";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Repeat {
    pub every: u32,
    pub unit: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weekdays: Option<Vec<u8>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub until: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Occurrence {
    pub date: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reminder {
    pub date: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repeat: Option<Repeat>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub occurrence: Option<Occurrence>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
}

pub fn parse_date_ymd(date: &str) -> Option<(i32, u32, u32)> {
    let b = date.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    if !b[0..4].iter().all(|c| c.is_ascii_digit())
        || !b[5..7].iter().all(|c| c.is_ascii_digit())
        || !b[8..10].iter().all(|c| c.is_ascii_digit())
    {
        return None;
    }
    let year: i32 = date[0..4].parse().ok()?;
    let month: u32 = date[5..7].parse().ok()?;
    let day: u32 = date[8..10].parse().ok()?;
    if !(1970..=9999).contains(&year) || !(1..=12).contains(&month) {
        return None;
    }
    let max_day = days_in_month(year, month);
    if day < 1 || day > max_day {
        return None;
    }
    Some((year, month, day))
}

pub fn is_valid_date(date: &str) -> bool {
    parse_date_ymd(date).is_some()
}

pub fn parse_time_hm(time: &str) -> Option<(u32, u32)> {
    let b = time.as_bytes();
    if b.len() != 5 || b[2] != b':' {
        return None;
    }
    if !b[0..2].iter().all(|c| c.is_ascii_digit()) || !b[3..5].iter().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let hour: u32 = time[0..2].parse().ok()?;
    let minute: u32 = time[3..5].parse().ok()?;
    if hour > 23 || minute > 59 {
        return None;
    }
    Some((hour, minute))
}

pub fn is_valid_time(time: &str) -> bool {
    parse_time_hm(time).is_some()
}

pub fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

pub fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Days since 1970-01-01 (Howard Hinnant's civil-from-days / days-from-civil algorithm).
pub fn days_from_ymd(year: i32, month: u32, day: u32) -> i64 {
    let y = year as i64 - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + (day as u64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe as i64 - 719468
}

pub fn ymd_from_days(z: i64) -> (i32, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let year = (y + if m <= 2 { 1 } else { 0 }) as i32;
    (year, m, d)
}

pub fn day_number(date: &str) -> Option<i64> {
    let (y, m, d) = parse_date_ymd(date)?;
    Some(days_from_ymd(y, m, d))
}

pub fn date_from_day(day: i64) -> String {
    let (y, m, d) = ymd_from_days(day);
    format!("{y:04}-{m:02}-{d:02}")
}

/// 0 = Sunday .. 6 = Saturday (matching JS `Date.prototype.getDay()`).
pub fn weekday_of_day(day: i64) -> u8 {
    ((day + 4).rem_euclid(7)) as u8
}

pub fn add_months(date: &str, months: i64) -> Option<String> {
    let (y, m, d) = parse_date_ymd(date)?;
    let total = (y as i64) * 12 + (m as i64 - 1) + months;
    let ny = total.div_euclid(12) as i32;
    let nm = (total.rem_euclid(12) + 1) as u32;
    if !(1970..=9999).contains(&ny) {
        return None;
    }
    let nd = d.min(days_in_month(ny, nm));
    Some(format!("{ny:04}-{nm:02}-{nd:02}"))
}

pub fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

pub fn is_valid_repeat(r: &Repeat) -> bool {
    if !(1..=999).contains(&r.every) {
        return false;
    }
    if !matches!(r.unit.as_str(), "day" | "week" | "month" | "year") {
        return false;
    }
    if let Some(ref wd) = r.weekdays {
        if r.unit != "week" || wd.is_empty() || wd.len() > 7 {
            return false;
        }
        let mut seen = [false; 7];
        for &d in wd {
            if d > 6 || seen[d as usize] {
                return false;
            }
            seen[d as usize] = true;
        }
    }
    if let Some(ref start) = r.start {
        if !is_valid_date(start) {
            return false;
        }
    }
    if let Some(ref until) = r.until {
        if !is_valid_date(until) {
            return false;
        }
    }
    if let Some(count) = r.count {
        if !(1..=999).contains(&count) {
            return false;
        }
    }
    true
}

pub fn is_valid_reminder(r: &Reminder) -> bool {
    if !is_valid_date(&r.date) {
        return false;
    }
    if let Some(ref t) = r.time {
        if !is_valid_time(t) {
            return false;
        }
    }
    if let Some(ref rep) = r.repeat {
        if !is_valid_repeat(rep) {
            return false;
        }
    }
    if let Some(ref occ) = r.occurrence {
        if r.repeat.is_none() || !is_valid_date(&occ.date) {
            return false;
        }
        if let Some(ref t) = occ.time {
            if !is_valid_time(t) {
                return false;
            }
        }
    }
    if let Some(ref next) = r.next {
        if !is_valid_id(next) {
            return false;
        }
    }
    true
}

pub fn normalize_reminder(r: &Reminder) -> Option<Reminder> {
    if !is_valid_reminder(r) {
        return None;
    }
    let repeat = r.repeat.as_ref().map(|rep| {
        let mut weekdays = rep.weekdays.clone();
        if let Some(ref mut wd) = weekdays {
            wd.sort_unstable();
        }
        Repeat {
            every: rep.every,
            unit: rep.unit.clone(),
            weekdays,
            start: Some(rep.start.clone().unwrap_or_else(|| r.date.clone())),
            until: rep.until.clone(),
            count: if rep.until.is_some() { None } else { rep.count },
        }
    });
    Some(Reminder {
        date: r.date.clone(),
        time: r.time.clone(),
        repeat,
        occurrence: None,
        next: None,
    })
}

pub fn own_reminder(r: &Reminder) -> Reminder {
    Reminder {
        date: r.date.clone(),
        time: r.time.clone(),
        repeat: None,
        occurrence: None,
        next: None,
    }
}

pub fn later_reminder(r: &Reminder, date: String, time: Option<String>) -> Reminder {
    let occurrence = if r.repeat.is_some() {
        Some(r.occurrence.clone().unwrap_or_else(|| Occurrence {
            date: r.date.clone(),
            time: r.time.clone(),
        }))
    } else {
        None
    };
    Reminder {
        date,
        time,
        repeat: r.repeat.clone(),
        occurrence,
        next: None,
    }
}

pub fn series_reminder(r: &Reminder) -> Reminder {
    if let Some(ref occ) = r.occurrence {
        Reminder {
            date: occ.date.clone(),
            time: occ.time.clone(),
            repeat: r.repeat.clone(),
            occurrence: None,
            next: r.next.clone(),
        }
    } else {
        r.clone()
    }
}

/// Convert UTC epoch milliseconds to `(date_string, minutes_since_midnight)` in UTC (or adjusted by offset_minutes).
pub fn epoch_ms_to_ymd_hm(ms: i64) -> (i32, u32, u32, u32, u32, u32) {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400) as u32;
    let (y, m, d) = ymd_from_days(days);
    let hour = rem / 3600;
    let minute = (rem % 3600) / 60;
    let second = rem % 60;
    (y, m, d, hour, minute, second)
}

pub fn ymd_hm_to_epoch_ms(y: i32, m: u32, d: u32, hour: u32, minute: u32) -> i64 {
    let days = days_from_ymd(y, m, d);
    (days * 86400 + (hour as i64) * 3600 + (minute as i64) * 60) * 1000
}

pub fn reminder_moment_ms(date: &str, time: Option<&str>) -> Option<i64> {
    let (y, m, d) = parse_date_ymd(date)?;
    let (h, min) = parse_time_hm(time.unwrap_or(DEFAULT_REMINDER_TIME))?;
    Some(ymd_hm_to_epoch_ms(y, m, d, h, min))
}

/// Exact port of `packages/core/src/reminders.js:nextReminder(reminder, now)`.
/// `now_local_ms` is the current wall-clock time represented as epoch ms in the same wall-clock frame
/// as `reminder_moment_ms` (e.g. UTC when TZ=UTC, or `utc_ms + local_offset_ms`).
pub fn next_reminder(reminder: &Reminder, now_local_ms: i64) -> Option<Reminder> {
    let repeat = reminder.repeat.as_ref()?;
    if let Some(count) = repeat.count {
        if count <= 1 {
            return None;
        }
    }
    let due_date = reminder
        .occurrence
        .as_ref()
        .map(|o| o.date.as_str())
        .unwrap_or(reminder.date.as_str());
    let due_time = reminder
        .occurrence
        .as_ref()
        .map(|o| o.time.as_deref())
        .unwrap_or(reminder.time.as_deref());
    let start = repeat.start.as_deref().unwrap_or(due_date);

    let due_day = day_number(due_date)?;
    let start_day = day_number(start)?;
    let (now_y, now_m, now_d, _, _, _) = epoch_ms_to_ymd_hm(now_local_ms);
    let now_day = days_from_ymd(now_y, now_m, now_d);
    let from = (due_day + 1).max(now_day);
    let every = repeat.every as i64;

    let is_valid_candidate = |candidate: &str| -> bool {
        let Some(cday) = day_number(candidate) else {
            return false;
        };
        if cday <= due_day {
            return false;
        }
        let Some(moment) = reminder_moment_ms(candidate, due_time) else {
            return false;
        };
        moment > now_local_ms
    };

    let candidate_date: Option<String> = match repeat.unit.as_str() {
        "week" => {
            let weekdays: Vec<u8> = match &repeat.weekdays {
                Some(wd) if !wd.is_empty() => wd.clone(),
                _ => vec![weekday_of_day(start_day)],
            };
            let first_week = start_day - ((weekday_of_day(start_day) as i64 + 6) % 7);
            let scan_start = from.max(start_day);
            let scan_end = scan_start + 7 * (every + 1) + 1;
            let mut found = None;
            for day in scan_start..scan_end {
                let week = (day - first_week).div_euclid(7);
                if week % every == 0 && weekdays.contains(&weekday_of_day(day)) {
                    let c = date_from_day(day);
                    if is_valid_candidate(&c) {
                        found = Some(c);
                        break;
                    }
                }
            }
            found
        }
        "day" => {
            let step = (from - start_day).div_euclid(every);
            let mut found = None;
            for k in (step - 1).max(0)..=(step + 3) {
                let c = date_from_day(start_day + k * every);
                if is_valid_candidate(&c) {
                    found = Some(c);
                    break;
                }
            }
            found
        }
        "month" | "year" => {
            let (sy, sm, _) = parse_date_ymd(start)?;
            let (fy, fm, _) = ymd_from_days(from);
            let months_diff = (fy as i64 - sy as i64) * 12 + (fm as i64 - sm as i64);
            let mult = if repeat.unit == "year" { 12 } else { 1 };
            let step = months_diff.div_euclid(mult * every);
            let mut found = None;
            for k in (step - 1).max(0)..=(step + 3) {
                if let Some(c) = add_months(start, k * every * mult) {
                    if is_valid_candidate(&c) {
                        found = Some(c);
                        break;
                    }
                }
            }
            found
        }
        _ => None,
    };

    let date = candidate_date?;
    if let Some(ref until) = repeat.until {
        if date.as_str() > until.as_str() {
            return None;
        }
    }

    let mut next_rep = repeat.clone();
    next_rep.start = Some(start.to_string());
    if let Some(c) = next_rep.count {
        next_rep.count = Some(c - 1);
    }

    Some(Reminder {
        date,
        time: due_time.map(|s| s.to_string()),
        repeat: Some(next_rep),
        occurrence: None,
        next: None,
    })
}

pub fn now_unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct PlannedReminder {
    pub due: i64,
    pub id: String,
    pub payload: Vec<u8>,
}

fn truncate_with_ellipsis(s: &str, max_chars: usize) -> String {
    let mut chars = s.chars();
    let mut out = String::new();
    for _ in 0..max_chars {
        match chars.next() {
            Some(c) => out.push(c),
            None => return out,
        }
    }
    if chars.next().is_some() {
        out.pop();
        out.push('…');
    }
    out
}

/// Collects future pending reminders across non-archived categories/lists, serialized for
/// `noticas_replace_reminder_schedule` and sorted deterministically by `(due, id)`.
pub fn planned_reminders(
    ws: &crate::model::Workspace,
    now_ms: i64,
    due_fn: impl Fn(&str, Option<&str>) -> Option<i64>,
) -> Vec<PlannedReminder> {
    let mut planned = Vec::new();
    for cat in ws.categories.iter().filter(|c| c.archived_at.is_none()) {
        for list in cat.lists.iter().filter(|l| l.archived_at.is_none()) {
            for task in &list.tasks {
                if task.done {
                    continue;
                }
                let Some(ref rem) = task.reminder else { continue };
                let Some(due) = due_fn(&rem.date, rem.time.as_deref()) else {
                    continue;
                };
                if due <= now_ms {
                    continue;
                }
                let tstr = rem.time.as_deref().unwrap_or("");
                let id = crate::crypto::reminder_entry_id(&task.id, &rem.date, tstr);
                let (title, body) = crate::model::reminder_text(task);
                let payload = serde_json::to_vec(&serde_json::json!({
                    "title": truncate_with_ellipsis(&title, 120),
                    "body": truncate_with_ellipsis(&body, 120),
                    "task": task.id,
                    "date": rem.date,
                    "time": tstr,
                }))
                .unwrap_or_default();
                planned.push(PlannedReminder { due, id, payload });
            }
        }
    }
    planned.sort_by(|a, b| a.due.cmp(&b.due).then_with(|| a.id.cmp(&b.id)));
    planned
}
