use super::*;
use std::path::PathBuf;

const STORE_ERROR: &str = "无法访问系统凭据，请使用主密码解锁。";
const LOCKED: &str = "数字码已暂停，请使用主密码解锁。";
const LIMIT: u8 = 5;

fn counter(file: &Path) -> PathBuf {
    file.with_file_name("quick-unlock.attempts")
}

pub fn enabled(file: &Path) -> bool {
    counter(file).is_file()
}

fn attempts(file: &Path, count: u8) -> Result<()> {
    write_atomic(&counter(file), &[count], false)
}

fn reserve(file: &Path) -> Result<u8> {
    let bytes = fs::read(counter(file)).map_err(|_| LOCKED)?;
    match bytes.as_slice() {
        [count] if *count < LIMIT => {
            attempts(file, count + 1)?;
            Ok(LIMIT - count - 1)
        }
        _ => Err(LOCKED.into()),
    }
}

fn validate(pin: &str) -> Result<()> {
    if pin.len() != 6 || !pin.bytes().all(|v| v.is_ascii_digit()) {
        return Err("请输入 6 位数字。".into());
    }
    Ok(())
}

// Only a PIN-wrapped vault key goes in the OS credential store. Backups
// retain their original master password and contain no quick unlock data.
fn wrap(session: &Session, pin: &str) -> Result<Vec<u8>> {
    let salt = random::<32>();
    let nonce = random::<12>();
    let key = derive(pin, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(key.as_ref()).map_err(|_| STORE_ERROR)?;
    let blob = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: session.key.as_ref(),
                aad: &session.salt,
            },
        )
        .map_err(|_| STORE_ERROR)?;
    Ok([&salt[..], &nonce[..], &blob].concat())
}

fn reopen(file: &Path, value: Envelope, salt: [u8; 32], blob: &[u8], pin: &str) -> Result<Session> {
    if blob.len() != 92 {
        return Err(STORE_ERROR.into());
    }
    let left = reserve(file)?;
    let key = derive(pin, blob[..32].try_into().unwrap())?;
    let cipher = Aes256Gcm::new_from_slice(key.as_ref()).map_err(|_| STORE_ERROR)?;
    let raw = Zeroizing::new(
        cipher
            .decrypt(
                Nonce::from_slice(&blob[32..44]),
                Payload {
                    msg: &blob[44..],
                    aad: &salt,
                },
            )
            .map_err(|_| {
                if left == 0 {
                    LOCKED.to_string()
                } else {
                    format!("数字码错误，还可尝试 {left} 次。")
                }
            })?,
    );
    let mut vault_key = Zeroizing::new([0; 32]);
    vault_key.copy_from_slice(&raw);
    let session = open_with_key(file, Some(value), salt, vault_key)?;
    attempts(file, 0)?;
    Ok(session)
}

fn id(salt: &[u8; 32]) -> String {
    format!("ROC-Dove-QuickUnlock-{}", hex::encode(salt))
}

pub fn access(
    file: &Path,
    password: &str,
    create: bool,
    mode: &str,
    pin: &str,
    repeat: &str,
) -> Result<Session> {
    if create && mode != "master" {
        return Err("请先创建保险库。".into());
    }
    if mode == "pin" {
        validate(pin)?;
        let value: Envelope = serde_json::from_slice(&fs::read(file).map_err(|_| READ_ERROR)?)
            .map_err(|_| READ_ERROR)?;
        if !matches!(value.version, 1 | 2) {
            return Err(READ_ERROR.into());
        }
        let salt = hex::decode(&value.salt)
            .ok()
            .and_then(|b| b.try_into().ok())
            .ok_or(READ_ERROR)?;
        let blob = store::read(&id(&salt))?;
        return reopen(file, value, salt, &blob, pin);
    }
    let session = open(file, password, create)?;
    match mode {
        "setup" => {
            validate(pin)?;
            if pin != repeat {
                return Err("两次输入的数字码不一致。".into());
            }
            let blob = wrap(&session, pin)?;
            let was_enabled = enabled(file);
            if !was_enabled {
                attempts(file, LIMIT)?;
            }
            if let Err(error) = store::save(&id(&session.salt), &blob) {
                if !was_enabled {
                    let _ = fs::remove_file(counter(file));
                }
                return Err(error);
            }
            attempts(file, 0)?;
        }
        "disable" => {
            store::remove(&id(&session.salt))?;
            if enabled(file) {
                fs::remove_file(counter(file)).map_err(|_| STORE_ERROR)?;
            }
        }
        "master" => {
            if enabled(file) {
                let _ = attempts(file, 0);
            }
        }
        _ => return Err("未知的解锁方式。".into()),
    }
    Ok(session)
}

#[cfg(target_os = "macos")]
mod store {
    use super::*;
    use security_framework::passwords::*;
    const SERVICE: &str = "ROC Dove Quick Unlock";
    pub fn save(id: &str, blob: &[u8]) -> Result<()> {
        set_generic_password(SERVICE, id, blob).map_err(|_| STORE_ERROR.into())
    }
    pub fn read(id: &str) -> Result<Vec<u8>> {
        get_generic_password(SERVICE, id).map_err(|_| STORE_ERROR.into())
    }
    pub fn remove(id: &str) -> Result<()> {
        match delete_generic_password(SERVICE, id) {
            Ok(()) => Ok(()),
            Err(e) if e.code() == -25300 => Ok(()),
            Err(_) => Err(STORE_ERROR.into()),
        }
    }
}

#[cfg(target_os = "windows")]
mod store {
    use super::*;
    use windows_sys::Win32::Security::Credentials::*;
    fn name(id: &str) -> Vec<u16> {
        id.encode_utf16().chain([0]).collect()
    }
    pub fn save(id: &str, blob: &[u8]) -> Result<()> {
        let mut target = name(id);
        let cred = CREDENTIALW {
            TargetName: target.as_mut_ptr(),
            Type: CRED_TYPE_GENERIC,
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            CredentialBlob: blob.as_ptr().cast_mut(),
            CredentialBlobSize: blob.len() as u32,
            ..Default::default()
        };
        if unsafe { CredWriteW(&cred, 0) } == 0 {
            return Err(STORE_ERROR.into());
        }
        Ok(())
    }
    pub fn read(id: &str) -> Result<Vec<u8>> {
        let mut ptr = std::ptr::null_mut();
        unsafe {
            if CredReadW(name(id).as_ptr(), CRED_TYPE_GENERIC, 0, &mut ptr) == 0 {
                return Err(STORE_ERROR.into());
            }
            let cred = &*ptr;
            let result = if !cred.CredentialBlob.is_null() && cred.CredentialBlobSize == 92 {
                Ok(std::slice::from_raw_parts(cred.CredentialBlob, 92).to_vec())
            } else {
                Err(STORE_ERROR.into())
            };
            CredFree(ptr.cast());
            result
        }
    }
    pub fn remove(id: &str) -> Result<()> {
        if unsafe { CredDeleteW(name(id).as_ptr(), CRED_TYPE_GENERIC, 0) } == 0
            && std::io::Error::last_os_error().raw_os_error() != Some(1168)
        {
            return Err(STORE_ERROR.into());
        }
        Ok(())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod store {
    use super::*;
    pub fn read(_: &str) -> Result<Vec<u8>> {
        Err(STORE_ERROR.into())
    }
    pub fn save(_: &str, _: &[u8]) -> Result<()> {
        Err(STORE_ERROR.into())
    }
    pub fn remove(_: &str) -> Result<()> {
        Err(STORE_ERROR.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exactly_six_digits() {
        assert!(validate("002349").is_ok());
        for invalid in ["", "12345", "1234567", "１２３４５６", "abc123", "12 345"] {
            assert!(validate(invalid).is_err());
        }
    }

    #[test]
    fn unlock_preserves_existing_vault_and_requires_master_after_limit() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("vault.json");
        let session = open(&file, "test-master", true).unwrap();
        let original = fs::read(&file).unwrap();
        let blob = wrap(&session, "003456").unwrap();
        let try_pin = |pin| {
            reopen(
                &file,
                serde_json::from_slice(&original).unwrap(),
                session.salt,
                &blob,
                pin,
            )
        };
        attempts(&file, 0).unwrap();
        assert!(try_pin("123456").is_err());
        assert!(try_pin("003456").is_ok());
        for _ in 0..LIMIT {
            reserve(&file).unwrap();
        }
        assert!(try_pin("003456").is_err());
        assert!(access(&file, "wrong", false, "master", "", "").is_err());
        assert!(try_pin("003456").is_err());
        access(&file, "test-master", false, "master", "", "").unwrap();
        assert!(try_pin("003456").is_ok());
        assert_eq!(original, fs::read(&file).unwrap());
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    #[ignore = "creates a temporary OS credential"]
    fn system_store_lifecycle() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("vault.json");
        let master = "test-only-master";
        let session = open(&file, master, true).unwrap();
        let account = id(&session.salt);
        let run = |mode, pin| {
            access(
                &file,
                if mode == "pin" { "" } else { master },
                false,
                mode,
                pin,
                pin,
            )
        };
        run("setup", "000123").unwrap();
        run("pin", "000123").unwrap();
        run("setup", "001234").unwrap();
        assert!(run("pin", "000123").is_err());
        run("pin", "001234").unwrap();
        run("disable", "").unwrap();
        assert!(!enabled(&file));
        assert!(store::read(&account).is_err());
    }
}
