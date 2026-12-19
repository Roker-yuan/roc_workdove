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
    window: WebviewWindow,
    desktop: State<Desktop>,
) -> Result<serde_json::Value> {
    from(&window, "main")?;
    let inner = desktop.state.lock().unwrap();
    let records = &inner.session.as_ref().ok_or(LOCKED)?.records;
    if titles_only == Some(true) {
        return Ok(serde_json::Value::Array(records.quick_notes.iter()
            .filter(|n| !n.sensitive && !inner.pending_note.as_ref().is_some_and(|d| d.id==n.id && d.sensitive))
            .map(|n|serde_json::json!({"id":n.id,"title":n.title,"updated":n.updated,"sensitive":false})).collect()));
    }
    let previews: Vec<_> = records.quick_notes.iter().map(QuickNote::preview).collect();
    serde_json::to_value(previews).map_err(|error| error.to_string())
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
            notes.remove(index);
            None
        }
    };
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
        let old: vault::Records = serde_json::from_value(legacy).unwrap();
        assert!(old.quick_notes.is_empty());

        let note = QuickNote {
            id: Uuid::new_v4(),
            title: "Private note title".into(),
            body: "Private note body".into(),
            sensitive: true,
            updated: 1,
        };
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
        let restored = &reopened.records.quick_notes[0];
        assert_eq!(restored.id, note.id);
        assert_eq!(restored.body, "Last edit");
        assert!(restored.preview().body.is_none());
        assert_eq!(restored.preview().title, note.title);
    }
}
