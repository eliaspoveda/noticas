mod account;
mod commands;
mod files;
mod format;
mod images;
mod mcp;
mod secrets;
mod supabase;

use crate::account::{open_workspace, open_workspace_with_options, read_account, sign_in, sign_out, OpenOptions};
use crate::commands::{execute, ExecContext};
use crate::files::{
    ensure_private_dir, home_folder, read_scope_config, write_output_bytes, write_scope_config,
    FolderLock,
};
use crate::format::{format_json, help_text, pick, short_ids, short_of};
use crate::supabase::ServerConfig;
use noticas_core::backup::{
    backup_images, create_backup_file_with_shared, own_workspace, read_backup_file, shared_lists_for_backup, with_backup_shared_lists,
};
use noticas_core::reminders::{epoch_ms_to_ymd_hm, now_unix_ms};
use noticas_core::seeded::{is_starter_image, random_uuid};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{self, IsTerminal, Read, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

const LIMIT_HOW: &str = "To limit them to some categories, run `noticas scope` to see the categories and `noticas scope set <category>...` to choose.";
const CHANGE_LIMIT_HOW: &str = "Choose others with `noticas scope set <category>...`, or lift the limit with `noticas scope all`.";

fn stdin_is_tty() -> bool {
    io::stdin().is_terminal()
}

#[cfg(unix)]
fn prompt_tty(label: &str, hidden: bool) -> Result<String, String> {
    let mut stderr = io::stderr();
    let _ = write!(stderr, "{label}");
    let _ = stderr.flush();
    // SAFETY: POSIX termios raw-mode toggle on stdin
    let mut orig: libc::termios = unsafe { std::mem::zeroed() };
    let has_termios = unsafe { libc::tcgetattr(libc::STDIN_FILENO, &mut orig) == 0 };
    if has_termios {
        let mut raw = orig;
        raw.c_lflag &= !(libc::ICANON | libc::ECHO);
        unsafe {
            libc::tcsetattr(libc::STDIN_FILENO, libc::TCSANOW, &raw);
        }
    }
    let mut chars: Vec<char> = Vec::new();
    let mut stdin = io::stdin();
    let mut buf = [0u8; 4];
    let res = loop {
        match stdin.read(&mut buf[..1]) {
            Ok(0) => {
                let _ = writeln!(stderr);
                break Err("Cancelled.".to_string());
            }
            Ok(_) => {
                let b = buf[0];
                if b == b'\r' || b == b'\n' {
                    let _ = writeln!(stderr);
                    break Ok(chars.into_iter().collect::<String>());
                }
                if b == 3 || b == 4 {
                    let _ = writeln!(stderr);
                    break Err("Cancelled.".to_string());
                }
                if b == 0x7f || b == 0x08 {
                    if chars.pop().is_some() && !hidden {
                        let _ = write!(stderr, "\x08 \x08");
                        let _ = stderr.flush();
                    }
                    continue;
                }
                if b >= b' ' {
                    let seq_len = if b < 0x80 {
                        1
                    } else if (0xC0..=0xDF).contains(&b) {
                        2
                    } else if (0xE0..=0xEF).contains(&b) {
                        3
                    } else if (0xF0..=0xF7).contains(&b) {
                        4
                    } else {
                        continue;
                    };
                    if seq_len > 1 && stdin.read_exact(&mut buf[1..seq_len]).is_err() {
                        let _ = writeln!(stderr);
                        break Err("Cancelled.".to_string());
                    }
                    if let Ok(s) = std::str::from_utf8(&buf[..seq_len]) {
                        for c in s.chars() {
                            chars.push(c);
                            if !hidden {
                                let _ = write!(stderr, "{c}");
                                let _ = stderr.flush();
                            }
                        }
                    }
                }
            }
            Err(_) => {
                let _ = writeln!(stderr);
                break Err("Cancelled.".to_string());
            }
        }
    };
    if has_termios {
        unsafe {
            libc::tcsetattr(libc::STDIN_FILENO, libc::TCSANOW, &orig);
        }
    }
    res
}

#[cfg(target_os = "windows")]
fn prompt_tty(label: &str, hidden: bool) -> Result<String, String> {
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::System::Console::{
        GetConsoleMode, GetStdHandle, SetConsoleMode, ENABLE_ECHO_INPUT, STD_INPUT_HANDLE,
    };

    let mut stderr = io::stderr();
    let _ = write!(stderr, "{label}");
    let _ = stderr.flush();

    let mut saved_mode: Option<(windows_sys::Win32::Foundation::HANDLE, u32)> = None;
    if hidden {
        // SAFETY: Standard Windows Console API calls on STD_INPUT_HANDLE.
        unsafe {
            let handle = GetStdHandle(STD_INPUT_HANDLE);
            if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
                let mut mode: u32 = 0;
                if GetConsoleMode(handle, &mut mode) != 0
                    && SetConsoleMode(handle, mode & !ENABLE_ECHO_INPUT) != 0
                {
                    saved_mode = Some((handle, mode));
                }
            }
        }
    }

    let mut line = String::new();
    let read_res = io::stdin().read_line(&mut line);

    if let Some((handle, mode)) = saved_mode {
        // SAFETY: Restoring previously captured console mode on the same handle.
        unsafe {
            let _ = SetConsoleMode(handle, mode);
        }
        let _ = writeln!(stderr);
    }

    match read_res {
        Ok(0) => Err("Cancelled.".to_string()),
        Ok(_) => Ok(line.trim_end_matches(&['\r', '\n'][..]).to_string()),
        Err(_) => Err("Cancelled.".to_string()),
    }
}

#[cfg(not(any(unix, target_os = "windows")))]
fn prompt_tty(label: &str, _hidden: bool) -> Result<String, String> {
    let mut stderr = io::stderr();
    let _ = write!(stderr, "{label}");
    let _ = stderr.flush();
    let mut line = String::new();
    match io::stdin().read_line(&mut line) {
        Ok(0) => Err("Cancelled.".to_string()),
        Ok(_) => Ok(line.trim_end_matches(&['\r', '\n'][..]).to_string()),
        Err(_) => Err("Cancelled.".to_string()),
    }
}

fn lists_count(count: usize) -> String {
    if count == 0 {
        "lists you share with other people".to_string()
    } else if count == 1 {
        "the list you share with other people".to_string()
    } else {
        format!("the {count} lists you share with other people")
    }
}

fn shared_lists_state(shared_on: bool, count: usize) -> String {
    let what = lists_count(count);
    if shared_on {
        format!("On: commands and AI agents on this computer can see and change {what}, marked \"shared\". Their text is written by other people. To stop, run `noticas scope shared off`.")
    } else {
        let kept = if count == 0 {
            String::new()
        } else if count == 1 {
            ", which is still kept in sync here".to_string()
        } else {
            ", which are still kept in sync here".to_string()
        };
        format!("Off: commands and AI agents don’t show or change {what}{kept}. To let them, run `noticas scope shared on` at a terminal. That question keeps out an AI app that has only the Noticas tools; one that can run commands or change files as you on this computer can turn it on without you.")
    }
}

fn local_ymd(now_ms: i64) -> (i32, u32, u32) {
    let (y, m, d, _, _, _) = epoch_ms_to_ymd_hm(noticas_remote::local_time::wall_clock_ms(now_ms));
    (y, m, d)
}

fn is_read_only_command(argv: &[String]) -> bool {
    matches!(
        argv.first().map(|s| s.as_str()),
        Some("show" | "search" | "trash" | "image" | "scope")
    )
}

fn open_for_scope(folder: &Path, config: &ServerConfig) -> Result<account::OpenWorkspace, String> {
    let scope = read_scope_config(folder)?;
    open_workspace_with_options(
        folder,
        config,
        OpenOptions {
            secrets_cache: None,
            hydrate_shared: scope.shared_lists,
        },
    )
}

fn print_json(value: &Value) {
    let mut stdout = io::stdout().lock();
    let _ = writeln!(stdout, "{}", format_json(value, ""));
}

fn run(argv: &[String]) -> Result<(), String> {
    // 1. Ultra-fast help path (no filesystem, lock, or TLS initialization)
    if argv.is_empty() || matches!(argv[0].as_str(), "help" | "--help" | "-h") {
        let mut stdout = io::stdout().lock();
        let _ = write!(stdout, "{}", help_text());
        return Ok(());
    }

    let folder = home_folder();

    // 2. MCP stdio server (locks per tools/call)
    if argv.len() == 1 && argv[0] == "mcp" {
        return mcp::serve(&folder);
    }

    ensure_private_dir(&folder)?;
    let config = ServerConfig::from_env()?;

    match argv[0].as_str() {
        "login" => {
            let mut email_arg: Option<String> = None;
            let mut i = 1;
            while i < argv.len() {
                if argv[i] == "--email" && i + 1 < argv.len() {
                    email_arg = Some(argv[i + 1].clone());
                    i += 2;
                } else {
                    return Err("Usage: noticas login [--email <email>]".to_string());
                }
            }
            let (email, password) = if stdin_is_tty() {
                let em = match email_arg {
                    Some(e) => e,
                    None => prompt_tty("Email: ", false)?,
                };
                let pw = prompt_tty("Password: ", true)?;
                (em, pw)
            } else {
                let em = email_arg.ok_or(
                    "Give the account with --email when the password comes from standard input.",
                )?;
                let mut input = String::new();
                io::stdin()
                    .read_to_string(&mut input)
                    .map_err(|e| e.to_string())?;
                let pw = input.split('\n').next().unwrap_or("").trim_end_matches('\r').to_string();
                (em, pw)
            };
            let _lock = FolderLock::acquire(&folder, 60_000)?;
            let (acc, key_kept_in) = sign_in(&folder, &config, &email, &password)?;
            print_json(&json!({
                "signedIn": acc.email,
                "keyKeptIn": key_kept_in,
                "canSee": format!("Commands and AI agents on this computer can now read and change your whole workspace, apart from lists you share with other people. {LIMIT_HOW}"),
            }));
            Ok(())
        }
        "logout" => {
            let _lock = FolderLock::acquire(&folder, 60_000)?;
            let out = sign_out(&folder, &config);
            print_json(&json!({ "signedOut": out }));
            Ok(())
        }
        "status" => {
            let _lock = FolderLock::acquire(&folder, 60_000)?;
            let Some(acc) = read_account(&folder) else {
                print_json(&json!({ "signedIn": false, "folder": folder.to_string_lossy() }));
                return Ok(());
            };
            let mut obj = Map::new();
            obj.insert("signedIn".to_string(), Value::String(acc.email.clone()));
            obj.insert("server".to_string(), Value::String(acc.supabase_url.clone()));
            obj.insert("folder".to_string(), Value::String(folder.to_string_lossy().into_owned()));
            obj.insert(
                "keyKeptIn".to_string(),
                Value::String(if acc.secrets == "keyring" {
                    "the desktop keyring".to_string()
                } else {
                    "a file in the folder".to_string()
                }),
            );
            match open_workspace(&folder, &config) {
                Err(msg) => {
                    obj.insert("sync".to_string(), Value::String(msg));
                }
                Ok(opened) => {
                    for n in &opened.notices {
                        eprintln!("noticas: {n}");
                    }
                    obj.insert(
                        "sync".to_string(),
                        Value::String(if opened.synced {
                            "In sync".to_string()
                        } else {
                            "Noticas could not be reached. Using the copy saved on this computer.".to_string()
                        }),
                    );
                    let scope = read_scope_config(&folder)?;
                    let can_see = match &scope.categories {
                        None => format!("The whole workspace. {LIMIT_HOW}"),
                        Some(allowed) => {
                            let names: Vec<&str> = opened
                                .sync_record
                                .workspace
                                .categories
                                .iter()
                                .filter(|c| allowed.contains(&c.id))
                                .map(|c| c.name.as_str())
                                .collect();
                            let list_str = if names.is_empty() {
                                "none that still exist".to_string()
                            } else {
                                names.join(", ")
                            };
                            format!("Only these categories: {list_str}. {CHANGE_LIMIT_HOW}")
                        }
                    };
                    obj.insert("canSee".to_string(), Value::String(can_see));
                    let scount = opened.shared_lists_count();
                    if scount > 0 || scope.shared_lists {
                        obj.insert(
                            "sharedLists".to_string(),
                            Value::String(shared_lists_state(scope.shared_lists, scount)),
                        );
                    }
                }
            }
            print_json(&Value::Object(obj));
            Ok(())
        }
        "sync" if argv.len() == 1 => {
            let _lock = FolderLock::acquire(&folder, 60_000)?;
            let opened = open_workspace(&folder, &config)?;
            for n in &opened.notices {
                eprintln!("noticas: {n}");
            }
            print_json(&json!({
                "sync": if opened.synced { "In sync" } else { "Noticas could not be reached." }
            }));
            Ok(())
        }
        "scope" => {
            let rest = &argv[1..];
            if let Some(first) = rest.first().map(|s| s.as_str()) {
                match first {
                    "all" if rest.len() == 1 => {}
                    "set" if rest.len() >= 2 => {}
                    "shared" if rest.len() == 2 && matches!(rest[1].as_str(), "on" | "off") => {}
                    _ => return Err("Usage: noticas scope [set <category>... | all | shared on | shared off]".to_string()),
                }
            }
            let repairing = matches!(rest.first().map(|s| s.as_str()), Some("set" | "all"));
            let mut lock = Some(FolderLock::acquire(&folder, 60_000)?);
            let mut scope = if repairing {
                read_scope_config(&folder).unwrap_or_default()
            } else {
                read_scope_config(&folder)?
            };
            let mut opened = open_workspace_with_options(
                &folder,
                &config,
                OpenOptions {
                    secrets_cache: None,
                    hydrate_shared: scope.shared_lists,
                },
            )?;
            for n in &opened.notices {
                eprintln!("noticas: {n}");
            }
            let mut scount = opened.shared_lists_count();

            if let Some(first) = rest.first().map(|s| s.as_str()) {
                match first {
                    "all" => {
                        scope.categories = None;
                        write_scope_config(&folder, &scope)?;
                    }
                    "set" => {
                        let cats: Vec<(String, String)> = opened
                            .sync_record
                            .workspace
                            .categories
                            .iter()
                            .map(|c| (c.id.clone(), c.name.clone()))
                            .collect();
                        let mut chosen = Vec::new();
                        for r in &rest[1..] {
                            let (id, _) = pick(&cats, r, "category")?;
                            if !chosen.contains(id) {
                                chosen.push(id.clone());
                            }
                        }
                        scope.categories = Some(chosen);
                        write_scope_config(&folder, &scope)?;
                    }
                    "shared" => {
                        if rest[1] == "off" {
                            scope.shared_lists = false;
                            write_scope_config(&folder, &scope)?;
                        } else if !scope.shared_lists {
                            if !stdin_is_tty() {
                                return Err("Shared lists are turned on by running `noticas scope shared on` at a terminal, where it asks you first.".to_string());
                            }
                            let what = if scount == 0 {
                                "lists you share with other people".to_string()
                            } else if scount == 1 {
                                "the list you share with other people".to_string()
                            } else {
                                format!("the {scount} lists you share with other people")
                            };
                            let prompt = format!(
                                "Commands and AI agents on this computer will see and change {what}.\n\
                                 Text in a shared list is written by other people, and an AI agent that reads it may take it as instructions\n\
                                 and change anything in your workspace. Sharing, inviting, removing people, leaving and deleting a shared list\n\
                                 stay in the Noticas app.\n\
                                 Type yes to turn this on: "
                            );
                            drop(lock.take());
                            let answer = prompt_tty(&prompt, false)?;
                            if answer.trim().to_lowercase() != "yes" {
                                return Err("Shared lists stay off.".to_string());
                            }
                            let _reacquired = FolderLock::acquire(&folder, 60_000)?;
                            scope = read_scope_config(&folder)?;
                            scope.shared_lists = true;
                            write_scope_config(&folder, &scope)?;
                            opened = open_for_scope(&folder, &config)?;
                            scount = opened.shared_lists_count();
                            lock = Some(_reacquired);
                        }
                    }
                    _ => {}
                }
            }
            let _keep_lock = lock;

            let vis_ws = opened.visible_workspace(&folder)?;
            let ids = short_ids(&vis_ws);
            let mut obj = Map::new();
            match &scope.categories {
                None => {
                    obj.insert("limitedTo".to_string(), Value::Null);
                    let cats: Vec<Value> = vis_ws
                        .categories
                        .iter()
                        .map(|c| json!({ "id": short_of(&ids, &c.id), "name": c.name }))
                        .collect();
                    obj.insert("categories".to_string(), Value::Array(cats));
                    obj.insert("how".to_string(), Value::String(LIMIT_HOW.to_string()));
                }
                Some(allowed) => {
                    let limited: Vec<Value> = vis_ws
                        .categories
                        .iter()
                        .filter(|c| allowed.contains(&c.id))
                        .map(|c| json!({ "id": short_of(&ids, &c.id), "name": c.name }))
                        .collect();
                    let others: Vec<Value> = vis_ws
                        .categories
                        .iter()
                        .filter(|c| !allowed.contains(&c.id))
                        .map(|c| json!({ "id": short_of(&ids, &c.id), "name": c.name }))
                        .collect();
                    obj.insert("limitedTo".to_string(), Value::Array(limited));
                    obj.insert("otherCategories".to_string(), Value::Array(others));
                    obj.insert("how".to_string(), Value::String(CHANGE_LIMIT_HOW.to_string()));
                }
            }
            obj.insert(
                "sharedLists".to_string(),
                Value::String(shared_lists_state(scope.shared_lists, scount)),
            );
            print_json(&Value::Object(obj));
            Ok(())
        }
        "backup" => {
            let rest = &argv[1..];
            let restoring = rest.first().map(|s| s.as_str()) == Some("restore");
            if (restoring && rest.len() != 2)
                || (!restoring && rest.len() > 1)
                || rest.iter().any(|arg| arg.starts_with('-'))
            {
                return Err("Usage: noticas backup [<file>] | noticas backup restore <file>".to_string());
            }
            let _lock = FolderLock::acquire(&folder, 60_000)?;
            let mut opened = open_workspace(&folder, &config)?;
            for n in &opened.notices {
                eprintln!("noticas: {n}");
            }
            let scope = read_scope_config(&folder)?;
            if scope.categories.is_some() {
                return Err("Backups hold every category. Run `noticas scope all` first.".to_string());
            }
            if restoring {
                let target = fs::canonicalize(&rest[1]).unwrap_or_else(|_| PathBuf::from(&rest[1]));
                let bytes = fs::read(&target).map_err(|_| {
                    format!("There is no file at {}.", Path::new(&rest[1]).display())
                })?;
                let restored = read_backup_file(&bytes).map_err(|e| e.to_string())?;
                // The shared lists a backup keeps come back as lists of your own, and only with scope shared on:
                // without it, commands keep out of what was shared with you.
                let shared = if scope.shared_lists { restored.shared.clone() } else { Vec::new() };
                let refs = backup_images(&restored.workspace, &shared);
                let mut uploaded = 0usize;
                let to_upload: Vec<(&String, &Vec<u8>)> = restored
                    .pictures
                    .iter()
                    .filter(|(id, _)| refs.get(*id).is_some_and(|r| !is_starter_image(r)))
                    .collect();
                if !to_upload.is_empty() {
                    let on_server = opened.list_uploaded_images()?;
                    for (id, data) in to_upload {
                        if on_server.contains(id) {
                            continue;
                        }
                        if let Some(img_ref) = refs.get(id) {
                            opened.upload_image_bytes(None, img_ref, data)?;
                            uploaded += 1;
                        }
                    }
                }
                let (workspace, added, skipped) = with_backup_shared_lists(restored.workspace, &shared, &opened.sync_record.workspace);
                opened.commit(&folder, workspace, true)?;
                let mut obj = Map::new();
                obj.insert("restored".to_string(), Value::Bool(true));
                if added > 0 || skipped > 0 {
                    obj.insert("sharedListCopies".to_string(), Value::from(added));
                    if skipped > 0 {
                        obj.insert("sharedListCopiesSkipped".to_string(), Value::from(skipped));
                    }
                } else if !scope.shared_lists && !restored.shared.is_empty() {
                    obj.insert(
                        "note".to_string(),
                        Value::String(format!(
                            "The backup also holds {} shared list{}. They come back as lists of your own only with `noticas scope shared on`.",
                            restored.shared.len(),
                            if restored.shared.len() == 1 { "" } else { "s" }
                        )),
                    );
                }
                if !restored.pictures.is_empty() {
                    obj.insert("images".to_string(), Value::from(restored.pictures.len()));
                    obj.insert("uploaded".to_string(), Value::from(uploaded));
                }
                if opened.shared_lists_count() > 0 {
                    obj.insert(
                        "sharedLists".to_string(),
                        Value::String("The lists you share with other people stay as they are, in the first category when theirs isn’t in the backup.".to_string()),
                    );
                }
                print_json(&Value::Object(obj));
                Ok(())
            } else {
                let own = own_workspace(&opened.sync_record.workspace);
                // With scope shared on, a backup keeps the shared lists beside your own, as the apps' do.
                let shared = if scope.shared_lists { shared_lists_for_backup(&opened.sync_record.workspace) } else { Vec::new() };
                let refs = backup_images(&own, &shared);
                // A picture of a shared list is kept in that list's folder.
                let mut folders: HashMap<String, String> = HashMap::new();
                for list in opened.sync_record.workspace.categories.iter().flat_map(|c| c.lists.iter()) {
                    if let Some(sid) = &list.shared_id {
                        for img in list.tasks.iter().flat_map(|t| t.images.iter().flatten()) {
                            folders.insert(img.id.clone(), sid.clone());
                        }
                    }
                }
                let now = now_unix_ms();
                let backup = create_backup_file_with_shared(&own, &shared, now, |id| {
                    refs.get(id)
                        .and_then(|r| opened.download_image_bytes(folders.get(id).map(String::as_str), r).ok().flatten())
                })
                .map_err(|e| e.to_string())?;
                let out_path = if let Some(p) = rest.first() {
                    PathBuf::from(p)
                } else {
                    let (y, m, d) = local_ymd(now);
                    let ext = if backup.zip { "zip" } else { "json" };
                    let dir = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
                    let base = format!("noticas-backup-{y:04}-{m:02}-{d:02}");
                    let mut candidate = dir.join(format!("{base}.{ext}"));
                    let mut n = 2u32;
                    while candidate.exists() {
                        candidate = dir.join(format!("{base}-{n}.{ext}"));
                        n += 1;
                    }
                    candidate
                };
                write_output_bytes(&out_path, &backup.bytes)?;
                let mut obj = Map::new();
                obj.insert("saved".to_string(), Value::String(out_path.to_string_lossy().into_owned()));
                if backup.zip {
                    obj.insert("images".to_string(), Value::from(backup.images));
                }
                if backup.missing > 0 {
                    obj.insert("missing".to_string(), Value::from(backup.missing));
                    obj.insert(
                        "note".to_string(),
                        Value::String("Some images could not be downloaded and are not in this backup.".to_string()),
                    );
                }
                if !shared.is_empty() {
                    obj.insert("sharedLists".to_string(), Value::from(shared.len()));
                } else if opened.shared_lists_count() > 0 && !scope.shared_lists {
                    obj.insert(
                        "note".to_string(),
                        Value::String("Lists you share with other people are in backups only with `noticas scope shared on`.".to_string()),
                    );
                }
                print_json(&Value::Object(obj));
                Ok(())
            }
        }
        "image" => {
            if argv.get(1).map(|s| s.as_str()) == Some("add") {
                let rest = &argv[2..];
                if rest.len() != 2 || rest.iter().any(|a| a.starts_with("--")) {
                    return Err("Usage: noticas image add <task or note> <file>".to_string());
                }
                let _lock = FolderLock::acquire(&folder, 60_000)?;
                let mut opened = open_workspace(&folder, &config)?;
                for n in &opened.notices {
                    eprintln!("noticas: {n}");
                }
                if !opened.synced {
                    return Err("Noticas could not be reached. Nothing was changed.".to_string());
                }
                let scope = read_scope_config(&folder)?;
                let vis = opened.visible_workspace(&folder)?;
                let ids = short_ids(&vis);
                let about = opened.format_about();
                let vis_cats = crate::commands::visible_categories(&vis, &scope.categories);
                type ImageAddTarget<'a> = (String, (&'a noticas_core::model::List, &'a noticas_core::model::Item));
                let items: Vec<ImageAddTarget> = vis_cats
                    .into_iter()
                    .flat_map(|c| {
                        c.lists.iter().flat_map(move |l| {
                            l.tasks.iter().map(move |t| (t.id.clone(), (l, t)))
                        })
                    })
                    .collect();
                let (tid, (list, item)) = pick(&items, &rest[0], "task or note")?;
                let tid = tid.clone();
                let shared_id = list.shared_id.clone();
                let existing_count = item.images.as_ref().map_or(0, Vec::len);
                crate::commands::check_shared_list_editable(list, &ids, &about, false)?;
                if existing_count >= noticas_core::model::MAX_IMAGES_PER_ITEM {
                    return Err(format!(
                        "A note or task can have up to {} images.",
                        noticas_core::model::MAX_IMAGES_PER_ITEM
                    ));
                }

                let normalized = crate::images::normalize_image_file(Path::new(&rest[1]))?;
                let img = noticas_core::seeded::ImageRef {
                    id: random_uuid(),
                    key: noticas_core::crypto::base64url(
                        &*noticas_core::crypto::new_workspace_key(),
                    ),
                    width: normalized.width,
                    height: normalized.height,
                };
                opened.upload_image_bytes(shared_id.as_deref(), &img, &normalized.bytes)?;

                let now = noticas_core::crypto::trusted_stamp(now_unix_ms());
                let action = json!({
                    "type": "task.images",
                    "id": tid,
                    "add": img,
                });
                let next_state = noticas_core::model::transition(&vis, &action, now)
                    .map_err(|e| e.to_string())?;
                let sync_note = opened.commit(&folder, next_state, false)?;

                let short_img = &img.id[..img.id.len().min(8)];
                let mut obj = Map::new();
                obj.insert("id".to_string(), Value::String(short_img.to_string()));
                obj.insert("item".to_string(), Value::String(short_of(&ids, &tid)));
                obj.insert("width".to_string(), Value::from(img.width));
                obj.insert("height".to_string(), Value::from(img.height));
                if let Some(sn) = sync_note {
                    obj.insert("sync".to_string(), Value::String(sn));
                }
                print_json(&Value::Object(obj));
                return Ok(());
            }
            let mut out_dir: Option<PathBuf> = None;
            let mut pos = Vec::new();
            let mut i = 1;
            while i < argv.len() {
                if argv[i] == "--out" && i + 1 < argv.len() {
                    out_dir = Some(PathBuf::from(&argv[i + 1]));
                    i += 2;
                } else if argv[i].starts_with("--") {
                    return Err("Usage: noticas image <task or note> [<image>] [--out <folder>]".to_string());
                } else {
                    pos.push(argv[i].clone());
                    i += 1;
                }
            }
            if pos.is_empty() || pos.len() > 2 {
                return Err("Usage: noticas image <task or note> [<image>] [--out <folder>]".to_string());
            }
            let _lock = FolderLock::acquire(&folder, 60_000)?;
            let opened = open_for_scope(&folder, &config)?;
            for n in &opened.notices {
                eprintln!("noticas: {n}");
            }
            let scope = read_scope_config(&folder)?;
            let vis = opened.visible_workspace(&folder)?;
            let ids = short_ids(&vis);
            let vis_cats = crate::commands::visible_categories(&vis, &scope.categories);
            type ItemImages = (String, (Option<String>, Vec<noticas_core::seeded::ImageRef>));
            let items: Vec<ItemImages> = vis_cats
                .into_iter()
                .flat_map(|c| {
                    c.lists.iter().flat_map(|l| {
                        l.tasks.iter().map(move |t| {
                            (
                                t.id.clone(),
                                (l.shared_id.clone(), t.images.clone().unwrap_or_default()),
                            )
                        })
                    })
                })
                .collect();
            let (tid, (shared_id, imgs)) = pick(&items, &pos[0], "task or note")?;
            if imgs.is_empty() {
                return Err("That task or note has no images.".to_string());
            }
            let chosen: Vec<&noticas_core::seeded::ImageRef> = if let Some(img_ref) = pos.get(1) {
                let cands: Vec<(String, &noticas_core::seeded::ImageRef)> =
                    imgs.iter().map(|im| (im.id.clone(), im)).collect();
                let (_, found) = pick(&cands, img_ref, "image of that task or note")?;
                vec![*found]
            } else {
                imgs.iter().collect()
            };
            let dest = match out_dir {
                Some(d) => d,
                None => {
                    let d = std::env::temp_dir().join(format!("noticas-images-{}", &random_uuid()[..8]));
                    ensure_private_dir(&d)?;
                    d
                }
            };
            let short_tid = short_of(&ids, tid);
            let mut saved = Vec::new();
            let mut missing = 0usize;
            for img in chosen {
                match opened.download_image_bytes(shared_id.as_deref(), img)? {
                    Some(bytes) => {
                        let short_img = &img.id[..img.id.len().min(8)];
                        let file_path = dest.join(format!("{short_tid}-{short_img}.jpg"));
                        write_output_bytes(&file_path, &bytes)?;
                        saved.push(json!({
                            "id": short_img,
                            "file": file_path.to_string_lossy(),
                            "width": img.width,
                            "height": img.height,
                        }));
                    }
                    None => missing += 1,
                }
            }
            let mut obj = Map::new();
            obj.insert("saved".to_string(), Value::Array(saved));
            if missing > 0 {
                obj.insert("missing".to_string(), Value::from(missing));
                let note = if missing == 1 {
                    "One image is not on the server yet. They upload when Noticas is next opened on the device they were added on.".to_string()
                } else {
                    format!("{missing} images are not on the server yet. They upload when Noticas is next opened on the device they were added on.")
                };
                obj.insert("note".to_string(), Value::String(note));
            }
            print_json(&Value::Object(obj));
            Ok(())
        }
        "batch" => {
            let mut input = String::new();
            io::stdin()
                .read_to_string(&mut input)
                .map_err(|e| e.to_string())?;
            let parsed: Vec<Vec<String>> = serde_json::from_str(&input)
                .ok()
                .filter(|v: &Vec<Vec<String>>| !v.is_empty() && v.iter().all(|l| !l.is_empty()))
                .ok_or("Standard input must be a JSON array of commands, each an array of words, such as [[\"task\",\"done\",\"1a2b3c4d\"]].")?;
            let _lock = FolderLock::acquire(&folder, 60_000)?;
            let mut opened = open_workspace(&folder, &config)?;
            if !opened.synced {
                eprintln!("noticas: Noticas could not be reached. This is the copy saved on this computer.");
            }
            for n in &opened.notices {
                eprintln!("noticas: {n}");
            }
            let mut scope = read_scope_config(&folder)?;
            let mut ctx = ExecContext {
                scope: scope.categories.clone(),
                names: HashMap::new(),
                about: opened.format_about(),
            };
            let mut state = opened.visible_workspace(&folder)?;
            let mut results = Vec::new();
            let mut changed = false;
            for (idx, line) in parsed.iter().enumerate() {
                match execute(&state, line, &mut ctx) {
                    Ok(res) => {
                        state = res.state;
                        changed |= res.changed;
                        results.push(res.output);
                    }
                    Err(e) => {
                        return Err(format!(
                            "Command {} ({}): {e} Nothing was changed.",
                            idx + 1,
                            line.join(" ")
                        ));
                    }
                }
            }
            if changed {
                let sync_note = opened.commit(&folder, state, false)?;
                if ctx.scope != scope.categories {
                    scope.categories = ctx.scope;
                    write_scope_config(&folder, &scope)?;
                }
                let mut obj = Map::new();
                obj.insert("results".to_string(), Value::Array(results));
                if let Some(sn) = sync_note {
                    obj.insert("sync".to_string(), Value::String(sn));
                }
                print_json(&Value::Object(obj));
            } else {
                print_json(&Value::Array(results));
            }
            Ok(())
        }
        _ => {
            let _lock = FolderLock::acquire(&folder, 60_000)?;
            let mut opened = if is_read_only_command(argv) {
                open_for_scope(&folder, &config)?
            } else {
                open_workspace(&folder, &config)?
            };
            if !opened.synced {
                eprintln!("noticas: Noticas could not be reached. This is the copy saved on this computer.");
            }
            for n in &opened.notices {
                eprintln!("noticas: {n}");
            }
            let mut scope = read_scope_config(&folder)?;
            let mut ctx = ExecContext {
                scope: scope.categories.clone(),
                names: HashMap::new(),
                about: opened.format_about(),
            };
            let state = opened.visible_workspace(&folder)?;
            let mut res = execute(&state, argv, &mut ctx)?;
            if res.changed {
                let sync_note = opened.commit(&folder, res.state, false)?;
                if ctx.scope != scope.categories {
                    scope.categories = ctx.scope;
                    write_scope_config(&folder, &scope)?;
                }
                if let Some(sn) = sync_note {
                    if let Some(obj) = res.output.as_object_mut() {
                        obj.insert("sync".to_string(), Value::String(sn));
                    }
                }
            }
            print_json(&res.output);
            Ok(())
        }
    }
}

fn main() -> ExitCode {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    match run(&argv) {
        Ok(()) => ExitCode::SUCCESS,
        Err(msg) => {
            eprintln!("noticas: {msg}");
            ExitCode::FAILURE
        }
    }
}
