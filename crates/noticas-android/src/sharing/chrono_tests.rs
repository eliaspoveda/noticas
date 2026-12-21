#[test]
fn reads_postgres_timestamps() {
    assert_eq!(super::timestamp_ms("1970-01-01T00:00:00+00:00"), Some(0));
    assert_eq!(super::timestamp_ms("2026-12-13T14:20:00.5+00:00"), Some(1_797_171_600_500));
    assert_eq!(super::timestamp_ms("2026-12-13T15:20:00+01:00"), Some(1_797_171_600_000));
    assert_eq!(super::timestamp_ms("2026-12-13T14:20:00Z"), Some(1_797_171_600_000));
}

#[test]
fn pick_promoted_category_list_id_avoids_soft_deleted_collisions() {
    use serde_json::json;
    use std::collections::HashMap;
    let sc_id = "11111111-1111-4111-8111-111111111111";
    let own_id = "chores";
    let deterministic = noticas_core::shared_crypto::category_list_id(sc_id, own_id);

    // Fresh category: deterministic ID is chosen.
    let clean = json!({ "lists": [], "deleted": [] });
    assert_eq!(
        super::pick_promoted_category_list_id(sc_id, own_id, &clean, &HashMap::new()),
        Some(deterministic.clone())
    );

    // Already live in category lists: returns None (skip duplicate promotion).
    let live_clean = json!({ "lists": [{ "id": deterministic }], "deleted": [] });
    let mut live_rows = HashMap::new();
    live_rows.insert(deterministic.clone(), false);
    assert_eq!(
        super::pick_promoted_category_list_id(sc_id, own_id, &live_clean, &live_rows),
        None
    );

    // Soft-deleted in clean["deleted"]: mints a fresh UUID distinct from deterministic ID.
    let deleted_clean = json!({ "lists": [], "deleted": [{ "id": deterministic }] });
    let fresh1 = super::pick_promoted_category_list_id(sc_id, own_id, &deleted_clean, &HashMap::new())
        .expect("should mint fresh ID when soft-deleted in category content");
    assert_ne!(fresh1, deterministic);

    // Soft-deleted on server row (even if not yet in clean["deleted"]): mints a fresh UUID.
    let mut deleted_rows = HashMap::new();
    deleted_rows.insert(deterministic.clone(), true);
    let fresh2 = super::pick_promoted_category_list_id(sc_id, own_id, &clean, &deleted_rows)
        .expect("should mint fresh ID when soft-deleted on server");
    assert_ne!(fresh2, deterministic);
}

#[test]
fn copy_task_images_persists_locally_propagates_errors_and_queues_on_quota() {
    let _serial = crate::hold_test_serial();
    use noticas_core::model::Item;
    use noticas_core::seeded::ImageRef;
    use serde_json::json;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    let img_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let payload = b"encrypted-image-bytes-demo".to_vec();
    let mode = Arc::new(Mutex::new("quota"));
    let mode_srv = Arc::clone(&mode);
    let payload_srv = payload.clone();

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut stream = stream;
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let first_line = req.lines().next().unwrap_or("");
            let cur_mode = *mode_srv.lock().unwrap();
            let (status, body): (&str, Vec<u8>) = if first_line.starts_with("GET /storage/v1/object/noticas-images/") {
                if cur_mode == "dl_fail" {
                    ("500 Internal Server Error", b"{\"message\":\"boom\"}".to_vec())
                } else {
                    ("200 OK", payload_srv.clone())
                }
            } else if first_line.starts_with("POST /storage/v1/object/noticas-images/") {
                if cur_mode == "quota" {
                    ("403 Forbidden", b"{\"message\":\"new row violates row-level security policy\"}".to_vec())
                } else if cur_mode == "up_fail" {
                    ("500 Internal Server Error", b"{\"message\":\"storage down\"}".to_vec())
                } else {
                    ("200 OK", b"{}".to_vec())
                }
            } else {
                ("200 OK", b"[]".to_vec())
            };
            let hdr = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(hdr.as_bytes());
            let _ = stream.write_all(&body);
        }
    });

    let dir = std::env::temp_dir().join(format!("noticas-copy-img-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    crate::images::forget(&dir);

    let client = noticas_remote::SupabaseClient::new(&format!("http://{addr}"), "key");
    let mut item: Item = serde_json::from_value(json!({
        "id": "t1", "title": "Photo", "details": "", "done": false
    }))
    .unwrap();
    item.images = Some(vec![ImageRef {
        id: img_id.to_string(),
        key: "k".repeat(43),
        width: 100,
        height: 100,
    }]);

    // 1. Download error propagates instead of being silently ignored.
    *mode.lock().unwrap() = "dl_fail";
    assert!(super::copy_task_images(&dir, &client, "tok", &[item.clone()], "shared-1", "owner-1", true).is_err());

    // 2. Quota 403 with queue_on_quota = false fails (for unshare/take-back).
    *mode.lock().unwrap() = "quota";
    assert!(super::copy_task_images(&dir, &client, "tok", &[item.clone()], "shared-1", "owner-1", false).is_err());
    // Local encrypted copy was still persisted to disk before upload failed.
    assert_eq!(std::fs::read(dir.join("images").join(format!("{img_id}.bin"))).unwrap(), payload);

    // 3. Quota 403 with queue_on_quota = true (delete_for_everyone) persists locally AND queues upload.
    assert!(super::copy_task_images(&dir, &client, "tok", &[item.clone()], "shared-1", "owner-1", true).is_ok());
    assert_eq!(crate::images::waiting(&dir), 1);

    // 4. Non-quota 500 upload failure propagates even with queue_on_quota = true.
    *mode.lock().unwrap() = "up_fail";
    assert!(super::copy_task_images(&dir, &client, "tok", &[item], "shared-1", "owner-1", true).is_err());

    crate::images::forget(&dir);
    let _ = std::fs::remove_dir_all(&dir);
}
