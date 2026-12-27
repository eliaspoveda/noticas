use super::{file_stamp_opt, write_atomic, MAX_CACHED_STORES};
use crate::runtime::{hold, runtime};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::Path;

pub(super) const THEME_PREFS_VERSION: u8 = 2;

fn default_theme_version() -> u8 {
    1
}

fn default_corners() -> String {
    "theme".to_string()
}

fn default_font() -> String {
    "theme".to_string()
}

pub(super) fn is_valid_mode(mode: &str) -> bool {
    matches!(mode, "auto" | "light" | "dark")
}

pub(super) fn is_valid_corners(corners: &str) -> bool {
    matches!(corners, "theme" | "sharp" | "rounded" | "rounder")
}

pub(super) fn is_valid_font(font: &str) -> bool {
    matches!(font, "theme" | "mono" | "sans")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct ThemePrefs {
    #[serde(default = "default_theme_version")]
    pub(super) version: u8,
    pub(super) mode: String,
    pub(super) light: String,
    pub(super) dark: String,
    #[serde(default = "default_corners")]
    pub(super) corners: String,
    #[serde(default = "default_font")]
    pub(super) font: String,
}

impl Default for ThemePrefs {
    fn default() -> Self {
        Self {
            version: THEME_PREFS_VERSION,
            mode: "auto".to_string(),
            light: "noticas-light".to_string(),
            dark: "noticas-dark".to_string(),
            corners: default_corners(),
            font: default_font(),
        }
    }
}

pub(crate) fn read_theme(dir: &Path) -> ThemePrefs {
    let p = dir.join("theme.json");
    let stamp = file_stamp_opt(&p);
    {
        let guard = hold(&runtime().theme_cache);
        if let Some((cached_stamp, prefs)) = guard.as_ref().and_then(|m| m.get(dir)) {
            if *cached_stamp == stamp {
                return prefs.clone();
            }
        }
    }
    let mut prefs = if stamp.is_some() {
        fs::read_to_string(&p)
            .ok()
            .and_then(|s| serde_json::from_str::<ThemePrefs>(&s).ok())
            .unwrap_or_default()
    } else {
        ThemePrefs::default()
    };
    if prefs.version < THEME_PREFS_VERSION {
        let defaults = ThemePrefs::default();
        prefs.light = defaults.light;
        prefs.dark = defaults.dark;
        prefs.corners = defaults.corners;
        prefs.font = defaults.font;
        prefs.version = THEME_PREFS_VERSION;
    }
    if !is_valid_mode(&prefs.mode) {
        prefs.mode = "auto".to_string();
    }
    if !is_valid_corners(&prefs.corners) {
        prefs.corners = default_corners();
    }
    if !is_valid_font(&prefs.font) {
        prefs.font = default_font();
    }
    let mut guard = hold(&runtime().theme_cache);
    let map = guard.get_or_insert_with(HashMap::new);
    if !map.contains_key(dir) && map.len() >= MAX_CACHED_STORES {
        if let Some(evict) = map.keys().next().cloned() {
            map.remove(&evict);
        }
    }
    map.insert(dir.to_path_buf(), (stamp, prefs.clone()));
    prefs
}

pub(super) fn write_theme(dir: &Path, theme: &ThemePrefs) -> Result<(), String> {
    let text = serde_json::to_string(theme).map_err(|e| e.to_string())?;
    let p = dir.join("theme.json");
    write_atomic(&p, text.as_bytes())?;
    let stamp = file_stamp_opt(&p);
    let mut guard = hold(&runtime().theme_cache);
    let map = guard.get_or_insert_with(HashMap::new);
    map.insert(dir.to_path_buf(), (stamp, theme.clone()));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::transition_impl;
    use serde_json::Value;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("noticas-theme-test-{label}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn v1_theme_prefs_migrate_to_noticas_defaults_and_keep_mode() {
        let dir = temp_dir("migrate");
        fs::write(
            dir.join("theme.json"),
            r#"{"mode":"dark","light":"rose-pine","dark":"gruvbox","corners":"sharp","font":"mono"}"#,
        )
        .unwrap();

        let migrated = read_theme(&dir);
        assert_eq!(migrated.version, THEME_PREFS_VERSION);
        assert_eq!(migrated.mode, "dark");
        assert_eq!(migrated.light, "noticas-light");
        assert_eq!(migrated.dark, "noticas-dark");
        assert_eq!(migrated.corners, "theme");
        assert_eq!(migrated.font, "theme");

        // Subsequent appearance selection persists as v2 and is no longer reset.
        let res = transition_impl(
            dir.to_str().unwrap(),
            r#"{"type":"theme","mode":"dark","light":"noticas-light","dark":"gruvbox","corners":"sharp","font":"mono"}"#,
            0,
        );
        let parsed: Value = serde_json::from_str(&res).unwrap();
        assert_eq!(parsed["theme"]["dark"], "gruvbox");
        assert_eq!(parsed["theme"]["corners"], "sharp");
        assert_eq!(parsed["theme"]["font"], "mono");

        // Clear cache and re-read from disk to confirm persistence.
        hold(&runtime().theme_cache).as_mut().map(|m| m.remove(&dir));
        let reloaded = read_theme(&dir);
        assert_eq!(reloaded.version, THEME_PREFS_VERSION);
        assert_eq!(reloaded.mode, "dark");
        assert_eq!(reloaded.dark, "gruvbox");
        assert_eq!(reloaded.corners, "sharp");
        assert_eq!(reloaded.font, "mono");

        // Every corners choice is kept, and an unknown one leaves the last in place.
        for (sent, kept) in [("rounded", "rounded"), ("rounder", "rounder"), ("square", "rounder")] {
            transition_impl(
                dir.to_str().unwrap(),
                &format!(r#"{{"type":"theme","corners":"{sent}"}}"#),
                0,
            );
            hold(&runtime().theme_cache).as_mut().map(|m| m.remove(&dir));
            assert_eq!(read_theme(&dir).corners, kept);
        }

        // Unknown/downgraded v2 values on disk fall back to valid defaults when loaded.
        fs::write(
            dir.join("theme.json"),
            r#"{"version":2,"mode":"system","light":"proton-light","dark":"proton-dark","corners":"pill","font":"serif"}"#,
        )
        .unwrap();
        hold(&runtime().theme_cache).as_mut().map(|m| m.remove(&dir));
        let normalized = read_theme(&dir);
        assert_eq!(normalized.mode, "auto");
        assert_eq!(normalized.corners, "theme");
        assert_eq!(normalized.font, "theme");

        let _ = fs::remove_dir_all(&dir);
    }
}
