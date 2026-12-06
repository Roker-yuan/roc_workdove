use crate::{from, vault, Desktop, Inner};
use clipboard_rs::{Clipboard, ClipboardContent, ClipboardContext};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;
use vault::{now, Draft, Entry, Records, Result, Space, TRASH_SECONDS};
use zeroize::Zeroizing;

pub fn view(inner: &Inner) -> (Vec<Value>, Vec<Value>, Vec<Value>) {
    let Some(session) = &inner.session else {
        return Default::default();
    };
    let records = &session.records;
    let spaces = records
        .spaces
        .iter()
        .map(|space| {
            json!({
                "id": space.id, "name": space.name, "protected": space.protected,
                "locked": space.protected && !inner.verified_spaces.contains(&space.id),
                "count": records.entries.iter().filter(|entry| entry.space == space.id).count()
            })
        })
        .collect();
    let entries = records.entries.iter().filter(|entry| records.accessible(entry.space, &inner.verified_spaces))
        .map(|entry| json!({
            "id": entry.id, "title": entry.title, "url": entry.url(), "username": entry.username,
            "space": entry.space, "notes": entry.notes, "created": entry.created, "updated": entry.updated,
            "passwordChangedAt": entry.password_changed_at(),
            "strength": entry.strength(),
            "history": entry.history.iter().map(|change| json!({"id":change.id,"changed":change.changed})).collect::<Vec<_>>()
        })).collect();
    let trash = if inner.verified_admin {
        records
            .trash
            .iter()
            .filter(|item| now().saturating_sub(item.deleted) < TRASH_SECONDS)
            .map(|item| {
                json!({
                    "id":item.entry.id, "title":item.entry.title, "deleted":item.deleted,
                    "space":records.spaces.iter().find(|space| space.id == item.entry.space)
                        .map(|space| space.name.as_str()).unwrap_or("公共")
                })
            })
            .collect()
    } else {
        Vec::new()
    };
    (spaces, entries, trash)
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Change {
    Save {
        draft: Draft,
    },
    Move {
        id: Uuid,
        space: Uuid,
    },
    Delete {
        id: Uuid,
    },
    SaveSpace {
        id: Option<Uuid>,
        name: String,
        protected: bool,
    },
    ReorderSpace {
        id: Uuid,
        up: bool,
    },
    DeleteSpace {
        id: Uuid,
    },
    Restore {
        id: Uuid,
    },
    Purge {
        id: Uuid,
    },
}

fn index(records: &Records, id: Uuid, inner: &Inner) -> Result<usize> {
    records
        .entries
        .iter()
        .position(|entry| entry.id == id && records.accessible(entry.space, &inner.verified_spaces))
        .ok_or_else(|| "账号已移除，或所属空间已锁定。".into())
}

pub(crate) fn apply(records: &mut Records, inner: &Inner, change: Change) -> Result<Option<Uuid>> {
    match change {
        Change::Save { draft } => {
            if !records.accessible(draft.space, &inner.verified_spaces) {
                return Err("请先解锁目标空间。".into());
            }
            let existing = draft.id.map(|id| index(records, id, inner)).transpose()?;
            let entry = vault::entry(draft, existing.map(|index| &records.entries[index]))?;
            let id = entry.id;
            match existing {
                Some(index) if records.entries[index].space == entry.space => {
                    records.entries[index] = entry
                }
                Some(index) => {
                    records.entries.remove(index);
                    records.entries.push(entry);
                }
                None => records.entries.push(entry),
            }
            return Ok(Some(id));
        }
        Change::Delete { id } => {
            let index = index(records, id, inner)?;
            let entry = records.entries.remove(index);
            records.add_trash(entry);
        }
        Change::Move { id, space } => {
            let index = index(records, id, inner)?;
            if !records.accessible(space, &inner.verified_spaces) {
                return Err("请先解锁目标空间。".into());
            }
            if records.entries[index].space != space {
                let mut entry = records.entries.remove(index);
                entry.space = space;
                entry.updated = now();
                records.entries.push(entry);
            }
            return Ok(Some(id));
        }
        Change::SaveSpace {
            id,
            name,
            protected,
        } => {
            let name = name.trim().to_owned();
            if name.is_empty() || name.chars().count() > 32 {
                return Err("空间名称应为 1 至 32 个字符。".into());
            }
            if records.spaces.iter().any(|space| {
                Some(space.id) != id && space.name.to_lowercase() == name.to_lowercase()
            }) {
                return Err("已有同名空间。".into());
            }
            if let Some(id) = id {
                let space = records
                    .spaces
                    .iter_mut()
                    .find(|space| space.id == id && !id.is_nil())
                    .ok_or("公共空间不可修改。")?;
                if space.protected
                    && (!inner.verified_spaces.contains(&id)
                        || (!protected && !inner.verified_admin))
                {
                    return Err("需要主密码验证。".into());
                }
                *space = Space {
                    id,
                    name,
                    protected,
                };
            } else {
                let id = Uuid::new_v4();
                records.spaces.push(Space {
                    id,
                    name,
                    protected,
                });
                return Ok(Some(id));
            }
        }
        Change::ReorderSpace { id, up } => {
            let index = records
                .spaces
                .iter()
                .position(|space| space.id == id && !id.is_nil())
                .ok_or("公共空间固定在首位。")?;
            let next = if up {
                index.saturating_sub(1).max(1)
            } else {
                (index + 1).min(records.spaces.len() - 1)
            };
            records.spaces.swap(index, next);
        }
        Change::DeleteSpace { id } => {
            if id.is_nil() {
                return Err("公共空间不可删除。".into());
            }
            if !inner.verified_admin {
                return Err("需要主密码验证。".into());
            }
            let mut retained = Vec::new();
            for entry in std::mem::take(&mut records.entries) {
                if entry.space == id {
                    records.add_trash(entry);
                } else {
                    retained.push(entry);
                }
            }
            records.entries = retained;
            records.spaces.retain(|space| space.id != id);
        }
        Change::Restore { id } | Change::Purge { id } => {
            if !inner.verified_admin {
                return Err("请先验证主密码。".into());
            }
            let index = records
                .trash
                .iter()
                .position(|item| item.entry.id == id)
                .ok_or("记录已过期或已移除。")?;
            let mut item = records.trash.remove(index);
            if matches!(change, Change::Restore { .. }) {
                if !records
                    .spaces
                    .iter()
                    .any(|space| space.id == item.entry.space)
                {
                    item.entry.space = Uuid::nil();
                }
                item.entry.updated = now();
                records.entries.push(item.entry);
            }
        }
    }
    Ok(None)
}

#[tauri::command]
pub fn vault_manage(
    window: WebviewWindow,
    desktop: State<Desktop>,
    change: Change,
) -> Result<Value> {
    from(&window, "main")?;
    let mut inner = desktop.state.lock().unwrap();
    let mut proposed = inner
        .session
        .as_ref()
        .ok_or("请先解锁保险库。")?
        .records
        .clone();
    proposed
        .trash
        .retain(|item| now().saturating_sub(item.deleted) < TRASH_SECONDS);
    let id = apply(&mut proposed, &inner, change)?;
    let session = inner.session.as_mut().ok_or("请先解锁保险库。")?;
    vault::save(&desktop.file(), session, &proposed, false)?;
    session.records = proposed;
    inner.touch();
    Ok(json!({"status": desktop.view(&inner), "id": id}))
}

#[tauri::command]
pub async fn vault_verify(
    window: WebviewWindow,
    app: AppHandle,
    space: Option<Uuid>,
    password: String,
) -> Result<Value> {
    from(&window, "main")?;
    let desktop = app.state::<Desktop>();
    let file = desktop.file();
    let generation = {
        let mut inner = desktop.state.lock().unwrap();
        let session = inner.session.as_ref().ok_or("请先解锁保险库。")?;
        if space.is_some_and(|id| !session.records.spaces.iter().any(|space| space.id == id)) {
            return Err("空间已移除。".into());
        }
        if inner.busy {
            return Err("正在验证，请稍后重试。".into());
        }
        inner.busy = true;
        inner.generation
    };
    let result = tauri::async_runtime::spawn_blocking(move || {
        vault::open(&file, &Zeroizing::new(password), false).map(drop)
    })
    .await
    .map_err(|error| error.to_string());
    let mut inner = desktop.state.lock().unwrap();
    inner.busy = false;
    result??;
    if inner.generation != generation || inner.session.is_none() {
        return Err("保险库已锁定。".into());
    }
    if let Some(id) = space {
        inner.verified_spaces.insert(id);
    } else {
        inner.verified_admin = true;
    }
    inner.touch();
    Ok(desktop.view(&inner))
}

const CLIP_MARKER: &str = "com.workdove.concealed";

pub(crate) fn copy_private(app: AppHandle, value: String, seconds: u64) -> Result<()> {
    let clipboard = ClipboardContext::new().map_err(|error| error.to_string())?;
    let marker = Uuid::new_v4().as_bytes().to_vec();
    clipboard
        .set(vec![
            ClipboardContent::Text(value),
            ClipboardContent::Other(CLIP_MARKER.into(), marker.clone()),
            ClipboardContent::Other(
                if cfg!(windows) {
                    "CanIncludeInClipboardHistory"
                } else {
                    "org.nspasteboard.ConcealedType"
                }
                .into(),
                vec![0; 4],
            ),
        ])
        .map_err(|error| error.to_string())?;
    if clipboard.get_buffer(CLIP_MARKER).ok().as_ref() != Some(&marker) {
        let _ = clipboard.clear();
        return Err("无法安全地复制内容。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(Duration::from_secs(seconds));
        let _ = app.run_on_main_thread(move || {
            if let Ok(clipboard) = ClipboardContext::new() {
                if clipboard.get_buffer(CLIP_MARKER).ok().as_ref() == Some(&marker) {
                    let _ = clipboard.clear();
                }
            }
        });
    });
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Operation {
    Open,
    CopyUrl,
    CopyUsername,
    CopyPassword,
    Reveal,
    CopyHistory,
    RevealHistory,
    CopyRecord,
}

#[tauri::command]
pub fn vault_field(
    window: WebviewWindow,
    app: AppHandle,
    desktop: State<Desktop>,
    id: Uuid,
    operation: Operation,
    history: Option<Uuid>,
) -> Result<Option<String>> {
    from(&window, "main")?;
    let mut inner = desktop.state.lock().unwrap();
    let session = inner.session.as_ref().ok_or("请先解锁保险库。")?;
    let entry: &Entry = &session.records.entries[index(&session.records, id, &inner)?];
    if matches!(operation, Operation::CopyRecord) && !inner.verified_admin {
        return Err("请先验证主密码。".into());
    }
    let value = if matches!(operation, Operation::CopyRecord) {
        format!(
            "名称：{}\n登录网址：{}\n用户名：{}\n密码：{}",
            entry.title,
            entry.url(),
            entry.username,
            entry.password
        )
    } else {
        match operation {
            Operation::Open | Operation::CopyUrl => entry.url(),
            Operation::CopyUsername => &entry.username,
            Operation::CopyPassword | Operation::Reveal => &entry.password,
            Operation::CopyHistory | Operation::RevealHistory => entry
                .history
                .iter()
                .find(|change| Some(change.id) == history)
                .map(|change| change.password.as_str())
                .ok_or("历史密码已移除。")?,
            Operation::CopyRecord => unreachable!(),
        }
        .to_owned()
    };
    inner.touch();
    let clipboard_seconds = inner.settings.clipboard_seconds;
    drop(inner);
    match operation {
        Operation::Open => {
            let url = vault::login_url(&value)?.ok_or("此账号未填写网址。")?;
            app.opener()
                .open_url(url.as_str(), None::<&str>)
                .map_err(|error| error.to_string())?;
        }
        Operation::Reveal | Operation::RevealHistory => return Ok(Some(value)),
        _ => copy_private(app, value, clipboard_seconds)?,
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moving_a_record_preserves_its_fields_and_requires_access_to_both_spaces() {
        let mut records = Records::default();
        let mut inner = Inner::default();
        let public = Uuid::nil();
        let protected = Uuid::from_u128(31);
        records.spaces.push(Space {
            id: protected,
            name: "Personal".into(),
            protected: true,
        });
        let mut entry = vault::entry(
            Draft {
                id: None,
                title: "Demo".into(),
                url: "https://example.test/login".into(),
                username: "fixture".into(),
                password: "dummy password".into(),
                space: public,
                notes: "test note".into(),
            },
            None,
        )
        .unwrap();
        entry.history.push(vault::PasswordChange {
            id: Uuid::new_v4(),
            password: "previous dummy password".into(),
            changed: 1,
        });
        let id = entry.id;
        records.entries.push(entry.clone());
        let move_to_protected = || Change::Move { id, space: protected };
        assert!(apply(&mut records, &inner, move_to_protected()).is_err());
        assert_eq!(records.entries[0].space, public);
        inner.verified_spaces.insert(protected);
        assert_eq!(apply(&mut records, &inner, move_to_protected()).unwrap(), Some(id));
        entry.space = protected;
        entry.updated = records.entries[0].updated;
        assert_eq!(serde_json::to_value(&records.entries).unwrap(), json!([entry]));
        inner.verified_spaces.clear();
        assert!(apply(&mut records, &inner, Change::Move { id, space: public }).is_err());
        assert_eq!(records.entries[0].space, protected);
    }

    #[test]
    fn keeps_protected_records_hidden_and_requires_verification_for_trash() {
        let directory = tempfile::tempdir().unwrap();
        let mut session = vault::open(
            &directory.path().join("vault.json"),
            "test-only password",
            true,
        )
        .unwrap();
        let space = Uuid::from_u128(31);
        session.records.spaces.push(Space {
            id: space,
            name: "Personal".into(),
            protected: true,
        });
        let entry = vault::entry(
            Draft {
                id: None,
                title: "Demo".into(),
                url: "example.test".into(),
                username: "fixture".into(),
                password: "dummy password".into(),
                space,
                notes: "private test value".into(),
            },
            None,
        )
        .unwrap();
        let id = entry.id;
        session.records.entries.push(entry);
        let mut records = session.records.clone();
        let mut inner = Inner {
            session: Some(session),
            ..Inner::default()
        };
        assert!(view(&inner).1.is_empty());
        assert!(apply(&mut records, &inner, Change::Delete { id }).is_err());
        inner.verified_spaces.insert(space);
        assert_eq!(view(&inner).1[0]["title"], "Demo");
        assert!(view(&inner).1[0].get("password").is_none());
        apply(&mut records, &inner, Change::Delete { id }).unwrap();
        assert!(records.entries.is_empty());
        assert!(apply(&mut records, &inner, Change::Restore { id }).is_err());
        inner.verified_admin = true;
        apply(&mut records, &inner, Change::DeleteSpace { id: space }).unwrap();
        apply(&mut records, &inner, Change::Restore { id }).unwrap();
        assert_eq!(records.entries[0].space, Uuid::nil());
        assert!(records.trash.is_empty());
    }
}
