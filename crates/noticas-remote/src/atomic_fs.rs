use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_ATOMIC_TMP: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AtomicWriteOptions {
    pub fsync: bool,
    /// Optional Unix file mode (e.g. `0o600` for secret/private files).
    pub mode: Option<u32>,
    /// When true on Unix, creates missing parent directories with `0o700` permissions.
    pub private_parent_dir: bool,
}

impl Default for AtomicWriteOptions {
    fn default() -> Self {
        Self {
            fsync: true,
            mode: None,
            private_parent_dir: false,
        }
    }
}

pub fn ensure_private_dir(path: &Path) -> Result<(), String> {
    fs::create_dir_all(path)
        .map_err(|e| format!("Could not create folder {}: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

pub fn write_atomic_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    write_atomic_opts(path, bytes, AtomicWriteOptions::default())
}

pub fn write_atomic_private_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    write_atomic_opts(
        path,
        bytes,
        AtomicWriteOptions {
            fsync: true,
            mode: Some(0o600),
            private_parent_dir: true,
        },
    )
}

pub fn write_atomic_opts(
    path: &Path,
    bytes: &[u8],
    opts: AtomicWriteOptions,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            if opts.private_parent_dir {
                ensure_private_dir(parent)?;
            } else if !parent.exists() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
        }
    }

    let pid = std::process::id();
    let seq = NEXT_ATOMIC_TMP.fetch_add(1, Ordering::Relaxed);
    let tmp = PathBuf::from(format!("{}.{pid}.{seq}.tmp", path.display()));

    let write_res = (|| -> Result<(), std::io::Error> {
        let mut open_opts = OpenOptions::new();
        open_opts.write(true).create_new(true);
        #[cfg(unix)]
        if let Some(mode) = opts.mode {
            use std::os::unix::fs::OpenOptionsExt;
            open_opts.mode(mode);
        }
        let mut file = open_opts.open(&tmp)?;
        file.write_all(bytes)?;
        if opts.fsync {
            file.sync_all()?;
        }
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }

    #[cfg(unix)]
    if let Some(mode) = opts.mode {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(mode));
    }

    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }

    #[cfg(unix)]
    if opts.fsync {
        if let Some(parent) = path.parent() {
            let dir_path = if parent.as_os_str().is_empty() {
                Path::new(".")
            } else {
                parent
            };
            if let Ok(dir) = fs::File::open(dir_path) {
                let _ = dir.sync_all();
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use noticas_core::seeded::random_uuid;

    #[test]
    fn atomic_writes_create_parents_overwrite_cleanly_and_apply_unix_modes() {
        let base = std::env::temp_dir().join(format!("noticas-atomic-fs-{}", random_uuid()));
        let nested = base.join("sub").join("state.json");
        write_atomic_bytes(&nested, b"first").unwrap();
        assert_eq!(fs::read(&nested).unwrap(), b"first");

        write_atomic_opts(
            &nested,
            b"second",
            AtomicWriteOptions {
                fsync: false,
                mode: None,
                private_parent_dir: false,
            },
        )
        .unwrap();
        assert_eq!(fs::read(&nested).unwrap(), b"second");

        let secret = base.join("priv").join("secret.key");
        write_atomic_private_bytes(&secret, b"top-secret").unwrap();
        assert_eq!(fs::read(&secret).unwrap(), b"top-secret");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let file_mode = fs::metadata(&secret).unwrap().permissions().mode() & 0o777;
            let dir_mode = fs::metadata(secret.parent().unwrap())
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(file_mode, 0o600);
            assert_eq!(dir_mode, 0o700);
        }

        // No leftover .tmp files
        for dir in [base.join("sub"), base.join("priv")] {
            let leftovers: Vec<_> = fs::read_dir(&dir)
                .unwrap()
                .flatten()
                .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
                .collect();
            assert!(leftovers.is_empty(), "unexpected tmp files: {leftovers:?}");
        }

        let _ = fs::remove_dir_all(&base);
    }
}
