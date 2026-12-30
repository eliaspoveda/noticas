use noticas_core::error::CoreError;
use noticas_core::model::{
    fit_workspace_limits, is_note, item_name, stamp_version, validate_state, Category, Item, List,
    Workspace,
};
use noticas_core::workspace_merge::MergeOutcome;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

fn task_count(c: &Category) -> usize {
    c.lists
        .iter()
        .filter(|l| l.shared_id.is_none())
        .map(|l| l.tasks.len())
        .sum()
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// Summary count of personal categories and items (e.g. `"2 categories, 14 tasks"`),
/// skipping shared-list pointer tasks.
pub fn workspace_summary_count(ws: &Workspace) -> String {
    let tasks: usize = ws.categories.iter().map(task_count).sum();
    format!(
        "{}, {}",
        plural(ws.categories.len(), "category", "categories"),
        plural(tasks, "task", "tasks")
    )
}

fn describe_category(c: &Category) -> String {
    if c.lists.is_empty() {
        return "Empty category".into();
    }
    format!(
        "{}, {}",
        plural(c.lists.len(), "list", "lists"),
        plural(task_count(c), "item", "items")
    )
}

fn describe_list(l: &List) -> String {
    if l.shared_id.is_some() {
        return "Shared list".into();
    }
    let notes = l.tasks.iter().filter(|t| is_note(t)).count();
    let tasks = l.tasks.len() - notes;
    match (tasks, notes) {
        (0, 0) => "Empty list".into(),
        (t, 0) => plural(t, "task", "tasks"),
        (0, n) => plural(n, "note", "notes"),
        (t, n) => format!(
            "{}, {}",
            plural(t, "task", "tasks"),
            plural(n, "note", "notes")
        ),
    }
}

fn reminder_value(t: &Item) -> Option<Value> {
    let mut v = serde_json::to_value(t.reminder.as_ref()?).ok()?;
    if let Some(o) = v.as_object_mut() {
        o.remove("next");
    }
    Some(v)
}

fn describe_reminder(r: Option<&Value>) -> String {
    let Some(r) = r else {
        return "No reminder".into();
    };
    let mut parts: Vec<String> = Vec::new();
    for k in ["date", "time"] {
        if let Some(s) = r.get(k).and_then(|v| v.as_str()) {
            if !s.is_empty() {
                parts.push(s.to_string());
            }
        }
    }
    if let Some(rep) = r.get("repeat").filter(|v| !v.is_null()) {
        let every = rep.get("every").map(|v| v.to_string()).unwrap_or_default();
        let unit = rep.get("unit").and_then(|v| v.as_str()).unwrap_or("");
        parts.push(format!("repeats every {every} {unit}"));
    }
    parts.join(" ")
}

fn images_len(t: &Item) -> usize {
    t.images.as_ref().map_or(0, |v| v.len())
}

fn describe_images(n: usize) -> String {
    match n {
        0 => "No images".into(),
        1 => "1 image".into(),
        n => format!("{n} images"),
    }
}

fn image_ids(t: &Item) -> Vec<String> {
    t.images
        .as_ref()
        .map(|v| v.iter().map(|i| i.id.clone()).collect())
        .unwrap_or_default()
}

fn describe_item(t: &Item) -> String {
    let mut parts: Vec<String> = Vec::new();
    if !t.title.is_empty() {
        parts.push(t.title.clone());
    }
    if !t.details.is_empty() {
        parts.push(t.details.clone());
    }
    if t.done {
        parts.push("Completed".into());
    }
    if t.reminder.is_some() {
        parts.push(format!(
            "Reminder: {}",
            describe_reminder(reminder_value(t).as_ref())
        ));
    }
    if images_len(t) > 0 {
        parts.push(describe_images(images_len(t)));
    }
    if parts.is_empty() {
        "Empty".into()
    } else {
        parts.join("\n")
    }
}

struct Index<'a> {
    categories: HashMap<&'a str, &'a Category>,
    lists: HashMap<&'a str, (&'a List, &'a Category)>,
    tasks: HashMap<&'a str, (&'a Item, &'a List, &'a Category)>,
    order: (Vec<&'a str>, Vec<&'a str>, Vec<&'a str>),
}

fn index(ws: &Workspace) -> Index<'_> {
    let mut ix = Index {
        categories: HashMap::new(),
        lists: HashMap::new(),
        tasks: HashMap::new(),
        order: (vec![], vec![], vec![]),
    };
    for c in &ws.categories {
        ix.categories.insert(&c.id, c);
        ix.order.0.push(&c.id);
        for l in &c.lists {
            ix.lists.insert(&l.id, (l, c));
            ix.order.1.push(&l.id);
            if l.shared_id.is_some() {
                continue;
            }
            for t in &l.tasks {
                ix.tasks.insert(&t.id, (t, l, c));
                ix.order.2.push(&t.id);
            }
        }
    }
    ix
}

fn ids<'a>(a: &[&'a str], b: &[&'a str]) -> Vec<&'a str> {
    let mut seen = HashSet::new();
    a.iter()
        .chain(b.iter())
        .filter(|id| seen.insert(**id))
        .copied()
        .collect()
}

/// When a workspace was last changed, in Unix ms: its own `updatedAt` when present, or the latest
/// timestamp found on its items, categories, lists or trash as a fallback for older snapshots.
pub fn workspace_updated_at(ws: &Workspace) -> Option<i64> {
    if let Some(t) = ws
        .extra
        .get("updatedAt")
        .and_then(|v| v.as_i64())
        .filter(|&t| t > 0)
    {
        return Some(t);
    }
    let mut latest = 0i64;
    let mut check = |v: Option<i64>| {
        if let Some(t) = v {
            if t > latest {
                latest = t;
            }
        }
    };
    for c in &ws.categories {
        check(c.archived_at);
        for l in &c.lists {
            check(l.archived_at);
            if l.shared_id.is_some() {
                continue;
            }
            for t in &l.tasks {
                check(t.edited);
                check(t.created);
            }
        }
    }
    for entry in &ws.trash {
        check(entry.deleted);
    }
    (latest > 0).then_some(latest)
}

/// Human-readable workspace differences between `device` and `cloud` (matching Web's `workspaceDifferences`).
/// Each entry carries a stable `id` (`cat:<id>`, `list:<id>`, `task:<id>`) accepted by `combine_by_choice`.
pub fn differences(device: &Workspace, cloud: &Workspace) -> Vec<Value> {
    let d = index(device);
    let c = index(cloud);
    let mut out = Vec::new();
    let diff = |id: String, title: &str, context: String, dev: String, cld: String| {
        json!({ "id": id, "title": title, "context": context, "device": dev, "cloud": cld })
    };

    for id in ids(&d.order.0, &c.order.0) {
        match (d.categories.get(id), c.categories.get(id)) {
            (Some(dv), None) => out.push(diff(
                format!("cat:{id}"),
                &dv.name,
                "Category".into(),
                describe_category(dv),
                "Not in cloud".into(),
            )),
            (None, Some(cl)) => out.push(diff(
                format!("cat:{id}"),
                &cl.name,
                "Category".into(),
                "Not on this device".into(),
                describe_category(cl),
            )),
            (Some(dv), Some(cl)) if dv.name != cl.name => out.push(diff(
                format!("cat:{id}"),
                &dv.name,
                "Category · Name".into(),
                dv.name.clone(),
                cl.name.clone(),
            )),
            _ => {}
        }
    }

    for id in ids(&d.order.1, &c.order.1) {
        match (d.lists.get(id), c.lists.get(id)) {
            (Some((l, cat)), None) => {
                if c.categories.contains_key(cat.id.as_str()) {
                    out.push(diff(
                        format!("list:{id}"),
                        &l.name,
                        format!("{} · List", cat.name),
                        describe_list(l),
                        "Not in cloud".into(),
                    ));
                }
            }
            (None, Some((l, cat))) => {
                if d.categories.contains_key(cat.id.as_str()) {
                    out.push(diff(
                        format!("list:{id}"),
                        &l.name,
                        format!("{} · List", cat.name),
                        "Not on this device".into(),
                        describe_list(l),
                    ));
                }
            }
            (Some((dl, dc)), Some((cl, cc))) => {
                let (mut dp, mut cp) = (Vec::new(), Vec::new());
                if dl.name != cl.name {
                    dp.push(format!("Name: {}", dl.name));
                    cp.push(format!("Name: {}", cl.name));
                }
                if dc.id != cc.id {
                    dp.push(format!("Category: {}", dc.name));
                    cp.push(format!("Category: {}", cc.name));
                }
                if !dp.is_empty() {
                    out.push(diff(
                        format!("list:{id}"),
                        &dl.name,
                        format!("{} · List", dc.name),
                        dp.join("\n"),
                        cp.join("\n"),
                    ));
                }
            }
            _ => {}
        }
    }

    for id in ids(&d.order.2, &c.order.2) {
        match (d.tasks.get(id), c.tasks.get(id)) {
            (Some((t, l, cat)), None) => {
                if c.lists.contains_key(l.id.as_str()) {
                    out.push(diff(
                        format!("task:{id}"),
                        &item_name(t),
                        format!("{} › {}", cat.name, l.name),
                        describe_item(t),
                        "Not in cloud".into(),
                    ));
                }
            }
            (None, Some((t, l, cat))) => {
                if d.lists.contains_key(l.id.as_str()) {
                    out.push(diff(
                        format!("task:{id}"),
                        &item_name(t),
                        format!("{} › {}", cat.name, l.name),
                        "Not on this device".into(),
                        describe_item(t),
                    ));
                }
            }
            (Some((dt, dl, dc)), Some((ct, cl, cc))) => {
                let (mut dp, mut cp) = (Vec::new(), Vec::new());
                if dl.id != cl.id {
                    dp.push(format!("List: {} › {}", dc.name, dl.name));
                    cp.push(format!("List: {} › {}", cc.name, cl.name));
                }
                if is_note(dt) != is_note(ct) {
                    dp.push(if is_note(dt) { "Note" } else { "Task" }.into());
                    cp.push(if is_note(ct) { "Note" } else { "Task" }.into());
                }
                let or_empty = |s: &str| {
                    if s.is_empty() {
                        "Empty".to_string()
                    } else {
                        s.to_string()
                    }
                };
                if dt.title != ct.title {
                    dp.push(format!("Title: {}", or_empty(&dt.title)));
                    cp.push(format!("Title: {}", or_empty(&ct.title)));
                }
                if dt.details != ct.details {
                    dp.push(format!("Details: {}", or_empty(&dt.details)));
                    cp.push(format!("Details: {}", or_empty(&ct.details)));
                }
                if dt.done != ct.done {
                    dp.push(if dt.done { "Completed" } else { "Open" }.into());
                    cp.push(if ct.done { "Completed" } else { "Open" }.into());
                }
                let (dr, cr) = (reminder_value(dt), reminder_value(ct));
                if dr != cr {
                    dp.push(format!("Reminder: {}", describe_reminder(dr.as_ref())));
                    cp.push(format!("Reminder: {}", describe_reminder(cr.as_ref())));
                }
                if image_ids(dt) != image_ids(ct) {
                    dp.push(describe_images(images_len(dt)));
                    cp.push(describe_images(images_len(ct)));
                }
                if dt.parent_id != ct.parent_id {
                    dp.push(
                        if dt.parent_id.is_some() {
                            "Subtask"
                        } else {
                            "Top-level task"
                        }
                        .into(),
                    );
                    cp.push(
                        if ct.parent_id.is_some() {
                            "Subtask"
                        } else {
                            "Top-level task"
                        }
                        .into(),
                    );
                }
                if !dp.is_empty() {
                    let name = {
                        let n = item_name(dt);
                        if n.is_empty() {
                            item_name(ct)
                        } else {
                            n
                        }
                    };
                    out.push(diff(
                        format!("task:{id}"),
                        &name,
                        format!("{} › {}", dc.name, dl.name),
                        dp.join("\n"),
                        cp.join("\n"),
                    ));
                }
            }
            _ => {}
        }
    }
    out
}

/// Combines `device` and `cloud` workspaces using per-difference choices (`"device"` or `"cloud"`)
/// keyed by the diff IDs returned by `differences`.
pub fn combine_by_choice(
    device: &Workspace,
    cloud: &Workspace,
    choices: &HashMap<String, String>,
    now: i64,
) -> MergeOutcome {
    let pick_cloud = |key: &str| choices.get(key).map(|s| s.as_str()) == Some("cloud");
    let mut result = device.clone();
    let dev_ix = index(device);
    let cld_ix = index(cloud);

    // 1. Categories
    result.categories.retain(|cat| {
        cld_ix.categories.contains_key(cat.id.as_str()) || !pick_cloud(&format!("cat:{}", cat.id))
    });
    for cld_cat in &cloud.categories {
        let key = format!("cat:{}", cld_cat.id);
        if !dev_ix.categories.contains_key(cld_cat.id.as_str()) {
            if pick_cloud(&key) {
                let mut added = cld_cat.clone();
                added
                    .lists
                    .retain(|list| !dev_ix.lists.contains_key(list.id.as_str()));
                for list in &mut added.lists {
                    if list.shared_id.is_none() {
                        list.tasks
                            .retain(|task| !dev_ix.tasks.contains_key(task.id.as_str()));
                    }
                }
                result.categories.push(added);
            }
        } else if pick_cloud(&key) {
            if let Some(target) = result.categories.iter_mut().find(|c| c.id == cld_cat.id) {
                target.name = cld_cat.name.clone();
                target.icon = cld_cat.icon.clone();
                target.archived_at = cld_cat.archived_at;
            }
        }
    }

    // 2. Lists
    for cat in &mut result.categories {
        let cat_id = cat.id.clone();
        cat.lists.retain(|list| {
            if !dev_ix.lists.contains_key(list.id.as_str())
                || cld_ix.lists.contains_key(list.id.as_str())
            {
                return true;
            }
            if !cld_ix.categories.contains_key(cat_id.as_str()) {
                return true;
            }
            !pick_cloud(&format!("list:{}", list.id))
        });
    }
    let mut existing_lists: HashSet<String> = result
        .categories
        .iter()
        .flat_map(|c| c.lists.iter().map(|l| l.id.clone()))
        .collect();
    for cld_cat in &cloud.categories {
        for cld_list in &cld_cat.lists {
            let key = format!("list:{}", cld_list.id);
            if !dev_ix.lists.contains_key(cld_list.id.as_str()) {
                if dev_ix.categories.contains_key(cld_cat.id.as_str())
                    && pick_cloud(&key)
                    && !existing_lists.contains(&cld_list.id)
                {
                    if let Some(dest) = result.categories.iter_mut().find(|c| c.id == cld_cat.id) {
                        let mut added = cld_list.clone();
                        if added.shared_id.is_none() {
                            added
                                .tasks
                                .retain(|task| !dev_ix.tasks.contains_key(task.id.as_str()));
                        }
                        dest.lists.push(added);
                        existing_lists.insert(cld_list.id.clone());
                    }
                }
            } else if pick_cloud(&key) {
                let mut found: Option<(usize, usize)> = None;
                for (ci, c) in result.categories.iter().enumerate() {
                    if let Some(li) = c.lists.iter().position(|l| l.id == cld_list.id) {
                        found = Some((ci, li));
                        break;
                    }
                }
                if let Some((ci, li)) = found {
                    let target = &mut result.categories[ci].lists[li];
                    target.name = cld_list.name.clone();
                    target.sort_order = cld_list.sort_order.clone();
                    target.archived_at = cld_list.archived_at;
                    let dest_ci = result.categories.iter().position(|c| c.id == cld_cat.id);
                    if let Some(dci) = dest_ci {
                        if dci != ci {
                            let moved = result.categories[ci].lists.remove(li);
                            result.categories[dci].lists.push(moved);
                        }
                    }
                } else if let Some((dev_list, _)) = dev_ix.lists.get(cld_list.id.as_str()) {
                    if let Some(dest) = result.categories.iter_mut().find(|c| c.id == cld_cat.id) {
                        let mut rescued = (*dev_list).clone();
                        rescued.name = cld_list.name.clone();
                        rescued.sort_order = cld_list.sort_order.clone();
                        rescued.archived_at = cld_list.archived_at;
                        dest.lists.push(rescued);
                        existing_lists.insert(cld_list.id.clone());
                    }
                }
            }
        }
    }

    // 3. Tasks/Notes
    for cat in &mut result.categories {
        for list in &mut cat.lists {
            if list.shared_id.is_some() {
                continue;
            }
            let list_id = list.id.clone();
            list.tasks.retain(|task| {
                if !dev_ix.tasks.contains_key(task.id.as_str())
                    || cld_ix.tasks.contains_key(task.id.as_str())
                {
                    return true;
                }
                if !cld_ix.lists.contains_key(list_id.as_str()) {
                    return true;
                }
                !pick_cloud(&format!("task:{}", task.id))
            });
        }
    }
    let mut existing_tasks: HashSet<String> = result
        .categories
        .iter()
        .flat_map(|c| {
            c.lists
                .iter()
                .flat_map(|l| l.tasks.iter().map(|t| t.id.clone()))
        })
        .collect();
    for cld_cat in &cloud.categories {
        for cld_list in &cld_cat.lists {
            if cld_list.shared_id.is_some() {
                continue;
            }
            for cld_task in &cld_list.tasks {
                let key = format!("task:{}", cld_task.id);
                if !dev_ix.tasks.contains_key(cld_task.id.as_str()) {
                    if dev_ix.lists.contains_key(cld_list.id.as_str())
                        && pick_cloud(&key)
                        && !existing_tasks.contains(&cld_task.id)
                    {
                        'add: for c in &mut result.categories {
                            for l in &mut c.lists {
                                if l.id == cld_list.id && l.shared_id.is_none() {
                                    l.tasks.push(cld_task.clone());
                                    existing_tasks.insert(cld_task.id.clone());
                                    break 'add;
                                }
                            }
                        }
                    }
                } else if pick_cloud(&key) {
                    let mut found: Option<(usize, usize, usize)> = None;
                    'find: for (ci, c) in result.categories.iter().enumerate() {
                        for (li, l) in c.lists.iter().enumerate() {
                            if l.shared_id.is_some() {
                                continue;
                            }
                            if let Some(ti) = l.tasks.iter().position(|t| t.id == cld_task.id) {
                                found = Some((ci, li, ti));
                                break 'find;
                            }
                        }
                    }
                    let mut dest: Option<(usize, usize)> = None;
                    'dest: for (dci, c) in result.categories.iter().enumerate() {
                        for (dli, l) in c.lists.iter().enumerate() {
                            if l.id == cld_list.id && l.shared_id.is_none() {
                                dest = Some((dci, dli));
                                break 'dest;
                            }
                        }
                    }
                    if let Some((ci, li, ti)) = found {
                        if let Some((dci, dli)) = dest {
                            if (dci, dli) != (ci, li) {
                                result.categories[ci].lists[li].tasks.remove(ti);
                                result.categories[dci].lists[dli]
                                    .tasks
                                    .push(cld_task.clone());
                            } else {
                                result.categories[ci].lists[li].tasks[ti] = cld_task.clone();
                            }
                        } else {
                            result.categories[ci].lists[li].tasks[ti] = cld_task.clone();
                        }
                    } else if let Some((dci, dli)) = dest {
                        result.categories[dci].lists[dli]
                            .tasks
                            .push(cld_task.clone());
                    }
                }
            }
        }
    }

    // 4. Repair dangling or note parentId references.
    for cat in &mut result.categories {
        for list in &mut cat.lists {
            if list.shared_id.is_some() {
                continue;
            }
            let valid_parents: HashSet<String> = list
                .tasks
                .iter()
                .filter(|t| !is_note(t))
                .map(|t| t.id.clone())
                .collect();
            for task in &mut list.tasks {
                if let Some(ref pid) = task.parent_id {
                    if !valid_parents.contains(pid) || pid == &task.id {
                        task.parent_id = None;
                    }
                }
            }
        }
    }

    // 5. Deduplicate live IDs out of trash, keep valid selected_id, and stamp updatedAt.
    let mut live_ids: HashSet<String> = HashSet::new();
    for cat in &result.categories {
        live_ids.insert(cat.id.clone());
        for list in &cat.lists {
            live_ids.insert(list.id.clone());
            for task in &list.tasks {
                live_ids.insert(task.id.clone());
            }
        }
    }
    result.trash.retain(|entry| {
        entry
            .entity
            .get("id")
            .and_then(|v| v.as_str())
            .is_none_or(|id| !live_ids.contains(id))
    });
    if !result
        .selected_id
        .as_deref()
        .is_some_and(|sid| result.categories.iter().any(|c| c.id == sid))
    {
        result.selected_id = result.categories.first().map(|c| c.id.clone());
    }
    let latest = workspace_updated_at(device)
        .into_iter()
        .chain(workspace_updated_at(cloud))
        .chain(std::iter::once(now))
        .max()
        .unwrap_or(now);
    result
        .extra
        .insert("updatedAt".into(), Value::Number(latest.into()));

    if let Err(err) = fit_workspace_limits(&mut result, now) {
        return match err {
            CoreError::WorkspaceLimit(d) => MergeOutcome::Limit(d.message),
            _ => MergeOutcome::Unmergeable,
        };
    }
    stamp_version(&mut result);
    if validate_state(&result) {
        MergeOutcome::Merged(result)
    } else {
        MergeOutcome::Unmergeable
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use noticas_core::model::initial_state;

    #[test]
    fn differences_and_summary_count_describe_divergent_workspaces_and_skip_shared_lists() {
        let mut cloud = initial_state(Some("me"));
        cloud.extra.insert("updatedAt".into(), json!(1_700_000_000_000i64));
        let mut device = cloud.clone();
        device.categories[0].name = "Renamed Cat".into();
        device.categories[0].lists[0].tasks[0].title = "Changed On Device".into();
        device.extra.insert("updatedAt".into(), json!(1_700_000_050_000i64));

        assert_eq!(workspace_updated_at(&cloud), Some(1_700_000_000_000));
        assert_eq!(workspace_updated_at(&device), Some(1_700_000_050_000));

        let diffs = differences(&device, &cloud);
        assert!(diffs
            .iter()
            .any(|x| x["context"] == "Category · Name" && x["device"] == "Renamed Cat"));
        assert!(diffs.iter().any(|x| x["device"]
            .as_str()
            .unwrap()
            .starts_with("Title: Changed On Device")));
        assert!(differences(&cloud, &cloud).is_empty());

        let mut shared_dev = cloud.clone();
        let mut shared_list = shared_dev.categories[0].lists[0].clone();
        shared_list.id = "shared-ptr".into();
        shared_list.shared_id = Some("sid-1".into());
        shared_dev.categories[0].lists.push(shared_list);
        let mut shared_cld = shared_dev.clone();
        shared_cld.categories[0]
            .lists
            .last_mut()
            .unwrap()
            .tasks
            .clear();
        assert_eq!(
            workspace_summary_count(&shared_dev),
            workspace_summary_count(&shared_cld)
        );
    }

    #[test]
    fn combine_by_choice_applies_mixed_choices_and_repairs_dangling_subtasks() {
        let base = initial_state(Some("me"));
        let cat_id = base.categories[0].id.clone();
        let list_id = base.categories[0].lists[0].id.clone();
        let t0_id = base.categories[0].lists[0].tasks[0].id.clone();

        let mut device = base.clone();
        device.categories[0].name = "Device Cat".into();
        device.categories[0].lists[0].tasks[0].title = "Device Task 0".into();
        let dev_parent: Item = serde_json::from_value(json!({
            "id": "dev-only-parent",
            "title": "Dev Parent",
            "details": "",
            "done": false
        }))
        .unwrap();
        let sub_item: Item = serde_json::from_value(json!({
            "id": "shared-sub",
            "title": "Subtask Kept",
            "details": "",
            "done": false,
            "parentId": "dev-only-parent"
        }))
        .unwrap();
        device.categories[0].lists[0].tasks.push(dev_parent);
        device.categories[0].lists[0].tasks.push(sub_item.clone());

        let mut cloud = base.clone();
        cloud.categories[0].name = "Cloud Cat".into();
        cloud.categories[0].lists[0].tasks[0].title = "Cloud Task 0".into();
        let mut cloud_sub = sub_item;
        cloud_sub.parent_id = None;
        cloud.categories[0].lists[0].tasks.push(cloud_sub);
        let cld_only: Item = serde_json::from_value(json!({
            "id": "cld-only-task",
            "title": "From Cloud Only",
            "details": "",
            "done": false
        }))
        .unwrap();
        cloud.categories[0].lists[0].tasks.push(cld_only);

        let mut choices = HashMap::new();
        choices.insert(format!("cat:{cat_id}"), "cloud".to_string());
        choices.insert(format!("task:{t0_id}"), "device".to_string());
        // Drop dev-only-parent by choosing cloud ("Not in cloud") while keeping shared-sub from device
        choices.insert("task:dev-only-parent".to_string(), "cloud".to_string());
        choices.insert("task:shared-sub".to_string(), "device".to_string());
        choices.insert("task:cld-only-task".to_string(), "cloud".to_string());

        let now = 1_800_000_000_000i64;
        let MergeOutcome::Merged(merged) = combine_by_choice(&device, &cloud, &choices, now) else {
            panic!("expected Merged outcome");
        };
        assert_eq!(merged.categories[0].name, "Cloud Cat");
        let list = &merged.categories[0].lists[0];
        assert_eq!(list.id, list_id);
        assert_eq!(
            list.tasks.iter().find(|t| t.id == t0_id).unwrap().title,
            "Device Task 0"
        );
        assert!(!list.tasks.iter().any(|t| t.id == "dev-only-parent"));
        let repaired_sub = list.tasks.iter().find(|t| t.id == "shared-sub").unwrap();
        assert_eq!(
            repaired_sub.parent_id, None,
            "dangling parentId must be repaired to top-level"
        );
        assert!(list.tasks.iter().any(|t| t.id == "cld-only-task"));
    }

    #[test]
    fn combine_by_choice_handles_list_moved_into_cloud_only_category_without_duplicates() {
        let base = initial_state(Some("me"));
        let c1_id = base.categories[0].id.clone();
        let l1_id = base.categories[0].lists[0].id.clone();
        let t0_id = base.categories[0].lists[0].tasks[0].id.clone();

        let mut device = base.clone();
        device.categories[0].lists[0].tasks[0].title = "Device Edit".into();
        let mut dev_only_list = device.categories[0].lists[0].clone();
        dev_only_list.id = "dev-only-list".into();
        dev_only_list.name = "Dev Only".into();
        dev_only_list.tasks.clear();
        device.categories[0].lists.push(dev_only_list);

        let mut cloud = base.clone();
        let mut moved_list = cloud.categories[0].lists.remove(0);
        moved_list.name = "Moved On Cloud".into();
        moved_list.tasks[0].title = "Cloud Edit".into();
        let mut cloud_only_cat = cloud.categories[0].clone();
        cloud_only_cat.id = "cloud-only-cat".into();
        cloud_only_cat.name = "Cloud Only Cat".into();
        cloud_only_cat.lists = vec![moved_list];
        cloud.categories.push(cloud_only_cat);

        let mut choices = HashMap::new();
        choices.insert("cat:cloud-only-cat".to_string(), "cloud".to_string());
        choices.insert(format!("list:{l1_id}"), "cloud".to_string());
        choices.insert("list:dev-only-list".to_string(), "device".to_string());
        choices.insert(format!("task:{t0_id}"), "device".to_string());

        let MergeOutcome::Merged(merged) =
            combine_by_choice(&device, &cloud, &choices, 1_800_000_000_000)
        else {
            panic!("expected Merged outcome when list moved into cloud-only category");
        };
        let c1 = merged.categories.iter().find(|c| c.id == c1_id).unwrap();
        let c2 = merged
            .categories
            .iter()
            .find(|c| c.id == "cloud-only-cat")
            .unwrap();
        assert!(!c1.lists.iter().any(|l| l.id == l1_id));
        assert!(c1.lists.iter().any(|l| l.id == "dev-only-list"));
        assert_eq!(c2.lists.iter().map(|l| l.id.as_str()).collect::<Vec<_>>(), vec![l1_id.as_str()]);
        assert_eq!(c2.lists[0].name, "Moved On Cloud");
        assert_eq!(
            c2.lists[0].tasks.iter().find(|t| t.id == t0_id).unwrap().title,
            "Device Edit"
        );
    }

    #[test]
    fn combine_by_choice_handles_task_moved_into_cloud_only_list_and_rescued_list() {
        let base = initial_state(Some("me"));
        let c1_id = base.categories[0].id.clone();
        let l1_id = base.categories[0].lists[0].id.clone();
        let t0_id = base.categories[0].lists[0].tasks[0].id.clone();

        let mut device = base.clone();
        let mut shared_list = device.categories[0].lists[0].clone();
        shared_list.id = "shared-list".into();
        shared_list.name = "Shared".into();
        shared_list.tasks.clear();
        let mut dev_only_cat = device.categories[0].clone();
        dev_only_cat.id = "dev-only-cat".into();
        dev_only_cat.name = "Dev Cat".into();
        dev_only_cat.lists = vec![shared_list.clone()];
        device.categories.push(dev_only_cat);

        let mut cloud = base.clone();
        let mut moved_task = cloud.categories[0].lists[0].tasks.remove(0);
        moved_task.title = "Moved To Cloud List".into();
        let mut cloud_only_list = cloud.categories[0].lists[0].clone();
        cloud_only_list.id = "cloud-only-list".into();
        cloud_only_list.name = "Cloud List".into();
        cloud_only_list.tasks = vec![moved_task];
        cloud.categories[0].lists.push(cloud_only_list);
        shared_list.name = "Shared Renamed".into();
        cloud.categories[0].lists.push(shared_list);

        let mut choices = HashMap::new();
        choices.insert("cat:dev-only-cat".to_string(), "cloud".to_string());
        choices.insert("list:cloud-only-list".to_string(), "cloud".to_string());
        choices.insert("list:shared-list".to_string(), "cloud".to_string());
        choices.insert(format!("task:{t0_id}"), "cloud".to_string());

        let MergeOutcome::Merged(merged) =
            combine_by_choice(&device, &cloud, &choices, 1_800_000_000_000)
        else {
            panic!("expected Merged outcome");
        };
        assert!(!merged.categories.iter().any(|c| c.id == "dev-only-cat"));
        let c1 = merged.categories.iter().find(|c| c.id == c1_id).unwrap();
        let l1 = c1.lists.iter().find(|l| l.id == l1_id).unwrap();
        assert!(!l1.tasks.iter().any(|t| t.id == t0_id));
        let cld_list = c1.lists.iter().find(|l| l.id == "cloud-only-list").unwrap();
        assert_eq!(
            cld_list.tasks.iter().find(|t| t.id == t0_id).unwrap().title,
            "Moved To Cloud List"
        );
        let rescued = c1.lists.iter().find(|l| l.id == "shared-list").unwrap();
        assert_eq!(rescued.name, "Shared Renamed");
    }
}
