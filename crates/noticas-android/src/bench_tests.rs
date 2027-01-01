use crate::store::*;
use noticas_core::model::{normalize_workspace, List, Workspace};
use noticas_core::seeded::random_uuid;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::Path;

use noticas_core::model::{Category, Item, WORKSPACE_VERSION};
use noticas_core::reminders::{Reminder, Repeat};
use std::time::Instant;

fn bench_uuid(idx: usize) -> String {
    format!("00000000-0000-4000-8000-{idx:012x}")
}

pub(crate) fn build_large_fixture_workspace() -> (Workspace, Vec<String>, String, String, String, String) {
    let cat_specs = [
        ("Personal", "home"),
        ("Work", "briefcase"),
        ("Engineering", "code"),
        ("Product", "target"),
        ("Travel", "plane"),
    ];
    let mut next_id = 1usize;
    let mut alloc_id = || {
        let id = bench_uuid(next_id);
        next_id += 1;
        id
    };

    let mut categories = Vec::with_capacity(5);
    let mut category_ids = Vec::with_capacity(5);
    let mut first_task_list_id = String::new();
    let mut second_task_list_id = String::new();
    let mut toggle_task_id = String::new();
    let mut move_task_id = String::new();
    let mut global_item = 0usize;

    for (ci, (cat_name, icon)) in cat_specs.iter().enumerate() {
        let cid = alloc_id();
        category_ids.push(cid.clone());
        let mut lists = Vec::with_capacity(4);
        for li in 0..4 {
            let lid = alloc_id();
            let is_notes = li == 3;
            if ci == 0 && li == 0 {
                first_task_list_id = lid.clone();
            } else if ci == 0 && li == 1 {
                second_task_list_id = lid.clone();
            }
            let list_name = if is_notes {
                format!("{cat_name} Notes")
            } else {
                format!("{cat_name} List {}", li + 1)
            };

            let mut tasks = Vec::with_capacity(50);
            if is_notes {
                for ni in 0..50 {
                    global_item += 1;
                    let nid = alloc_id();
                    let selective = if global_item.is_multiple_of(83) { " quantum-ledger" } else { "" };
                    let broad = if global_item.is_multiple_of(4) { " roadmap" } else { "" };
                    tasks.push(Item {
                        id: nid,
                        kind: Some("note".to_string()),
                        title: format!("Note {ci}-{ni}: Architecture summary{selective}"),
                        details: format!(
                            "Detailed project notes for {cat_name} item {ni}.{broad} Includes UTF-16 check 🚀 and café notes.\n- Review metrics\n- Verify sync compatibility"
                        ),
                        done: false,
                        created: Some(1_790_000_000_000 + (global_item as i64) * 1000),
                        edited: Some(1_790_000_000_000 + (global_item as i64) * 1000),
                        completed_order: None,
                        parent_id: None,
                        reminder: None,
                        images: None,
                        at: None,
                        ..Default::default()
                    });
                }
            } else {
                // 50 tasks per task list:
                // - 36 open tasks structured as 12 parents (each with 2 subtasks) = 36 items
                // - 14 completed tasks (top-level) = 14 items
                // Total = 50 items per list.
                let mut completed_ord = 1i64;
                for gi in 0..12 {
                    global_item += 1;
                    let pid = alloc_id();
                    if ci == 0 && li == 0 && gi == 0 {
                        toggle_task_id = pid.clone();
                    }
                    if ci == 0 && li == 0 && gi == 1 {
                        move_task_id = pid.clone();
                    }
                    let selective = if global_item.is_multiple_of(83) { " quantum-ledger" } else { "" };
                    let broad = if global_item.is_multiple_of(4) { " roadmap" } else { "" };
                    let reminder = if gi % 3 == 0 {
                        Some(Reminder {
                            date: format!("2031-06-{:02}", 10 + (gi % 18)),
                            time: Some("09:30".to_string()),
                            repeat: if gi % 6 == 0 {
                                Some(Repeat {
                                    every: 1,
                                    unit: "week".to_string(),
                                    weekdays: None,
                                    start: None,
                                    until: None,
                                    count: None,
                                })
                            } else {
                                None
                            },
                            occurrence: None,
                            next: None,
                        })
                    } else {
                        None
                    };
                    tasks.push(Item {
                        id: pid.clone(),
                        title: format!("Task {ci}-{li}-{gi}: Deliver milestone{selective}"),
                        details: format!("Context for {cat_name} list {li} group {gi}.{broad} Follow up with team."),
                        done: false,
                        created: None,
                        edited: None,
                        completed_order: None,
                        parent_id: None,
                        reminder,
                        images: None,
                        at: None,
                        ..Default::default()
                    });
                    for si in 0..2 {
                        global_item += 1;
                        let sid = alloc_id();
                        let sub_broad = if global_item.is_multiple_of(4) { " roadmap" } else { "" };
                        tasks.push(Item {
                            id: sid,
                            title: format!("Subtask {si} for group {gi}"),
                            details: format!("Subtask detail step {si}.{sub_broad}"),
                            done: false,
                            created: None,
                            edited: None,
                            completed_order: None,
                            parent_id: Some(pid.clone()),
                            reminder: None,
                            images: None,
                            at: None,
                            ..Default::default()
                        });
                    }
                }
                for di in 0..14 {
                    global_item += 1;
                    let did = alloc_id();
                    let selective = if global_item.is_multiple_of(83) { " quantum-ledger" } else { "" };
                    let broad = if global_item.is_multiple_of(4) { " roadmap" } else { "" };
                    tasks.push(Item {
                        id: did,
                        title: format!("Completed {ci}-{li}-{di}: Archived item{selective}"),
                        details: format!("Finished work record {di}.{broad}"),
                        done: true,
                        created: None,
                        edited: None,
                        completed_order: Some(completed_ord),
                        parent_id: None,
                        reminder: None,
                        images: None,
                        at: None,
                        ..Default::default()
                    });
                    completed_ord += 1;
                }
            }

            lists.push(List {
                id: lid,
                name: list_name,
                sort_order: None,
                tasks,
                shared_id: None,
                shared: None,
                reminders: None,
                sharing: None,
                unavailable: None,
                ..Default::default()
            });
        }
        categories.push(Category {
            id: cid,
            name: (*cat_name).to_string(),
            icon: Some((*icon).to_string()),
            lists,
            shared_category_id: None,
            shared_category: None,
            sharing: None,
            ..Default::default()
        });
    }

    let ws = Workspace {
        version: WORKSPACE_VERSION,
        categories,
        selected_id: Some(category_ids[0].clone()),
        haptics: true,
        trash: Vec::new(),
        ..Default::default()
    };
    let ws = normalize_workspace(ws).expect("large benchmark fixture must be valid");
    (ws, category_ids, first_task_list_id, second_task_list_id, toggle_task_id, move_task_id)
}

fn percentile_ms(samples_ns: &mut [u128], pct: f64) -> f64 {
    samples_ns.sort_unstable();
    let idx = (((samples_ns.len() - 1) as f64) * pct).round() as usize;
    samples_ns[idx] as f64 / 1_000_000.0
}

fn measure<F: FnMut(usize)>(warmup: usize, iters: usize, mut f: F) -> (f64, f64) {
    for i in 0..warmup {
        f(i);
    }
    let mut samples = Vec::with_capacity(iters);
    for i in 0..iters {
        let t0 = Instant::now();
        f(warmup + i);
        samples.push(t0.elapsed().as_nanos());
    }
    let med = percentile_ms(&mut samples, 0.50);
    let p95 = percentile_ms(&mut samples, 0.95);
    (med, p95)
}

#[test]
#[ignore]
fn bench_android_hot_paths() {
    let dir = std::env::temp_dir().join(format!("noticas-bench-{}", random_uuid()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let dir_str = dir.to_string_lossy().to_string();

    let (ws, cat_ids, list0, list1, toggle_id, move_id) = build_large_fixture_workspace();
    let total_tasks: usize = ws
        .categories
        .iter()
        .flat_map(|c| c.lists.iter())
        .map(|l| l.tasks.len())
        .sum();
    assert_eq!(ws.categories.len(), 5);
    assert_eq!(ws.categories.iter().map(|c| c.lists.len()).sum::<usize>(), 20);
    assert_eq!(total_tasks, 1000);

    let base_store = LocalStore {
        workspace: ws,
        revision: Some("rev-bench-1".to_string()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };
    write_local_store(&dir, &base_store).unwrap();
    let ws_bytes = fs::metadata(dir.join("workspace.json")).unwrap().len();

    if let Ok(dump_path) = std::env::var("NOTICAS_DUMP_FIXTURE") {
        if !dump_path.is_empty() {
            if let Some(parent) = Path::new(&dump_path).parent() {
                let _ = fs::create_dir_all(parent);
            }
            fs::copy(dir.join("workspace.json"), &dump_path).unwrap();
        }
    }

    let warmup = 10;
    let iters = 60;
    let base_now = 1_800_000_000_000i64;

    // 1. open_local (cold: uncached disk read + parse)
    let (open_cold_med, open_cold_p95) = measure(warmup, iters, |_| {
        clear_store_cache();
        let resp = open_local_impl(&dir_str, true);
        assert!(resp.starts_with("{\"ok\":true"));
    });

    // 2. open_local (warm: validated in-memory LocalStore cache)
    let (open_warm_med, open_warm_p95) = measure(warmup, iters, |_| {
        let resp = open_local_impl(&dir_str, true);
        assert!(resp.starts_with("{\"ok\":true"));
    });

    // 3. transition: task.toggle
    let toggle_act = json!({ "type": "task.toggle", "id": toggle_id }).to_string();
    let (toggle_med, toggle_p95) = measure(warmup, iters, |i| {
        let resp = transition_impl(&dir_str, &toggle_act, base_now + (i as i64) * 10);
        assert!(resp.starts_with("{\"ok\":true"));
    });

    // 4. transition: task.add (resetting store outside timed window to keep exact 1,000-item fixture)
    for i in 0..warmup {
        write_local_store(&dir, &base_store).unwrap();
        let add_act = json!({
            "type": "task.add",
            "listId": list0,
            "id": format!("bench-add-warm-{i}"),
            "title": "Benchmark added task",
            "details": "Added during warmup"
        })
        .to_string();
        let resp = transition_impl(&dir_str, &add_act, base_now + (i as i64) * 10);
        assert!(resp.starts_with("{\"ok\":true"));
    }
    let mut add_samples = Vec::with_capacity(iters);
    for i in 0..iters {
        write_local_store(&dir, &base_store).unwrap();
        let add_act = json!({
            "type": "task.add",
            "listId": list0,
            "id": format!("bench-add-{i}"),
            "title": "Benchmark added task",
            "details": "Added during timed iteration"
        })
        .to_string();
        let t0 = Instant::now();
        let resp = transition_impl(&dir_str, &add_act, base_now + (i as i64) * 10);
        add_samples.push(t0.elapsed().as_nanos());
        assert!(resp.starts_with("{\"ok\":true"));
    }
    let add_med = percentile_ms(&mut add_samples, 0.50);
    let add_p95 = percentile_ms(&mut add_samples, 0.95);

    // Restore exact 1,000-item store before remaining benchmarks
    write_local_store(&dir, &base_store).unwrap();

    // 5. transition: category.select
    let cat_acts: Vec<String> = cat_ids
        .iter()
        .map(|id| json!({ "type": "category.select", "id": id }).to_string())
        .collect();
    let (catsel_med, catsel_p95) = measure(warmup, iters, |i| {
        let resp = transition_impl(&dir_str, &cat_acts[i % cat_acts.len()], base_now + (i as i64) * 10);
        assert!(resp.starts_with("{\"ok\":true"));
    });

    // 6. transition: task.move (alternating between list0 and list1)
    let move_to_1 = json!({ "type": "task.move", "id": move_id, "listId": list1, "first": true }).to_string();
    let move_to_0 = json!({ "type": "task.move", "id": move_id, "listId": list0, "first": true }).to_string();
    let (move_med, move_p95) = measure(warmup, iters, |i| {
        let act = if i % 2 == 0 { &move_to_1 } else { &move_to_0 };
        let resp = transition_impl(&dir_str, act, base_now + (i as i64) * 10);
        assert!(resp.starts_with("{\"ok\":true"));
    });

    // 7. search (selective: ~12 hits)
    let selective_resp: Value = serde_json::from_str(&search_impl(&dir_str, "quantum-ledger")).unwrap();
    let selective_hits = selective_resp["results"].as_array().unwrap().len();
    assert!((5..=30).contains(&selective_hits), "unexpected selective hits: {selective_hits}");
    let (search_sel_med, search_sel_p95) = measure(warmup, iters, |_| {
        let resp = search_impl(&dir_str, "quantum-ledger");
        assert!(resp.starts_with("{\"ok\":true"));
    });

    // 8. search (broad: ~250 hits)
    let broad_resp: Value = serde_json::from_str(&search_impl(&dir_str, "roadmap")).unwrap();
    let broad_hits = broad_resp["results"].as_array().unwrap().len();
    assert!(broad_hits >= 150, "unexpected broad hits: {broad_hits}");
    let (search_broad_med, search_broad_p95) = measure(warmup, iters, |_| {
        let resp = search_impl(&dir_str, "roadmap");
        assert!(resp.starts_with("{\"ok\":true"));
    });

    println!("\n=== Noticas Android Rust Hot-Path Benchmark ===");
    println!("Fixture: 5 categories, 20 lists, 1,000 items ({ws_bytes} bytes workspace.json), {warmup} warmup + {iters} timed iters");
    println!("| Operation | Median (ms) | p95 (ms) |");
    println!("|---|---:|---:|");
    println!("| `open_local` (cold) | {open_cold_med:.3} | {open_cold_p95:.3} |");
    println!("| `open_local` (warm) | {open_warm_med:.3} | {open_warm_p95:.3} |");
    println!("| `transition` (`task.toggle`) | {toggle_med:.3} | {toggle_p95:.3} |");
    println!("| `transition` (`task.add`) | {add_med:.3} | {add_p95:.3} |");
    println!("| `transition` (`category.select`) | {catsel_med:.3} | {catsel_p95:.3} |");
    println!("| `transition` (`task.move`) | {move_med:.3} | {move_p95:.3} |");
    println!("| `search` (selective, {selective_hits} hits) | {search_sel_med:.3} | {search_sel_p95:.3} |");
    println!("| `search` (broad, {broad_hits} hits) | {search_broad_med:.3} | {search_broad_p95:.3} |");

    let _ = fs::remove_dir_all(&dir);
}
