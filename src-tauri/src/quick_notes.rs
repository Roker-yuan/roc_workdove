use crate::{from, vault, Desktop};
use serde::{Deserialize, Serialize};
use tauri::{State, WebviewWindow};
use uuid::Uuid;
use vault::Result;

#[derive(Clone, Deserialize, Serialize)]
pub struct QuickNote {
    id: Uuid,
    title: String,
    body: String,
    sensitive: bool,
    updated: u64,
}

#[derive(Serialize)]
pub struct NotePreview<'a> {
    id: Uuid,
    title: &'a str,
    body: Option<&'a str>,
    sensitive: bool,
    updated: u64,
}

impl QuickNote {
    fn preview(&self) -> NotePreview<'_> {
        NotePreview {
            id: self.id,
            title: &self.title,
            body: (!self.sensitive).then_some(self.body.as_str()),
            sensitive: self.sensitive,
            updated: self.updated,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Change {
    Save {
        id: Option<Uuid>,
        title: String,
        body: String,
        sensitive: bool,
    },
    Restore {
        id: Uuid,
    },
    Purge {
        id: Uuid,
    },
    Delete {
        id: Uuid,
    },
}

const LOCKED: &str = "请先解锁保险库。";
const MISSING: &str = "这条随手记已删除。";

// Stage every edit in memory. The debounce only delays the encrypted disk write.
#[tauri::command]
pub fn stage_quick_note(
    window: WebviewWindow,
    desktop: State<Desktop>,
    note: QuickNote,
) -> Result<()> {
    from(&window, "main")?;
    let mut inner = desktop.state.lock().unwrap();
    let existing = inner
        .session
        .as_ref()
        .ok_or(LOCKED)?
        .records
        .quick_notes
        .iter()
        .find(|item| item.id == note.id)
        .ok_or(MISSING)?;
    if note.title.chars().count() > 120 || note.body.chars().count() > 50_000 {
        return Err("随手记超过长度限制。".into());
    }
    let dirty = existing.title != note.title
        || existing.body != note.body
        || existing.sensitive != note.sensitive;
    inner.pending_note = dirty.then_some(note);
    inner.touch();
    Ok(())
}

pub(crate) fn flush(file: &std::path::Path, inner: &mut crate::Inner) -> Result<()> {
    let Some(mut note) = inner.pending_note.clone() else {
        return Ok(());
    };
    let session = inner.session.as_mut().ok_or(LOCKED)?;
    note.updated = vault::now();
    let mut proposed = session.records.clone();
    let id = note.id;
    *proposed
        .quick_notes
        .iter_mut()
        .find(|n| n.id == id)
        .ok_or(MISSING)? = note;
    vault::save(file, session, &proposed, false)
        .map_err(|_| "随手记写入失败，请检查存储空间并重试。".to_string())?;
    session.records = proposed;
    inner.pending_note = None;
    Ok(())
}

#[tauri::command]
pub fn list_quick_notes(
    titles_only: Option<bool>,
    search: Option<String>,
    window: WebviewWindow,
    desktop: State<Desktop>,
) -> Result<serde_json::Value> {
    if window.label() != "launcher" || (titles_only != Some(true) && search.is_none()) {
        from(&window, "main")?;
    }
    let inner = desktop.state.lock().unwrap();
    let records = &inner.session.as_ref().ok_or(LOCKED)?.records;
    if let Some(search) = search {
        let q = search.trim().to_lowercase();
        let values = records
            .quick_notes
            .iter()
            .filter_map(|note| {
                let n = inner
                    .pending_note
                    .as_ref()
                    .filter(|d| d.id == note.id)
                    .unwrap_or(note);
                if n.sensitive || note.sensitive || q.is_empty() {
                    return None;
                }
                let body = n.body.to_lowercase();
                let pos = body.find(&q)?;
                let start = body[..pos].chars().count().saturating_sub(15);
                let excerpt: String = n.body.chars().skip(start).take(80).collect();
                Some(serde_json::json!({"id":n.id,"title":n.title,"excerpt":excerpt}))
            })
            .take(50)
            .collect();
        return Ok(serde_json::Value::Array(values));
    }
    if titles_only == Some(true) {
        return Ok(serde_json::Value::Array(records.quick_notes.iter()
            .filter(|n| !n.sensitive && !inner.pending_note.as_ref().is_some_and(|d| d.id==n.id && d.sensitive))
            .map(|n|serde_json::json!({"id":n.id,"title":n.title,"updated":n.updated,"sensitive":false})).collect()));
    }
    let previews: Vec<_> = records.quick_notes.iter().map(QuickNote::preview).collect();
    serde_json::to_value(previews).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn note_trash(window: WebviewWindow, desktop: State<Desktop>) -> Result<serde_json::Value> {
    from(&window, "main")?;
    let inner = desktop.state.lock().unwrap();
    Ok(serde_json::Value::Array(
        inner
            .session
            .as_ref()
            .ok_or(LOCKED)?
            .records
            .deleted_notes
            .iter()
            .rev()
            .filter(|(time, _)| vault::now().saturating_sub(*time) < vault::TRASH_SECONDS)
            .map(|(time, n)| serde_json::json!({"id":n.id,"title":n.title,"deleted":time}))
            .collect(),
    ))
}
#[tauri::command]
pub async fn export_markdown(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    id: Uuid,
) -> Result<bool> {
    from(&window, "main")?;
    use tauri_plugin_dialog::DialogExt;
    let path = window
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("Markdown", &["md"])
        .set_file_name("Note.md")
        .blocking_save_file();
    let Some(file) = path else { return Ok(false) };
    let file = file.into_path().map_err(|_| "无效保存路径。")?;
    if file.extension().and_then(|v| v.to_str()) != Some("md") {
        return Err("请选择 .md 文件。".into());
    }
    let inner = desktop.state.lock().unwrap();
    let n = inner
        .session
        .as_ref()
        .ok_or(LOCKED)?
        .records
        .quick_notes
        .iter()
        .find(|n| n.id == id)
        .ok_or(MISSING)?;
    let md = if n.title.is_empty() {
        n.body.clone()
    } else {
        format!("# {}\n\n{}", n.title, n.body)
    };
    vault::write_atomic(&file, md.as_bytes(), false)
        .map_err(|_| "导出失败，请检查目标文件夹。".to_string())?;
    Ok(true)
}
#[tauri::command]
pub fn reveal_quick_note(
    window: WebviewWindow,
    desktop: State<Desktop>,
    id: Uuid,
) -> Result<QuickNote> {
    from(&window, "main")?;
    let mut inner = desktop.state.lock().unwrap();
    let note = inner
        .session
        .as_ref()
        .ok_or(LOCKED)?
        .records
        .quick_notes
        .iter()
        .find(|note| note.id == id)
        .ok_or(MISSING)?
        .clone();
    inner.touch();
    Ok(note)
}

#[tauri::command]
pub fn change_quick_note(
    window: WebviewWindow,
    desktop: State<Desktop>,
    change: Change,
) -> Result<Option<QuickNote>> {
    from(&window, "main")?;
    let mut inner = desktop.state.lock().unwrap();
    let session = inner.session.as_mut().ok_or(LOCKED)?;
    let mut proposed = session.records.clone();
    let notes = &mut proposed.quick_notes;
    let result = match change {
        Change::Save {
            id,
            title,
            body,
            sensitive,
        } => {
            if title.chars().count() > 120 || body.chars().count() > 50_000 {
                return Err("标题最多 120 个字符，正文最多 50,000 个字符。".into());
            }
            let note = QuickNote {
                id: id.unwrap_or_else(Uuid::new_v4),
                title,
                body,
                sensitive,
                updated: vault::now(),
            };
            if let Some(id) = id {
                *notes.iter_mut().find(|item| item.id == id).ok_or(MISSING)? = note.clone();
            } else {
                notes.push(note.clone());
            }
            Some(note)
        }
        Change::Delete { id } => {
            let index = notes.iter().position(|note| note.id == id).ok_or(MISSING)?;
            let note = notes.remove(index);
            proposed.deleted_notes.push((vault::now(), note));
            None
        }
        Change::Restore { id } => {
            let index = proposed
                .deleted_notes
                .iter()
                .position(|(time, n)| {
                    n.id == id && vault::now().saturating_sub(*time) < vault::TRASH_SECONDS
                })
                .ok_or(MISSING)?;
            notes.push(proposed.deleted_notes.remove(index).1);
            None
        }
        Change::Purge { id } => {
            proposed.deleted_notes.retain(|(_, n)| n.id != id);
            None
        }
    };
    proposed
        .deleted_notes
        .retain(|(time, _)| vault::now().saturating_sub(*time) < vault::TRASH_SECONDS);
    vault::save(&desktop.file(), session, &proposed, false)?;
    session.records = proposed;
    if let Some(pending) = &inner.pending_note {
        if result.as_ref().is_some_and(|n| {
            n.id == pending.id
                && n.title == pending.title
                && n.body == pending.body
                && n.sensitive == pending.sensitive
        }) {
            inner.pending_note = None;
        }
    }
    inner.touch();
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_reopen_from_the_encrypted_vault_with_sensitive_body_hidden_in_previews() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("vault.json");
        let password = "quick note test password";
        let mut session = vault::open(&file, password, true).unwrap();
        let mut legacy = serde_json::to_value(&session.records).unwrap();
        legacy.as_object_mut().unwrap().remove("quick_notes");
        legacy.as_object_mut().unwrap().remove("deleted_notes");
        let old: vault::Records = serde_json::from_value(legacy).unwrap();
        assert!(old.quick_notes.is_empty());
        assert!(old.deleted_notes.is_empty());

        let note = QuickNote {
            id: Uuid::new_v4(),
            title: "Private note title".into(),
            body: "Private note body".into(),
            sensitive: true,
            updated: 1,
        };
        session.records.deleted_notes.push((
            vault::now(),
            QuickNote {
                id: Uuid::new_v4(),
                ..note.clone()
            },
        ));
        session.records.deleted_notes.push((
            1,
            QuickNote {
                id: Uuid::new_v4(),
                ..note.clone()
            },
        ));
        session.records.quick_notes.push(note.clone());
        let mut inner = crate::Inner {
            session: Some(session),
            pending_note: Some(QuickNote {
                body: "Last edit".into(),
                ..note.clone()
            }),
            ..Default::default()
        };
        assert!(flush(directory.path(), &mut inner).is_err());
        assert!(inner.pending_note.is_some());
        flush(&file, &mut inner).unwrap();
        assert!(inner.pending_note.is_none());
        inner.lock();
        let disk = std::fs::read_to_string(&file).unwrap();
        assert!(!disk.contains(&note.body));
        assert!(!disk.contains(&note.title));

        let reopened = vault::open(&file, password, false).unwrap();
        assert_eq!(reopened.records.deleted_notes.len(), 1);
        let restored = &reopened.records.quick_notes[0];
        assert_eq!(restored.id, note.id);
        assert_eq!(restored.body, "Last edit");
        assert!(restored.preview().body.is_none());
        assert_eq!(restored.preview().title, note.title);
    }
}
