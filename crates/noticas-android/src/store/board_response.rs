use super::{
    local_unreadable, read_theme, sync_trouble, AccountState, LocalStore, ThemePrefs,
};
use noticas_core::model::{has_local_user_content, import_prompt_eligible, own_item_count, Workspace};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::Path;

#[derive(Serialize)]
struct PendingReminderItem<'a> {
    id: &'a str,
    title: String,
    details: String,
    date: &'a str,
    time: &'a str,
}

#[derive(Serialize)]
struct ShareTargetItem<'a> {
    id: &'a str,
    label: &'a str,
    #[serde(rename = "longLabel")]
    long_label: String,
}

#[derive(Serialize)]
struct ResponseHeader<'a> {
    ok: bool,
    #[serde(rename = "signedIn")]
    signed_in: bool,
    #[serde(rename = "localMode")]
    local_mode: bool,
    email: &'a str,
    #[serde(rename = "accountName")]
    account_name: &'a str,
    #[serde(rename = "accountId")]
    account_id: &'a str,
    #[serde(rename = "hasPendingSync")]
    has_pending_sync: bool,
    stamp: u64,
    #[serde(rename = "syncStatus")]
    sync_status: &'a str,
    #[serde(rename = "syncError")]
    sync_error: String,
    #[serde(rename = "sessionEnded")]
    session_ended: bool,
    theme: ThemePrefs,
    notices: Vec<Value>,
}

fn response_header<'a>(
    dir: &Path,
    store: &LocalStore,
    acc: Option<&'a AccountState>,
    sync_status: &'a str,
    theme: ThemePrefs,
) -> ResponseHeader<'a> {
    let account_name = acc
        .and_then(|a| a.session.get("user"))
        .and_then(|u| u.get("user_metadata"))
        .and_then(|m| m.get("noticas_name"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .unwrap_or("");
    let unreadable = local_unreadable();
    let trouble = sync_trouble();
    let effective_status = if unreadable.is_some() || trouble.is_some() {
        "error"
    } else {
        sync_status
    };
    let session_ended = unreadable.is_none() && trouble.as_ref().is_some_and(|t| t.1);
    let sync_error = unreadable
        .map(str::to_string)
        .or_else(|| trouble.map(|t| t.0))
        .unwrap_or_default();
    ResponseHeader {
        ok: true,
        signed_in: acc.is_some(),
        local_mode: acc.is_none() && crate::local_mode::is_local_mode(dir),
        email: acc.map(|a| a.email.as_str()).unwrap_or(""),
        account_name,
        account_id: acc.map(|a| a.id.as_str()).unwrap_or(""),
        // Pictures waiting to go up keep the offline notice up, like changes that haven't synced.
        has_pending_sync: store.pending || crate::images::waiting(dir) > 0,
        stamp: store.stamp.get(),
        sync_status: effective_status,
        sync_error,
        session_ended,
        theme,
        notices: crate::sharing::take_gone_notices(),
    }
}

#[derive(Serialize)]
struct BoardResponse<'a> {
    #[serde(flatten)]
    header: ResponseHeader<'a>,
    board: &'a Workspace,
    #[serde(rename = "pendingReminders")]
    pending_reminders: Vec<PendingReminderItem<'a>>,
    #[serde(rename = "shareTargets")]
    share_targets: Vec<ShareTargetItem<'a>>,
    recoveries: Vec<Value>,
    conflict: Value,
    #[serde(rename = "importPromptEligible")]
    import_prompt_eligible: bool,
    #[serde(rename = "localOwnItemCount")]
    local_own_item_count: usize,
    #[serde(rename = "hasLocalUserContent")]
    has_local_user_content: bool,
    #[serde(rename = "localImageBytes", skip_serializing_if = "Option::is_none")]
    local_image_bytes: Option<u64>,
}

fn pending_reminders_list(ws: &Workspace) -> Vec<PendingReminderItem<'_>> {
    let mut out = Vec::new();
    // An archived category's or list's reminders wait until it is unarchived (reminders.js pendingReminders).
    for cat in ws.categories.iter().filter(|c| c.archived_at.is_none()) {
        for list in cat.lists.iter().filter(|l| l.archived_at.is_none()) {
            for task in &list.tasks {
                if task.done {
                    continue;
                }
                let Some(ref rem) = task.reminder else { continue };
                let (title, details) = noticas_core::model::reminder_text(task);
                out.push(PendingReminderItem {
                    id: &task.id,
                    title,
                    details,
                    date: &rem.date,
                    time: rem.time.as_deref().unwrap_or(""),
                });
            }
        }
    }
    out
}

fn share_targets_list(ws: &Workspace) -> Vec<ShareTargetItem<'_>> {
    let mut out = Vec::new();
    for cat in &ws.categories {
        for list in &cat.lists {
            if list.unavailable.is_some() {
                continue;
            }
            out.push(ShareTargetItem {
                id: &list.id,
                label: &list.name,
                long_label: format!("{} ({})", list.name, cat.name),
            });
        }
    }
    out
}

pub(super) fn ok_board_response_with_theme(
    dir: &Path,
    store: &LocalStore,
    acc: Option<&AccountState>,
    sync_status: &str,
    theme: ThemePrefs,
) -> String {
    ok_board_response_inner(dir, store, acc, sync_status, theme, None)
}

pub(crate) fn ok_board_response_with_local_images(
    dir: &Path,
    store: &LocalStore,
    acc: Option<&AccountState>,
    sync_status: &str,
    theme: ThemePrefs,
    local_image_bytes: Option<u64>,
) -> String {
    ok_board_response_inner(dir, store, acc, sync_status, theme, local_image_bytes)
}

fn ok_board_response_inner(
    dir: &Path,
    store: &LocalStore,
    acc: Option<&AccountState>,
    sync_status: &str,
    theme: ThemePrefs,
    local_image_bytes: Option<u64>,
) -> String {
    let local_mode = acc.is_none() && crate::local_mode::is_local_mode(dir);
    let resp = BoardResponse {
        header: response_header(dir, store, acc, sync_status, theme),
        board: &store.workspace,
        pending_reminders: pending_reminders_list(&store.workspace),
        share_targets: share_targets_list(&store.workspace),
        recoveries: acc.map(|a| crate::recovery::summaries(dir, &a.id)).unwrap_or_default(),
        conflict: crate::conflict::summary(dir, acc.map(|a| a.id.as_str()), &store.workspace),
        import_prompt_eligible: acc
            .map(|a| import_prompt_eligible(&store.workspace, &a.id))
            .unwrap_or_else(|| local_mode && import_prompt_eligible(&store.workspace, "local")),
        local_own_item_count: if local_mode { own_item_count(&store.workspace, "local") } else { 0 },
        has_local_user_content: local_mode && has_local_user_content(&store.workspace),
        local_image_bytes: if local_mode { local_image_bytes } else { None },
    };
    serde_json::to_string(&resp).unwrap_or_else(|_| err_json("Failed to serialize board response."))
}

#[derive(Serialize)]
struct MetaBoardResponse<'a> {
    #[serde(flatten)]
    header: ResponseHeader<'a>,
    #[serde(rename = "selectedId", skip_serializing_if = "Option::is_none")]
    selected_id: Option<&'a str>,
    haptics: bool,
}

/// Lightweight response (~200 bytes) for preference-only actions (`category.select`, `theme`, `haptics`)
/// that do not mutate lists, tasks, reminders, or share targets.
pub(super) fn ok_meta_response_with_theme(
    dir: &Path,
    store: &LocalStore,
    acc: Option<&AccountState>,
    sync_status: &str,
    theme: ThemePrefs,
) -> String {
    let resp = MetaBoardResponse {
        header: response_header(dir, store, acc, sync_status, theme),
        selected_id: store.workspace.selected_id.as_deref(),
        haptics: store.workspace.haptics,
    };
    serde_json::to_string(&resp).unwrap_or_else(|_| err_json("Failed to serialize board response."))
}

pub(super) fn ok_meta_response(dir: &Path, store: &LocalStore, acc: Option<&AccountState>, sync_status: &str) -> String {
    ok_meta_response_with_theme(dir, store, acc, sync_status, read_theme(dir))
}

pub(crate) fn ok_board_response(dir: &Path, store: &LocalStore, acc: Option<&AccountState>, sync_status: &str) -> String {
    ok_board_response_with_theme(dir, store, acc, sync_status, read_theme(dir))
}

pub(crate) fn err_json(msg: &str) -> String {
    json!({ "ok": false, "error": msg }).to_string()
}

