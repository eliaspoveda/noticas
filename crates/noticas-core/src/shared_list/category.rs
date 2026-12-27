use super::SHARED_CATEGORY_VERSION;
use crate::crypto::is_uuid_lower;
use crate::error::{CoreError, CoreResult};
use crate::model::{truncate_utf16, utf16_len};
use crate::unicode_tables::js_trim;
use serde_json::Value;
use std::collections::HashSet;

fn is_category_list_key(s: &str) -> bool {
    s.len() == 43
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn read_category_keys(value: Option<&Value>) -> serde_json::Map<String, Value> {
    let Some(obj) = value.and_then(|v| v.as_object()) else {
        return serde_json::Map::new();
    };
    let mut epochs: Vec<(u64, &str, &str)> = obj
        .iter()
        .filter_map(|(k, v)| {
            if k.is_empty()
                || k.len() > 10
                || k.starts_with('0')
                || !k.bytes().all(|b| b.is_ascii_digit())
            {
                return None;
            }
            let n = k.parse::<u64>().ok()?;
            let s = v.as_str()?;
            if !is_category_list_key(s) {
                return None;
            }
            Some((n, k.as_str(), s))
        })
        .collect();
    epochs.sort_by_key(|a| std::cmp::Reverse(a.0));
    epochs.truncate(3);
    let mut out = serde_json::Map::new();
    for (_, k, v) in epochs {
        out.insert(k.to_string(), Value::String(v.to_string()));
    }
    out
}

fn read_category_time(value: Option<&Value>) -> Value {
    match value {
        Some(Value::Number(n)) => {
            if let Some(i) = n.as_i64() {
                if i >= 0 {
                    return Value::Number(i.into());
                }
            } else if let Some(u) = n.as_u64() {
                return Value::Number(u.into());
            } else if let Some(f) = n.as_f64() {
                if f.is_finite() && f >= 0.0 {
                    if f == 0.0 {
                        return Value::Number(0.into());
                    }
                    if f.fract() == 0.0 && f <= 9_007_199_254_740_991.0 {
                        return Value::Number((f as i64).into());
                    }
                    return Value::Number(n.clone());
                }
            }
            Value::Number(0.into())
        }
        _ => Value::Number(0.into()),
    }
}

fn safe_integer_of(value: &Value) -> Option<i64> {
    if let Some(i) = value.as_i64() {
        if (-9_007_199_254_740_991..=9_007_199_254_740_991).contains(&i) {
            return Some(i);
        }
    } else if let Some(f) = value.as_f64() {
        if f.is_finite() && f.fract() == 0.0 && f.abs() <= 9_007_199_254_740_991.0 {
            return Some(f as i64);
        }
    }
    None
}

fn read_category_entries(
    value: Option<&Value>,
    limit: usize,
    seen: &mut HashSet<String>,
) -> Vec<Value> {
    let Some(arr) = value.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut entries = Vec::new();
    for entry in arr {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let Some(id) = obj.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        if !is_uuid_lower(id) || !seen.insert(id.to_string()) {
            continue;
        }
        let mut out = serde_json::Map::new();
        out.insert("id".to_string(), Value::String(id.to_string()));
        out.insert("at".to_string(), read_category_time(obj.get("at")));
        out.insert(
            "keys".to_string(),
            Value::Object(read_category_keys(obj.get("keys"))),
        );
        entries.push(Value::Object(out));
        if entries.len() >= limit {
            break;
        }
    }
    entries
}

pub fn read_shared_category(raw: &Value) -> CoreResult<Value> {
    let empty = serde_json::Map::new();
    let obj = raw.as_object().unwrap_or(&empty);
    if let Some(ver) = obj.get("version").and_then(safe_integer_of) {
        if ver > SHARED_CATEGORY_VERSION as i64 {
            return Err(CoreError::InvalidInput(
                "This shared category was saved by a newer Noticas.".to_string(),
            ));
        }
    }
    let name = obj
        .get("name")
        .and_then(|v| v.as_str())
        .filter(|s| !js_trim(s).is_empty())
        .map(|s| truncate_utf16(s, 400))
        .unwrap_or_else(|| "Shared category".to_string());
    let icon = obj
        .get("icon")
        .and_then(|v| v.as_str())
        .filter(|s| utf16_len(s) <= 64)
        .map(|s| Value::String(s.to_string()))
        .unwrap_or(Value::Null);
    let at_obj = obj.get("at").and_then(|v| v.as_object());
    let mut at = serde_json::Map::new();
    at.insert(
        "name".to_string(),
        read_category_time(at_obj.and_then(|a| a.get("name"))),
    );
    at.insert(
        "icon".to_string(),
        read_category_time(at_obj.and_then(|a| a.get("icon"))),
    );
    let mut seen = HashSet::new();
    let lists = read_category_entries(obj.get("lists"), 30, &mut seen);
    let deleted = read_category_entries(obj.get("deleted"), 30, &mut seen);
    let mut out = serde_json::Map::new();
    out.insert(
        "version".to_string(),
        Value::Number(SHARED_CATEGORY_VERSION.into()),
    );
    out.insert("name".to_string(), Value::String(name));
    out.insert("icon".to_string(), icon);
    out.insert("at".to_string(), Value::Object(at));
    out.insert("lists".to_string(), Value::Array(lists));
    out.insert("deleted".to_string(), Value::Array(deleted));
    Ok(Value::Object(out))
}
