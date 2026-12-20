use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::Path};
use url::Url;
use uuid::Uuid;
use zeroize::Zeroizing;

const AAD: &[u8] = b"WorkDove vault v1";
const READ_ERROR: &str = "无法读取保险库文件。请保留现有文件。";

pub type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Serialize, Deserialize)]
pub struct Entry {
    pub id: Uuid,
    pub title: String,
    pub origin: String,
    pub username: String,
    pub password: String,
    #[serde(default)]
    pub space: Uuid,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub created: u64,
    #[serde(default)]
    pub updated: u64,
    #[serde(default)]
    pub history: Vec<PasswordChange>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct PasswordChange {
    pub id: Uuid,
    pub password: String,
    pub changed: u64,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Space {
    pub id: Uuid,
    pub name: String,
    pub protected: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Trashed {
    pub entry: Entry,
    pub deleted: u64,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct PinFavorite {
    pub id: Uuid,
    pub title: String,
    pub text: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Records {
    pub entries: Vec<Entry>,
    pub spaces: Vec<Space>,
    pub trash: Vec<Trashed>,
    #[serde(default)]
    pub pin_favorites: Vec<PinFavorite>,
    #[serde(default)]
    pub deleted_notes: Vec<(u64, crate::quick_notes::QuickNote)>,
    #[serde(default)]
    pub quick_notes: Vec<crate::quick_notes::QuickNote>,
}

impl Default for Records {
    fn default() -> Self {
        Self {
            entries: Vec::new(),
            spaces: vec![Space {
                id: Uuid::nil(),
                name: "公共".into(),
                protected: false,
            }],
            trash: Vec::new(),
            pin_favorites: Vec::new(),
            quick_notes: Vec::new(),
            deleted_notes: Vec::new(),
        }
    }
}

pub const TRASH_SECONDS: u64 = 30 * 24 * 60 * 60;

pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

impl Records {
    pub fn accessible(&self, id: Uuid, verified: &std::collections::HashSet<Uuid>) -> bool {
        self.spaces
            .iter()
            .any(|space| space.id == id && (!space.protected || verified.contains(&id)))
    }

    pub fn add_trash(&mut self, entry: Entry) {
        self.trash.push(Trashed {
            entry,
            deleted: now(),
        });
    }
}

#[derive(Deserialize)]
pub struct Draft {
    pub id: Option<Uuid>,
    pub title: String,
    pub url: String,
    pub username: String,
    pub password: String,
    pub space: Uuid,
    pub notes: String,
}

impl Entry {
    pub fn url(&self) -> &str {
        if self.url.is_empty() {
            &self.origin
        } else {
            &self.url
        }
    }

    pub fn strength(&self) -> u8 {
        strength(&self.password)
    }

    pub fn password_changed_at(&self) -> u64 {
        self.history
            .iter()
            .map(|change| change.changed)
            .filter(|&changed| changed > 0)
            .max()
            .unwrap_or(self.created)
    }
}

pub fn strength(password: &str) -> u8 {
    let length = password.chars().count();
    let score = u8::from(length >= 12)
        + u8::from(length >= 16)
        + u8::from(
            password.bytes().any(|byte| byte.is_ascii_lowercase())
                && password.bytes().any(|byte| byte.is_ascii_uppercase()),
        )
        + u8::from(password.bytes().any(|byte| byte.is_ascii_digit()))
        + u8::from(
            password
                .chars()
                .any(|character| !character.is_ascii_alphanumeric()),
        );
    score.saturating_sub(1).max(1)
}

pub struct Session {
    key: Zeroizing<[u8; 32]>,
    salt: [u8; 32],
    pub records: Records,
}

#[derive(Serialize, Deserialize)]
struct Envelope {
    version: u8,
    salt: String,
    nonce: String,
    tag: String,
    data: String,
}

pub fn origin(input: &str, bare: bool) -> Result<String> {
    let input = input.trim();
    let new_url;
    let value = if bare && !input.contains("://") {
        new_url = format!("https://{input}");
        &new_url
    } else {
        input
    };
    let error = || "请输入有效的 HTTPS 登录网址。".to_owned();
    if !value
        .get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("https://"))
        || value.as_bytes().get(8) == Some(&b'/')
        || value
            .chars()
            .any(|character| character.is_ascii_control() || character == ' ' || character == '\\')
    {
        return Err(error());
    }
    let url = Url::parse(value).map_err(|_| error())?;
    if url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port() == Some(0)
    {
        return Err(error());
    }
    Ok(url.origin().ascii_serialization())
}

pub fn login_url(input: &str) -> Result<Option<Url>> {
    let input = input.trim();
    if input.is_empty() {
        return Ok(None);
    }
    let supplied = if input.contains("://") {
        input.to_owned()
    } else {
        format!("https://{input}")
    };
    let error = || "请输入有效的 HTTP 或 HTTPS 登录网址。".to_owned();
    let (scheme, address) = supplied.split_once("://").ok_or_else(error)?;
    if !matches!(scheme.to_ascii_lowercase().as_str(), "http" | "https")
        || address.is_empty()
        || address.starts_with('/')
        || supplied
            .chars()
            .any(|c| c.is_ascii_control() || c == ' ' || c == '\\')
    {
        return Err(error());
    }
    let parsed = Url::parse(&supplied).map_err(|_| error())?;
    if parsed.host().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port() == Some(0)
    {
        return Err(error());
    }
    Ok(Some(parsed))
}

pub fn entry(draft: Draft, existing: Option<&Entry>) -> Result<Entry> {
    let parsed = login_url(&draft.url)?;
    let url = parsed.as_ref().map(ToString::to_string).unwrap_or_default();
    let origin = parsed
        .as_ref()
        .filter(|url| url.scheme() == "https")
        .map(|url| url.origin().ascii_serialization())
        .unwrap_or_default();
    let title = draft.title.trim().to_owned();
    let password = if draft.password.is_empty() {
        existing
            .map(|entry| entry.password.clone())
            .unwrap_or_default()
    } else {
        draft.password
    };
    if title.is_empty() || draft.username.trim().is_empty() || password.is_empty() {
        return Err("请输入名称、用户名和密码。".into());
    }
    if title.chars().count() > 100
        || draft.username.chars().count() > 320
        || password.chars().count() > 4096
        || url.len() > 8192
        || draft.notes.chars().count() > 10_000
    {
        return Err("有字段超出可保存的长度。".into());
    }
    let updated = now();
    let mut history = existing
        .map(|entry| entry.history.clone())
        .unwrap_or_default();
    if let Some(previous) = existing.filter(|entry| entry.password != password) {
        history.insert(
            0,
            PasswordChange {
                id: Uuid::new_v4(),
                password: previous.password.clone(),
                changed: updated,
            },
        );
        history.truncate(10);
    }
    Ok(Entry {
        id: existing.map_or_else(Uuid::new_v4, |entry| entry.id),
        title,
        origin,
        url,
        username: draft.username,
        password,
        space: draft.space,
        notes: draft.notes,
        created: existing.map_or(updated, |previous| previous.created),
        updated,
        history,
    })
}

pub fn write_atomic(file: &Path, bytes: &[u8], create: bool) -> Result<()> {
    let directory = file.parent().ok_or("无效的存储路径。")?;
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let mut staging =
        tempfile::NamedTempFile::new_in(directory).map_err(|error| error.to_string())?;
    staging
        .write_all(bytes)
        .and_then(|_| staging.as_file().sync_all())
        .map_err(|error| error.to_string())?;
    if create {
        staging.persist_noclobber(file)
    } else {
        staging.persist(file)
    }
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn random<const N: usize>() -> [u8; N] {
    let mut value = [0; N];
    OsRng.fill_bytes(&mut value);
    value
}

pub mod quick_unlock;

pub fn open(file: &Path, password: &str, create: bool) -> Result<Session> {
    let password_length = password.chars().count();
    if password_length > 1024 || (create && password_length < 6) {
        return Err("主密码长度应为 6 至 1024 个字符。".into());
    }
    let envelope: Option<Envelope> = if create {
        None
    } else {
        let value: Envelope = serde_json::from_slice(&fs::read(file).map_err(|_| READ_ERROR)?)
            .map_err(|_| READ_ERROR)?;
        if !matches!(value.version, 1 | 2) {
            return Err(READ_ERROR.into());
        }
        Some(value)
    };
    let salt: [u8; 32] = match &envelope {
        Some(value) => hex::decode(&value.salt)
            .ok()
            .and_then(|bytes| bytes.try_into().ok())
            .ok_or(READ_ERROR)?,
        None => random(),
    };
    let key = derive(password, &salt)?;
    open_with_key(file, envelope, salt, key)
}

fn derive(password: &str, salt: &[u8; 32]) -> Result<Zeroizing<[u8; 32]>> {
    let mut key = Zeroizing::new([0; 32]);
    let parameters = scrypt::Params::new(17, 8, 1, 32).map_err(|_| READ_ERROR)?;
    scrypt::scrypt(password.as_bytes(), salt, &parameters, key.as_mut()).map_err(|_| READ_ERROR)?;
    Ok(key)
}

fn open_with_key(
    file: &Path,
    envelope: Option<Envelope>,
    salt: [u8; 32],
    key: Zeroizing<[u8; 32]>,
) -> Result<Session> {
    let create = envelope.is_none();
    let mut records = if let Some(value) = envelope {
        let nonce: [u8; 12] = hex::decode(value.nonce)
            .ok()
            .and_then(|bytes| bytes.try_into().ok())
            .ok_or(READ_ERROR)?;
        let tag = hex::decode(value.tag).map_err(|_| READ_ERROR)?;
        if tag.len() != 16 {
            return Err(READ_ERROR.into());
        }
        let mut bytes = STANDARD.decode(value.data).map_err(|_| READ_ERROR)?;
        bytes.extend(tag);
        let cipher = Aes256Gcm::new_from_slice(key.as_ref()).map_err(|_| READ_ERROR)?;
        let plaintext = Zeroizing::new(
            cipher
                .decrypt(
                    Nonce::from_slice(&nonce),
                    Payload {
                        msg: &bytes,
                        aad: if value.version == 1 {
                            AAD
                        } else {
                            b"WorkDove vault v2"
                        },
                    },
                )
                .map_err(|_| "主密码不正确，或保险库文件受损。")?,
        );
        if value.version == 1 {
            Records {
                entries: serde_json::from_slice(&plaintext).map_err(|_| READ_ERROR)?,
                ..Records::default()
            }
        } else {
            serde_json::from_slice(&plaintext).map_err(|_| READ_ERROR)?
        }
    } else {
        Records::default()
    };
    records
        .deleted_notes
        .retain(|(deleted, _)| now().saturating_sub(*deleted) < TRASH_SECONDS);
    records
        .trash
        .retain(|item| now().saturating_sub(item.deleted) < TRASH_SECONDS);
    let session = Session { key, salt, records };
    if create {
        save(file, &session, &session.records, true)?;
    }
    Ok(session)
}

pub fn save(file: &Path, session: &Session, records: &Records, create: bool) -> Result<()> {
    let nonce = random::<12>();
    let plaintext = Zeroizing::new(serde_json::to_vec(records).map_err(|error| error.to_string())?);
    let cipher = Aes256Gcm::new_from_slice(session.key.as_ref()).map_err(|_| READ_ERROR)?;
    let bytes = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &plaintext,
                aad: b"WorkDove vault v2",
            },
        )
        .map_err(|_| "无法加密保险库。")?;
    let (data, tag) = bytes.split_at(bytes.len() - 16);
    let envelope = Envelope {
        version: 2,
        salt: hex::encode(session.salt),
        nonce: hex::encode(nonce),
        tag: hex::encode(tag),
        data: STANDARD.encode(data),
    };
    write_atomic(
        file,
        &serde_json::to_vec(&envelope).map_err(|error| error.to_string())?,
        create,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_https_and_normalizes_default_port() {
        assert_eq!(
            origin("LOGIN.Example.com:443/session", true).unwrap(),
            "https://login.example.com"
        );
        assert!(origin("http://login.example.com", false).is_err());
        assert!(origin("https://spoof@login.example.com", false).is_err());
    }

    #[test]
    fn opens_an_encrypted_v1_vault_in_the_public_space() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("vault.json");
        let password = "test-only master password";
        let session = open(&file, password, true).unwrap();
        let fixture = serde_json::json!([{
            "id":Uuid::from_u128(12), "title":"Demo account", "origin":"https://example.test",
            "username":"fixture", "password":"old sample password"
        }]);
        let nonce = random::<12>();
        let cipher = Aes256Gcm::new_from_slice(session.key.as_ref()).unwrap();
        let bytes = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: &serde_json::to_vec(&fixture).unwrap(),
                    aad: AAD,
                },
            )
            .unwrap();
        let (data, tag) = bytes.split_at(bytes.len() - 16);
        let envelope = Envelope {
            version: 1,
            salt: hex::encode(session.salt),
            nonce: hex::encode(nonce),
            tag: hex::encode(tag),
            data: STANDARD.encode(data),
        };
        write_atomic(&file, &serde_json::to_vec(&envelope).unwrap(), false).unwrap();
        let migrated = open(&file, password, false).unwrap();
        assert_eq!(migrated.records.spaces[0].id, Uuid::nil());
        assert_eq!(migrated.records.entries[0].space, Uuid::nil());
        assert_eq!(migrated.records.entries[0].url(), "https://example.test");
        save(&file, &migrated, &migrated.records, false).unwrap();
        assert_eq!(
            serde_json::from_slice::<Envelope>(&fs::read(&file).unwrap())
                .unwrap()
                .version,
            2
        );
        assert_eq!(
            open(&file, password, false).unwrap().records.entries[0].id,
            Uuid::from_u128(12)
        );
    }

    #[test]
    fn preserves_full_login_path_and_records_only_password_changes() {
        let input = |password: &str, url: &str| Draft {
            id: None,
            title: "Demo".into(),
            url: url.into(),
            username: "fixture".into(),
            password: password.into(),
            space: Uuid::nil(),
            notes: "fixture notes".into(),
        };
        let original = entry(
            input("old", "https://example.test/login?target=settings"),
            None,
        )
        .unwrap();
        let edited = entry(input("", original.url()), Some(&original)).unwrap();
        assert!(edited.history.is_empty());
        assert_eq!(edited.password_changed_at(), original.created);
        assert_eq!(edited.origin, "https://example.test");
        assert_eq!(edited.url(), original.url());
        let mut updated = entry(input("new", original.url()), Some(&edited)).unwrap();
        assert_eq!(updated.history[0].password, "old");
        assert_eq!(updated.password_changed_at(), updated.history[0].changed);
        updated.updated += 60;
        let edited_again = entry(input("new", original.url()), Some(&updated)).unwrap();
        assert_eq!(
            edited_again.password_changed_at(),
            updated.history[0].changed
        );
        let local = entry(input("demo", "http://localhost:3000/login"), None).unwrap();
        assert!(local.origin.is_empty());
        assert_eq!(local.url(), "http://localhost:3000/login");
        assert!(login_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn creating_a_vault_requires_six_characters_including_non_ascii() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("vault.json");

        assert_eq!(
            open(&path, "示例短密码", true).err().as_deref(),
            Some("主密码长度应为 6 至 1024 个字符。")
        );
        assert!(!path.exists());
        open(&path, "ab示例9!", true).unwrap();
        open(&path, "ab示例9!", false).unwrap();
    }

    #[test]
    fn vault_survives_reopening_and_rejects_wrong_password() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("vault.json");
        let password = "master password for test only";
        let session = open(&path, password, true).unwrap();
        let entry = entry(
            Draft {
                id: None,
                title: "test".into(),
                url: "example.com".into(),
                space: Uuid::nil(),
                notes: String::new(),
                username: "demo-user".into(),
                password: "demo secret".into(),
            },
            None,
        )
        .unwrap();
        save(
            &path,
            &session,
            &Records {
                entries: vec![entry],
                ..Records::default()
            },
            false,
        )
        .unwrap();
        assert!(!fs::read_to_string(&path).unwrap().contains("demo secret"));
        assert_eq!(
            open(&path, password, false).unwrap().records.entries[0].username,
            "demo-user"
        );
        assert!(open(&path, "invalid password", false).is_err());
    }
}
