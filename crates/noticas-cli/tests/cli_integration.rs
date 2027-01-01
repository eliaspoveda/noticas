use noticas_core::crypto::{
    derive_account_keys, new_workspace_key, seal_workspace_key,
};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;

fn bin_path() -> &'static str {
    env!("CARGO_BIN_EXE_noticas")
}

struct MockState {
    email: String,
    credential: String,
    user: Value,
    workspace_row: Option<Value>,
}

fn spawn_mock_server(email: &str, password: &str) -> (String, Arc<Mutex<MockState>>) {
    let derived = derive_account_keys(email, password);
    let ws_key = new_workspace_key();
    let ctx = format!("noticas.password.v1:{email}");
    let sealed = seal_workspace_key(&ws_key, &derived.wrapping_key, &ctx).unwrap();
    let user_id = "223db623-5da8-4fa6-ad77-7e98cbc98e07";
    let user = json!({
        "id": user_id,
        "email": email,
        "user_metadata": {
            "noticas_password_key": sealed,
            "noticas_password_email": email,
        }
    });
    let state = Arc::new(Mutex::new(MockState {
        email: email.to_string(),
        credential: derived.credential.clone(),
        user,
        workspace_row: None,
    }));

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let url = format!("http://{addr}");
    let srv_state = Arc::clone(&state);

    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let st = Arc::clone(&srv_state);
            thread::spawn(move || handle_conn(stream, st));
        }
    });

    (url, state)
}

fn handle_conn(mut stream: std::net::TcpStream, state: Arc<Mutex<MockState>>) {
    let mut buf = Vec::new();
    let mut tmp = [0u8; 4096];
    let header_end = loop {
        match stream.read(&mut tmp) {
            Ok(0) | Err(_) => return,
            Ok(n) => {
                buf.extend_from_slice(&tmp[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos + 4;
                }
            }
        }
    };
    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = head.lines();
    let first = lines.next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let raw_path = parts.next().unwrap_or("/");
    let path = raw_path.split('?').next().unwrap_or("/");
    let content_len: usize = lines
        .find_map(|l| {
            let (k, v) = l.split_once(':')?;
            if k.eq_ignore_ascii_case("content-length") {
                v.trim().parse().ok()
            } else {
                None
            }
        })
        .unwrap_or(0);
    while buf.len() < header_end + content_len {
        match stream.read(&mut tmp) {
            Ok(0) | Err(_) => break,
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
        }
    }
    let body = String::from_utf8_lossy(&buf[header_end..header_end + content_len]).to_string();

    let (status, resp_body) = {
        let mut st = state.lock().unwrap();
        if method == "POST" && path == "/auth/v1/token" {
            let v: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
            let em = v.get("email").and_then(|x| x.as_str()).unwrap_or("");
            let pw = v.get("password").and_then(|x| x.as_str()).unwrap_or("");
            if em == st.email && pw == st.credential {
                (
                    200,
                    json!({
                        "access_token": "tok",
                        "refresh_token": "ref",
                        "expires_at": 4_102_444_800i64,
                        "user": st.user
                    })
                    .to_string(),
                )
            } else {
                (400, json!({"error_code": "invalid_credentials"}).to_string())
            }
        } else if path == "/rest/v1/noticas_workspaces" {
            if method == "GET" {
                let rows = st.workspace_row.iter().cloned().collect::<Vec<_>>();
                (200, Value::Array(rows).to_string())
            } else if method == "POST" {
                let v: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
                st.workspace_row = Some(v.clone());
                (201, Value::Array(vec![v]).to_string())
            } else if method == "PATCH" {
                let v: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
                if let Some(ref mut row) = st.workspace_row {
                    if let (Some(ro), Some(vo)) = (row.as_object_mut(), v.as_object()) {
                        for (k, val) in vo {
                            ro.insert(k.clone(), val.clone());
                        }
                    }
                    let rev = row.get("revision").cloned().unwrap_or(Value::Null);
                    (200, json!([{ "revision": rev }]).to_string())
                } else {
                    (200, "[]".to_string())
                }
            } else {
                (405, "{}".to_string())
            }
        } else if method == "POST" && path.starts_with("/rest/v1/rpc/") {
            (200, "true".to_string())
        } else if method == "POST" && path == "/auth/v1/logout" {
            (200, "{}".to_string())
        } else {
            (404, "{}".to_string())
        }
    };

    let resp = format!(
        "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        resp_body.len(),
        resp_body
    );
    let _ = stream.write_all(resp.as_bytes());
}

fn run_cli(folder: &Path, url: &str, args: &[&str], stdin_data: &str) -> (i32, String, String) {
    let mut child = Command::new(bin_path())
        .args(args)
        .env("NOTICAS_HOME", folder)
        .env("NOTICAS_SECRETS", "file")
        .env("NOTICAS_SUPABASE_URL", url)
        .env("NOTICAS_PUBLISHABLE_KEY", "test-pub-key")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    if !stdin_data.is_empty() {
        child
            .stdin
            .as_mut()
            .unwrap()
            .write_all(stdin_data.as_bytes())
            .unwrap();
    }
    let out = child.wait_with_output().unwrap();
    (
        out.status.code().unwrap_or(1),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    )
}

#[test]
fn end_to_end_cli_and_mcp_workflow() {
    let tmp = std::env::temp_dir().join(format!(
        "noticas-cli-int-{}",
        noticas_core::seeded::random_uuid()
    ));
    std::fs::create_dir_all(&tmp).unwrap();

    let (url, _st) = spawn_mock_server("rust@noticas.test", "super-secret-pass");

    // 1. Help
    let (code, out, _) = run_cli(&tmp, &url, &["--help"], "");
    assert_eq!(code, 0);
    assert!(out.contains("noticas task add"));

    // 2. Login
    let (code, out, err) = run_cli(
        &tmp,
        &url,
        &["login", "--email", "rust@noticas.test"],
        "super-secret-pass\n",
    );
    assert_eq!(code, 0, "stderr: {err}");
    let login_json: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(login_json["signedIn"], "rust@noticas.test");

    // 3. Show & task CRUD
    let (code, out, err) = run_cli(&tmp, &url, &["show"], "");
    assert_eq!(code, 0, "stderr: {err}");
    let ws: Value = serde_json::from_str(&out).unwrap();
    let list_id = ws["categories"][0]["lists"][1]["id"].as_str().unwrap().to_string();

    let (code, out, err) = run_cli(&tmp, &url, &["task", "add", &list_id, "Write benchmarks"], "");
    assert_eq!(code, 0, "stderr: {err}");
    let tid = serde_json::from_str::<Value>(&out).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();

    let (code, _, err) = run_cli(&tmp, &url, &["task", "edit", &tid, "--details", "Fast native binary"], "");
    assert_eq!(code, 0, "stderr: {err}");
    let (code, _, err) = run_cli(&tmp, &url, &["task", "done", &tid], "");
    assert_eq!(code, 0, "stderr: {err}");
    let (code, _, err) = run_cli(&tmp, &url, &["task", "delete", &tid], "");
    assert_eq!(code, 0, "stderr: {err}");

    // 4. Batch
    let batch_in = json!([
        ["task", "add", list_id, "Parent", "--as", "p"],
        ["task", "add", "--subtask-of", "@p", "Child"]
    ])
    .to_string();
    let (code, out, err) = run_cli(&tmp, &url, &["batch"], &batch_in);
    assert_eq!(code, 0, "stderr: {err}");
    assert_eq!(
        serde_json::from_str::<Value>(&out).unwrap()["results"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    // 5. Backup & Restore
    let backup_path = tmp.join("export.zip");
    let (code, _, err) = run_cli(&tmp, &url, &["backup", backup_path.to_str().unwrap()], "");
    assert_eq!(code, 0, "stderr: {err}");
    let (code, _, err) = run_cli(
        &tmp,
        &url,
        &["backup", "restore", backup_path.to_str().unwrap()],
        "",
    );
    assert_eq!(code, 0, "stderr: {err}");

    // 6. Outline mode (workspace, category, list, task error, scoped)
    let cat_id = ws["categories"][0]["id"].as_str().unwrap().to_string();
    let (code, out, err) = run_cli(&tmp, &url, &["show", "--outline"], "");
    assert_eq!(code, 0, "stderr: {err}");
    assert!(!out.contains("Parent"), "outline must omit task titles");
    assert!(!out.contains("Child"), "outline must omit subtask titles");
    let outline_ws: Value = serde_json::from_str(&out).unwrap();
    let outline_list = &outline_ws["categories"][0]["lists"][1];
    assert!(outline_list.get("tasks").is_none());
    assert!(outline_list.get("completed").is_none());
    assert!(outline_list["taskCount"].as_u64().unwrap() >= 2);

    let (code, out, err) = run_cli(&tmp, &url, &["show", &cat_id, "--outline"], "");
    assert_eq!(code, 0, "stderr: {err}");
    assert!(!out.contains("Parent"));
    let outline_cat: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(outline_cat["id"], cat_id);
    assert!(outline_cat["lists"][1].get("tasks").is_none());

    let (code, out, err) = run_cli(&tmp, &url, &["show", &list_id, "--outline"], "");
    assert_eq!(code, 0, "stderr: {err}");
    assert!(!out.contains("Parent"));
    let outline_single_list: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(outline_single_list["id"], list_id);
    assert_eq!(outline_single_list["category"]["id"], cat_id);
    assert!(outline_single_list.get("tasks").is_none());
    assert!(outline_single_list["taskCount"].as_u64().unwrap() >= 2);

    let (_, list_full_out, _) = run_cli(&tmp, &url, &["show", &list_id], "");
    let list_full: Value = serde_json::from_str(&list_full_out).unwrap();
    let parent_id = list_full["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["title"] == "Parent")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (code, _, err) = run_cli(&tmp, &url, &["show", &parent_id, "--outline"], "");
    assert_eq!(code, 1);
    assert!(err.contains("--outline"), "stderr: {err}");

    // 7. MCP stdio JSON-RPC
    let mcp_input = format!(
        "{}\n{}\n{}\n{}\n",
        json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}),
        json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
        json!({"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "search", "arguments": {"query": "Child"}}}),
        json!({"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "show", "arguments": {"outline": true}}}),
    );
    let (code, out, err) = run_cli(&tmp, &url, &["mcp"], &mcp_input);
    assert_eq!(code, 0, "stderr: {err}");
    let responses: Vec<Value> = out
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(responses.len(), 4);
    assert_eq!(responses[0]["result"]["serverInfo"]["name"], "noticas");
    let tools = responses[1]["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 4);
    assert_eq!(tools[0]["inputSchema"]["properties"]["outline"]["type"], "boolean");
    assert!(tools[0]["description"].as_str().unwrap().contains("outline: true"));
    assert_eq!(responses[2]["result"]["isError"], false);
    assert_eq!(responses[3]["result"]["isError"], false);
    let mcp_outline_text = responses[3]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(!mcp_outline_text.contains("Parent"));
    let mcp_outline: Value = serde_json::from_str(mcp_outline_text).unwrap();
    assert!(mcp_outline["categories"][0]["lists"][1].get("tasks").is_none());
    assert!(mcp_outline["categories"][0]["lists"][1]["taskCount"].as_u64().unwrap() >= 2);

    let _ = std::fs::remove_dir_all(&tmp);
}
