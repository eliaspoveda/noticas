use crate::client::{HttpError, SupabaseClient};
use crate::local_time::reminder_due_ms;
use crate::wire::{CategoryMemberRow, ListMemberRow, SharedCategoryRow, SharedListRow};
use noticas_core::crypto::{is_uuid_lower, seal_reminder};
use noticas_core::model::Workspace;
use noticas_core::reminders::planned_reminders;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SyncHeads {
    pub workspace_revision: Option<String>,
    pub shared_categories: HashMap<String, SharedCategoryRow>,
    pub shared_lists: HashMap<String, SharedListRow>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SealedReminderSchedule {
    pub fingerprint: String,
    pub entries: Vec<Value>,
}

static UNSUPPORTED_SYNC_HEADS_URLS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn unsupported_urls() -> &'static Mutex<HashSet<String>> {
    UNSUPPORTED_SYNC_HEADS_URLS.get_or_init(|| Mutex::new(HashSet::new()))
}

pub fn is_sync_heads_url_unsupported(base_url: &str) -> bool {
    unsupported_urls()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(base_url)
}

pub fn mark_sync_heads_url_unsupported(base_url: &str) {
    unsupported_urls()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(base_url.to_string());
}

pub fn clear_sync_heads_unsupported_cache() {
    unsupported_urls()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clear();
}

/// Computes planned reminders for `board` at `now_ms` using device local wall-clock time,
/// returning a deterministic schedule fingerprint and sealed reminder entries ready for
/// `noticas_replace_reminder_schedule`.
pub fn seal_planned_reminders(
    ws_key: &[u8; 32],
    user_id: &str,
    board: &Workspace,
    now_ms: i64,
) -> SealedReminderSchedule {
    let planned = planned_reminders(board, now_ms, reminder_due_ms);
    let fingerprint = {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        planned.hash(&mut h);
        format!("{:016x}", h.finish())
    };
    let entries = planned
        .iter()
        .filter_map(|p| {
            seal_reminder(ws_key, user_id, &p.id, p.due, &p.payload)
                .ok()
                .map(|sealed| json!({ "id": p.id, "due": p.due, "payload": sealed }))
        })
        .collect();
    SealedReminderSchedule {
        fingerprint,
        entries,
    }
}

fn validate_uuid_list(ids: &[String]) -> Result<String, HttpError> {
    if !ids.iter().all(|id| is_uuid_lower(id)) {
        return Err(HttpError::Unreachable("Invalid resource ID.".to_string()));
    }
    Ok(ids.join(","))
}

fn validate_uuid(id: &str) -> Result<(), HttpError> {
    if !is_uuid_lower(id) {
        return Err(HttpError::Unreachable("Invalid resource ID.".to_string()));
    }
    Ok(())
}

impl SupabaseClient {
    /// Fetches workspace revision + shared category/list heads in a single round-trip via
    /// `noticas_sync_heads`, memoizing `base_url`s that do not implement the RPC (404 / `42883` / `PGRST202`).
    pub fn fetch_sync_heads(&self, token: &str) -> Result<Option<SyncHeads>, HttpError> {
        if is_sync_heads_url_unsupported(&self.base_url) {
            return Ok(None);
        }
        match self.rpc_read(token, "noticas_sync_heads", &json!({})) {
            Ok(Value::Object(obj)) if obj.contains_key("workspace_revision") => {
                let workspace_revision = obj
                    .get("workspace_revision")
                    .and_then(|v| v.as_str())
                    .map(str::to_string);
                let shared_categories = obj
                    .get("shared_categories")
                    .cloned()
                    .and_then(SharedCategoryRow::vec_from_value)
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|r| Some((r.id.clone()?, r)))
                    .collect();
                let shared_lists = obj
                    .get("shared_lists")
                    .cloned()
                    .and_then(SharedListRow::vec_from_value)
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|r| Some((r.id.clone()?, r)))
                    .collect();
                Ok(Some(SyncHeads {
                    workspace_revision,
                    shared_categories,
                    shared_lists,
                }))
            }
            Ok(_) => {
                mark_sync_heads_url_unsupported(&self.base_url);
                Ok(None)
            }
            Err(HttpError::Status { status: 404, .. }) => {
                mark_sync_heads_url_unsupported(&self.base_url);
                Ok(None)
            }
            Err(HttpError::Status { ref body, .. })
                if body.contains("42883") || body.contains("PGRST202") =>
            {
                mark_sync_heads_url_unsupported(&self.base_url);
                Ok(None)
            }
            Err(e) => Err(e),
        }
    }

    /// Replaces the account's server-side encrypted push reminder schedule when `revision` still matches.
    pub fn replace_reminder_schedule(
        &self,
        token: &str,
        revision: &str,
        reminders: &[Value],
    ) -> Result<bool, HttpError> {
        let res = self.rpc(
            token,
            "noticas_replace_reminder_schedule",
            &json!({ "p_revision": revision, "p_reminders": reminders }),
        )?;
        Ok(res.as_bool() == Some(true))
    }

    /// Fetches full `SharedListRow`s (including ciphertext), optionally filtered by `ids`.
    pub fn get_shared_lists(
        &self,
        token: &str,
        ids: Option<&[String]>,
    ) -> Result<Vec<SharedListRow>, HttpError> {
        let select =
            "select=id,owner_id,epoch,revision,generation,ciphertext,rotation_due,category_id,deleted_at";
        let path = match ids {
            None => format!("/rest/v1/noticas_shared_lists?{select}"),
            Some([]) => return Ok(Vec::new()),
            Some([single]) => {
                validate_uuid(single)?;
                format!("/rest/v1/noticas_shared_lists?id=eq.{single}&{select}")
            }
            Some(many) => {
                let joined = validate_uuid_list(many)?;
                format!("/rest/v1/noticas_shared_lists?id=in.({joined})&{select}")
            }
        };
        let raw = self.rest_get(token, &path)?;
        SharedListRow::vec_from_value(raw)
            .ok_or_else(|| HttpError::Unreachable("Invalid shared lists response.".to_string()))
    }

    /// Fetches lightweight `SharedListRow` heads (without ciphertext) keyed by list `id`.
    pub fn get_shared_list_heads(
        &self,
        token: &str,
    ) -> Result<HashMap<String, SharedListRow>, HttpError> {
        let raw = self.rest_get(
            token,
            "/rest/v1/noticas_shared_lists?select=id,owner_id,epoch,revision,rotation_due,category_id,deleted_at",
        )?;
        let rows = SharedListRow::vec_from_value(raw).ok_or_else(|| {
            HttpError::Unreachable("Invalid shared list heads response.".to_string())
        })?;
        Ok(rows
            .into_iter()
            .filter_map(|r| Some((r.id.clone()?, r)))
            .collect())
    }

    /// Fetches live + soft-deleted list metadata rows belonging to `category_id`.
    pub fn get_category_list_rows(
        &self,
        token: &str,
        category_id: &str,
    ) -> Result<Vec<SharedListRow>, HttpError> {
        validate_uuid(category_id)?;
        let path = format!(
            "/rest/v1/noticas_shared_lists?category_id=eq.{category_id}&select=id,epoch,revision,deleted_at"
        );
        let raw = self.rest_get(token, &path)?;
        SharedListRow::vec_from_value(raw)
            .ok_or_else(|| HttpError::Unreachable("Invalid category list rows.".to_string()))
    }

    /// Fetches soft-deleted list rows (with ciphertext) belonging to `category_id`.
    pub fn get_deleted_category_lists(
        &self,
        token: &str,
        category_id: &str,
    ) -> Result<Vec<SharedListRow>, HttpError> {
        validate_uuid(category_id)?;
        let path = format!(
            "/rest/v1/noticas_shared_lists?category_id=eq.{category_id}&deleted_at=not.is.null&select=id,epoch,revision,ciphertext,deleted_at"
        );
        let raw = self.rest_get(token, &path)?;
        SharedListRow::vec_from_value(raw)
            .ok_or_else(|| HttpError::Unreachable("Invalid deleted category lists.".to_string()))
    }

    /// Fetches full `SharedCategoryRow`s (including ciphertext), optionally filtered by `ids`.
    pub fn get_shared_categories(
        &self,
        token: &str,
        ids: Option<&[String]>,
    ) -> Result<Vec<SharedCategoryRow>, HttpError> {
        let select = "select=id,owner_id,epoch,revision,generation,ciphertext,rotation_due";
        let path = match ids {
            None => format!("/rest/v1/noticas_shared_categories?{select}"),
            Some([]) => return Ok(Vec::new()),
            Some([single]) => {
                validate_uuid(single)?;
                format!("/rest/v1/noticas_shared_categories?id=eq.{single}&{select}")
            }
            Some(many) => {
                let joined = validate_uuid_list(many)?;
                format!("/rest/v1/noticas_shared_categories?id=in.({joined})&{select}")
            }
        };
        let raw = self.rest_get(token, &path)?;
        SharedCategoryRow::vec_from_value(raw).ok_or_else(|| {
            HttpError::Unreachable("Invalid shared categories response.".to_string())
        })
    }

    /// Fetches lightweight `SharedCategoryRow` heads (without ciphertext) for `ids`, keyed by `id`.
    pub fn get_shared_category_heads(
        &self,
        token: &str,
        ids: &[String],
    ) -> Result<HashMap<String, SharedCategoryRow>, HttpError> {
        if ids.is_empty() {
            return Ok(HashMap::new());
        }
        let joined = validate_uuid_list(ids)?;
        let path = format!(
            "/rest/v1/noticas_shared_categories?id=in.({joined})&select=id,owner_id,epoch,revision,rotation_due"
        );
        let raw = self.rest_get(token, &path)?;
        let rows = SharedCategoryRow::vec_from_value(raw).ok_or_else(|| {
            HttpError::Unreachable("Invalid shared category heads response.".to_string())
        })?;
        Ok(rows
            .into_iter()
            .filter_map(|r| Some((r.id.clone()?, r)))
            .collect())
    }

    /// Fetches `ListMemberRow`s filtered by optional `list_id` and/or `user_id`.
    pub fn get_list_members(
        &self,
        token: &str,
        list_id: Option<&str>,
        user_id: Option<&str>,
    ) -> Result<Vec<ListMemberRow>, HttpError> {
        let mut filters = Vec::new();
        if let Some(lid) = list_id {
            validate_uuid(lid)?;
            filters.push(format!("list_id=eq.{lid}"));
        }
        if let Some(uid) = user_id {
            validate_uuid(uid)?;
            filters.push(format!("user_id=eq.{uid}"));
        }
        filters.push(
            "select=list_id,user_id,epoch,role,wrapped_key,signature,accepted_at".to_string(),
        );
        let path = format!("/rest/v1/noticas_list_members?{}", filters.join("&"));
        let raw = self.rest_get(token, &path)?;
        ListMemberRow::vec_from_value(raw)
            .ok_or_else(|| HttpError::Unreachable("Invalid list members response.".to_string()))
    }

    /// Fetches `CategoryMemberRow`s filtered by optional `category_id` and/or `user_id`.
    pub fn get_category_members(
        &self,
        token: &str,
        category_id: Option<&str>,
        user_id: Option<&str>,
    ) -> Result<Vec<CategoryMemberRow>, HttpError> {
        let mut filters = Vec::new();
        if let Some(cid) = category_id {
            validate_uuid(cid)?;
            filters.push(format!("category_id=eq.{cid}"));
        }
        if let Some(uid) = user_id {
            validate_uuid(uid)?;
            filters.push(format!("user_id=eq.{uid}"));
        }
        filters.push(
            "select=category_id,user_id,epoch,role,wrapped_key,signature,accepted_at".to_string(),
        );
        let path = format!("/rest/v1/noticas_category_members?{}", filters.join("&"));
        let raw = self.rest_get(token, &path)?;
        CategoryMemberRow::vec_from_value(raw).ok_or_else(|| {
            HttpError::Unreachable("Invalid category members response.".to_string())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use noticas_core::crypto::new_workspace_key;
    use noticas_core::model::initial_state;
    use noticas_core::reminders::Reminder;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    #[test]
    fn fetch_sync_heads_parses_and_memoizes_unsupported_endpoints() {
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_srv = Arc::clone(&calls);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut stream = stream;
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let n = calls_srv.fetch_add(1, Ordering::SeqCst);
                let (status, body) = if n == 0 {
                    (
                        200,
                        r#"{"workspace_revision":"rev-1","shared_categories":[{"id":"11111111-1111-4111-8111-111111111111","epoch":2,"revision":"cr-1"}],"shared_lists":[{"id":"22222222-2222-4222-8222-222222222222","epoch":1,"revision":"lr-1"}]}"#,
                    )
                } else {
                    (404, r#"{"code":"PGRST202","message":"not found"}"#)
                };
                let resp = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });

        let url = format!("http://{addr}");
        let client = SupabaseClient::new(&url, "anon");
        let heads = client
            .fetch_sync_heads("tok")
            .unwrap()
            .expect("heads supported on call 1");
        assert_eq!(heads.workspace_revision.as_deref(), Some("rev-1"));
        assert!(heads
            .shared_categories
            .contains_key("11111111-1111-4111-8111-111111111111"));
        assert!(heads
            .shared_lists
            .contains_key("22222222-2222-4222-8222-222222222222"));

        // Second call hits 404 PGRST202 -> returns Ok(None) and memoizes url
        assert_eq!(client.fetch_sync_heads("tok").unwrap(), None);
        assert_eq!(calls.load(Ordering::SeqCst), 2);

        // Third call short-circuits locally without hitting server
        assert_eq!(client.fetch_sync_heads("tok").unwrap(), None);
        assert_eq!(calls.load(Ordering::SeqCst), 2);

        clear_sync_heads_unsupported_cache();
    }

    #[test]
    fn seal_planned_reminders_produces_stable_fingerprint_and_sealed_entries() {
        let uid = "11111111-1111-4111-8111-111111111111";
        let ws_key = new_workspace_key();
        let mut ws = initial_state(Some(uid));
        ws.categories[0].lists[0].tasks[0].done = false;
        ws.categories[0].lists[0].tasks[0].reminder = Some(Reminder {
            date: "2035-06-15".to_string(),
            time: Some("09:30".to_string()),
            repeat: None,
            occurrence: None,
            next: None,
        });
        let s1 = seal_planned_reminders(&ws_key, uid, &ws, 1_800_000_000_000);
        let s2 = seal_planned_reminders(&ws_key, uid, &ws, 1_800_000_000_000);
        assert_eq!(s1.fingerprint, s2.fingerprint);
        assert_eq!(s1.entries.len(), 1);
        assert!(s1.entries[0]["payload"]
            .as_str()
            .unwrap()
            .starts_with("v1."));
    }
}
