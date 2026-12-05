use crate::{from, vault, vault_management, Desktop, Inner};
use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, fs::File, io::Read, path::Path};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;
use vault::{Draft, Entry, PasswordChange, Records, Result};
use zeroize::{Zeroize, Zeroizing};

const FORMAT: &str = "workdove-records";
const VERSION: u32 = 1;
const AAD: &[u8] = b"WorkDove records transfer v1";
const MAX_BYTES: usize = 16 * 1024 * 1024;
const INVALID_FILE: &str = "无法读取记录。请选择有效的 WorkDove 记录导出文件。";
const INVALID_KEY: &str = "加密密钥有误，或导出文件已损坏。";

#[derive(Deserialize, Serialize)]
struct PortableRecord {
    title: String,
    url: String,
    username: String,
    password: String,
    notes: String,
    created: u64,
    updated: u64,
    history: Vec<PortablePassword>,
}

#[derive(Deserialize, Serialize)]
struct PortablePassword {
    password: String,
    changed: u64,
}

impl Drop for PortableRecord {
    fn drop(&mut self) {
        self.password.zeroize();
        self.notes.zeroize();
    }
}

impl Drop for PortablePassword {
    fn drop(&mut self) {
        self.password.zeroize();
    }
}

impl From<&Entry> for PortableRecord {
    fn from(entry: &Entry) -> Self {
        Self {
            title: entry.title.clone(),
            url: entry.url().into(),
            username: entry.username.clone(),
            password: entry.password.clone(),
            notes: entry.notes.clone(),
            created: entry.created,
            updated: entry.updated,
            history: entry
                .history
                .iter()
                .map(|change| PortablePassword {
                    password: change.password.clone(),
                    changed: change.changed,
                })
                .collect(),
        }
    }
}

impl PortableRecord {
    fn to_entry(&self, space: Uuid, timestamp: u64) -> Result<Entry> {
        if self.history.len() > 10
            || self
                .history
                .iter()
                .any(|change| change.password.is_empty() || change.password.chars().count() > 4096)
        {
            return Err("记录含有无效的历史密码。".into());
        }
        let mut entry = vault::entry(
            Draft {
                id: None,
                space,
                title: self.title.clone(),
                url: self.url.clone(),
                username: self.username.clone(),
                password: self.password.clone(),
                notes: self.notes.clone(),
            },
            None,
        )?;
        entry.updated = self.updated.min(timestamp);
        entry.created = self.created.min(entry.updated);
        entry.history = self
            .history
            .iter()
            .map(|change| PasswordChange {
                id: Uuid::new_v4(),
                password: change.password.clone(),
                changed: change.changed.min(timestamp),
            })
            .collect();
        Ok(entry)
    }
}

#[derive(Deserialize, Serialize)]
struct Document {
    format: String,
    version: u32,
    contents: Contents,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
enum Contents {
    Plain { records: Vec<PortableRecord> },
    Encrypted { nonce: [u8; 12], data: String },
}

impl Document {
    fn read(path: &Path) -> Result<Self> {
        let file = File::open(path).map_err(|_| INVALID_FILE)?;
        let mut bytes = Zeroizing::new(Vec::new());
        file.take(MAX_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| INVALID_FILE)?;
        if bytes.len() > MAX_BYTES {
            return Err("导入文件超过 16 MB。".into());
        }
        let document: Self = serde_json::from_slice(&bytes).map_err(|_| INVALID_FILE)?;
        if document.format != FORMAT || document.version != VERSION {
            return Err(INVALID_FILE.into());
        }
        Ok(document)
    }

    fn to_entries(&self, key: &str, space: Uuid) -> Result<Vec<Entry>> {
        let decrypted;
        let records = match &self.contents {
            Contents::Plain { records } => records,
            Contents::Encrypted { nonce, data } => {
                let mut decoded_key = Zeroizing::new([0; 32]);
                hex::decode_to_slice(key.trim(), &mut *decoded_key).map_err(|_| INVALID_KEY)?;
                let cipher = Aes256Gcm::new_from_slice(&*decoded_key).map_err(|_| INVALID_KEY)?;
                let ciphertext = STANDARD.decode(data).map_err(|_| INVALID_FILE)?;
                let bytes = Zeroizing::new(
                    cipher
                        .decrypt(
                            Nonce::from_slice(nonce),
                            Payload {
                                msg: &ciphertext,
                                aad: AAD,
                            },
                        )
                        .map_err(|_| INVALID_KEY)?,
                );
                decrypted = serde_json::from_slice(&bytes).map_err(|_| INVALID_FILE)?;
                &decrypted
            }
        };
        if records.is_empty() {
            return Err("文件中没有可导入的记录。".into());
        }
        let timestamp = vault::now();
        records
            .iter()
            .enumerate()
            .map(|(index, record)| {
                record
                    .to_entry(space, timestamp)
                    .map_err(|error| format!("第 {} 条记录无法导入。{error}", index + 1))
            })
            .collect()
    }
}

fn write_document(
    path: &Path,
    records: Vec<PortableRecord>,
    encrypted: bool,
) -> Result<Option<String>> {
    let (contents, key) = if encrypted {
        let key = Zeroizing::new(vault::random::<32>());
        let nonce = vault::random::<12>();
        let cipher = Aes256Gcm::new_from_slice(&*key).map_err(|_| "无法加密记录。")?;
        let bytes = Zeroizing::new(serde_json::to_vec(&records).map_err(|_| "无法编码记录。")?);
        let data = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: &bytes,
                    aad: AAD,
                },
            )
            .map_err(|_| "无法加密记录。")?;
        (
            Contents::Encrypted {
                nonce,
                data: STANDARD.encode(data),
            },
            Some(Zeroizing::new(hex::encode(&*key))),
        )
    } else {
        (Contents::Plain { records }, None)
    };
    let document = Document {
        format: FORMAT.into(),
        version: VERSION,
        contents,
    };
    let bytes = Zeroizing::new(serde_json::to_vec(&document).map_err(|_| "无法编码导出文件。")?);
    if bytes.len() > MAX_BYTES {
        return Err("导出文件超过 16 MB，请减少所选记录。".into());
    }
    if path.exists() {
        return Err("文件名已存在，请使用一个新名称。".into());
    }
    vault::write_atomic(path, &bytes, true)?;
    Ok(key.map(|key| key.to_string()))
}

pub struct PendingImport {
    id: Uuid,
    document: Document,
}

#[tauri::command]
pub async fn vault_pick_import(window: WebviewWindow, app: AppHandle) -> Result<Option<Value>> {
    from(&window, "main")?;
    let desktop = app.state::<Desktop>();
    let generation = {
        let mut inner = desktop.state.lock().unwrap();
        inner.session.as_ref().ok_or("请先解锁保险库。")?;
        inner.touch();
        inner.generation
    };
    let selected = app
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("选择 WorkDove 记录导出文件")
        .add_filter("WorkDove 记录", &["json"])
        .blocking_pick_file();
    let Some(selected) = selected else {
        return Ok(None);
    };
    let path = selected.into_path().map_err(|_| INVALID_FILE)?;
    let document = Document::read(&path)?;
    let id = Uuid::new_v4();
    let encrypted = matches!(document.contents, Contents::Encrypted { .. });
    let mut inner = desktop.state.lock().unwrap();
    if generation != inner.generation {
        return Err("保险库已锁定，请重新选择文件。".into());
    }
    inner.pending_import = Some(PendingImport { id, document });
    inner.touch();
    Ok(Some(json!({
        "id": id,
        "name": path.file_name().unwrap_or_default().to_string_lossy(),
        "encrypted": encrypted
    })))
}

#[tauri::command]
pub fn vault_cancel_import(window: WebviewWindow, desktop: State<Desktop>, id: Uuid) -> Result<()> {
    from(&window, "main")?;
    let mut inner = desktop.state.lock().unwrap();
    if inner
        .pending_import
        .as_ref()
        .is_some_and(|pending| pending.id == id)
    {
        inner.pending_import = None;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ImportTarget {
    Existing { id: Uuid },
    New { name: String, protected: bool },
}

fn prepare_import(
    inner: &Inner,
    document: &Document,
    target: ImportTarget,
    key: &str,
) -> Result<(Records, Uuid, usize, bool)> {
    let mut proposed = inner
        .session
        .as_ref()
        .ok_or("请先解锁保险库。")?
        .records
        .clone();
    let (space, verify_new) = match target {
        ImportTarget::Existing { id } => {
            if !proposed.accessible(id, &inner.verified_spaces) {
                return Err("请先解锁目标空间。".into());
            }
            (id, false)
        }
        ImportTarget::New { name, protected } => {
            let id = vault_management::apply(
                &mut proposed,
                inner,
                vault_management::Change::SaveSpace {
                    id: None,
                    name,
                    protected,
                },
            )?
            .ok_or("无法创建空间。")?;
            (id, protected)
        }
    };
    let entries = document.to_entries(key, space)?;
    let count = entries.len();
    proposed.entries.extend(entries);
    Ok((proposed, space, count, verify_new))
}

#[tauri::command]
pub async fn vault_import(
    window: WebviewWindow,
    app: AppHandle,
    id: Uuid,
    key: String,
    target: ImportTarget,
) -> Result<Value> {
    from(&window, "main")?;
    tauri::async_runtime::spawn_blocking(move || {
        let key = Zeroizing::new(key);
        let desktop = app.state::<Desktop>();
        let mut inner = desktop.state.lock().unwrap();
        let document = &inner
            .pending_import
            .as_ref()
            .filter(|pending| pending.id == id)
            .ok_or("请重新选择要导入的文件。")?
            .document;
        let (proposed, space, count, verify_new) = prepare_import(&inner, document, target, &key)?;
        let session = inner.session.as_mut().ok_or("请先解锁保险库。")?;
        vault::save(&desktop.file(), session, &proposed, false)?;
        session.records = proposed;
        inner.pending_import = None;
        if verify_new {
            inner.verified_spaces.insert(space);
        }
        inner.touch();
        Ok(json!({"status": desktop.view(&inner), "space": space, "count": count}))
    })
    .await
    .map_err(|error| error.to_string())?
}

fn selected_records(inner: &Inner, ids: &[Uuid]) -> Result<Vec<PortableRecord>> {
    let records = &inner.session.as_ref().ok_or("请先解锁保险库。")?.records;
    if !inner.verified_admin {
        return Err("请先验证主密码。".into());
    }
    let ids: HashSet<_> = ids.iter().copied().collect();
    if ids.is_empty() {
        return Err("请至少选择一条记录。".into());
    }
    let selected: Vec<_> = records
        .entries
        .iter()
        .filter(|entry| {
            ids.contains(&entry.id) && records.accessible(entry.space, &inner.verified_spaces)
        })
        .collect();
    if selected.len() != ids.len() {
        return Err("所选记录已移除，或其空间已锁定。".into());
    }
    Ok(selected.into_iter().map(PortableRecord::from).collect())
}

#[tauri::command]
pub fn vault_copy_export_key(
    window: WebviewWindow,
    app: AppHandle,
    desktop: State<Desktop>,
    key: String,
) -> Result<()> {
    from(&window, "main")?;
    if key.len() != 64 || !key.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("无效的加密密钥。".into());
    }
    let seconds = {
        let mut inner = desktop.state.lock().unwrap();
        inner.session.as_ref().ok_or("请先解锁保险库。")?;
        if !inner.verified_admin {
            return Err("请先验证主密码。".into());
        }
        inner.touch();
        inner.settings.clipboard_seconds
    };
    vault_management::copy_private(app, key, seconds)
}

#[tauri::command]
pub async fn vault_export(
    window: WebviewWindow,
    app: AppHandle,
    ids: Vec<Uuid>,
    encrypted: bool,
) -> Result<Option<Value>> {
    from(&window, "main")?;
    let desktop = app.state::<Desktop>();
    let generation = {
        let mut inner = desktop.state.lock().unwrap();
        inner.session.as_ref().ok_or("请先解锁保险库。")?;
        if !inner.verified_admin {
            return Err("请先验证主密码。".into());
        }
        inner.touch();
        inner.generation
    };
    let selected = app
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("保存 WorkDove 记录导出文件")
        .set_file_name(format!("WorkDove-records-{}.json", vault::now()))
        .add_filter("WorkDove 记录", &["json"])
        .blocking_save_file();
    let Some(selected) = selected else {
        return Ok(None);
    };
    let path = selected.into_path().map_err(|_| "无效的保存路径。")?;
    tauri::async_runtime::spawn_blocking(move || {
        let desktop = app.state::<Desktop>();
        let mut inner = desktop.state.lock().unwrap();
        if generation != inner.generation {
            return Err("保险库已锁定，请解锁后重试。".into());
        }
        let records = selected_records(&inner, &ids)?;
        let count = records.len();
        let key = write_document(&path, records, encrypted)?;
        inner.touch();
        Ok(Some(json!({"name": path.file_name().unwrap_or_default().to_string_lossy(), "count": count, "key": key})))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(title: &str, password: &str, space: Uuid) -> Entry {
        vault::entry(
            Draft {
                id: None,
                title: title.into(),
                url: "https://example.test/log-in?source=app".into(),
                username: "example-user".into(),
                password: password.into(),
                space,
                notes: "示例备注".into(),
            },
            None,
        )
        .unwrap()
    }

    #[test]
    fn exports_only_selected_accessible_records_and_authenticates_encrypted_files() {
        let root = tempfile::tempdir().unwrap();
        let mut session =
            vault::open(&root.path().join("vault.json"), "master-password", true).unwrap();
        let mut chosen = record("所选记录", "test-selected-password", Uuid::nil());
        chosen.history.push(PasswordChange {
            id: Uuid::new_v4(),
            password: "test-previous-password".into(),
            changed: chosen.created,
        });
        let hidden_space = Uuid::new_v4();
        session.records.spaces.push(vault::Space {
            id: hidden_space,
            name: "受保护".into(),
            protected: true,
        });
        let hidden = record("不可见", "test-hidden-password", hidden_space);
        let other = record("未选中", "test-unselected-password", Uuid::nil());
        session.records.entries = vec![chosen.clone(), other, hidden.clone()];
        let mut inner = Inner {
            session: Some(session),
            ..Inner::default()
        };
        assert!(selected_records(&inner, &[chosen.id]).is_err());
        inner.verified_admin = true;
        assert!(selected_records(&inner, &[hidden.id]).is_err());
        let records = selected_records(&inner, &[chosen.id, chosen.id]).unwrap();
        assert_eq!(records.len(), 1);
        let path = root.path().join("export.json");
        let key = write_document(&path, records, true).unwrap().unwrap();
        assert_eq!(key.len(), 64);
        let bytes = std::fs::read_to_string(&path).unwrap();
        assert!(!bytes.contains(&key));
        assert!(!bytes.contains(&chosen.password));
        assert!(write_document(&path, vec![PortableRecord::from(&chosen)], false).is_err());
        let mut doc = Document::read(&path).unwrap();
        assert!(doc.to_entries("", Uuid::nil()).is_err());
        assert!(doc.to_entries(&"0".repeat(64), Uuid::nil()).is_err());
        let results = doc.to_entries(&key, Uuid::nil()).unwrap();
        assert_eq!(results.len(), 1);
        assert_ne!(results[0].id, chosen.id);
        assert_eq!(results[0].password, chosen.password);
        assert_eq!(results[0].url, chosen.url);
        assert_eq!(results[0].history[0].password, chosen.history[0].password);
        let Contents::Encrypted { nonce, .. } = &mut doc.contents else {
            panic!("expected encrypted file")
        };
        nonce[0] ^= 1;
        assert!(doc.to_entries(&key, Uuid::nil()).is_err());
    }

    #[test]
    fn plaintext_import_appends_or_creates_space_without_partial_changes() {
        let root = tempfile::tempdir().unwrap();
        let filename = root.path().join("plain.json");
        let imported = record("导入记录", "import-password", Uuid::nil());
        let exported =
            write_document(&filename, vec![PortableRecord::from(&imported)], false).unwrap();
        assert!(exported.is_none());
        assert!(std::fs::read_to_string(&filename)
            .unwrap()
            .contains(&imported.password));
        let doc = Document::read(&filename).unwrap();
        let mut session =
            vault::open(&root.path().join("vault.json"), "master-password", true).unwrap();
        session
            .records
            .entries
            .push(record("现有记录", "old-password", Uuid::nil()));
        let inner = Inner {
            session: Some(session),
            ..Inner::default()
        };

        let (proposed, space, count, _) =
            prepare_import(&inner, &doc, ImportTarget::Existing { id: Uuid::nil() }, "").unwrap();
        assert!(space.is_nil());
        assert_eq!(count, 1);
        assert_eq!(proposed.entries.len(), 2);
        assert_eq!(proposed.entries[0].title, "现有记录");

        let (proposed, space, count, verified) = prepare_import(
            &inner,
            &doc,
            ImportTarget::New {
                name: "工作".into(),
                protected: true,
            },
            "",
        )
        .unwrap();
        assert!(verified);
        assert_eq!(count, 1);
        assert_eq!(proposed.entries.last().unwrap().space, space);
        assert!(proposed.spaces.last().unwrap().protected);
        assert!(prepare_import(
            &inner,
            &doc,
            ImportTarget::New {
                name: "公共".into(),
                protected: false
            },
            ""
        )
        .is_err());

        let mut invalid = PortableRecord::from(&imported);
        invalid.url = "file:///invalid".into();
        let doc = Document {
            contents: Contents::Plain {
                records: vec![PortableRecord::from(&imported), invalid],
            },
            ..doc
        };
        assert!(prepare_import(
            &inner,
            &doc,
            ImportTarget::New {
                name: "未保存".into(),
                protected: false
            },
            ""
        )
        .is_err());
        let original = &inner.session.as_ref().unwrap().records;
        assert_eq!(original.entries.len(), 1);
        assert_eq!(original.spaces.len(), 1);
    }
}
