use crate::vault::{self, Entry, Result};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Sha256;
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    thread,
    time::Duration,
};
use uuid::Uuid;

const NAME: &str = "com.workdove.browser";
const EXTENSION: &str = "chrome-extension://aoicloljbjniinabnidgebdeoandekpl/";
const MAX_SIZE: usize = 128 * 1024;
type Digest = Hmac<Sha256>;

#[derive(Deserialize)]
pub struct Request {
    action: String,
    origin: String,
    id: Option<Uuid>,
    field: Option<String>,
}

impl Request {
    pub fn reply<'a>(&self, entries: impl IntoIterator<Item = &'a Entry>) -> Value {
        if !vault::origin(&self.origin, false).is_ok_and(|origin| origin == self.origin) {
            return json!({"error":"invalid_origin"});
        }
        let mut matches = entries
            .into_iter()
            .filter(|entry| entry.origin == self.origin);
        match self.action.as_str() {
            "suggest" => {
                json!({"suggestions": matches.take(12).map(|entry| json!({"id":entry.id,"title":entry.title,"origin":entry.origin,"username":entry.username})).collect::<Vec<_>>() })
            }
            "fill" => {
                let Some(entry) = matches.find(|entry| Some(entry.id) == self.id) else {
                    return json!({"error":"no_match"});
                };
                match self.field.as_deref() {
                    Some("password") => json!({"value":entry.password}),
                    Some("username") => json!({"value":entry.username}),
                    _ => json!({"error":"invalid_field"}),
                }
            }
            _ => json!({"error":"invalid_request"}),
        }
    }
}

pub fn register(data: &Path) -> Result<()> {
    let host_path = std::env::current_exe().map_err(|error| error.to_string())?;
    let host = host_path.with_file_name(if cfg!(windows) {
        "workdove-host.exe"
    } else {
        "workdove-host"
    });
    if !host.is_file() {
        return Err("未找到 Chrome 通信组件。".into());
    }
    let folder = if cfg!(windows) {
        data.to_owned()
    } else {
        dirs::data_dir()
            .ok_or("无法确定本机资料目录。")?
            .join("Google/Chrome/NativeMessagingHosts")
    };
    let manifest = folder.join(format!("{NAME}.json"));
    let value = json!({"name":NAME,"description":"WorkDove","type":"stdio","path":host,"allowed_origins":[EXTENSION]});
    vault::write_atomic(&manifest, value.to_string().as_bytes(), false)?;

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let key = format!(r"HKCU\Software\Google\Chrome\NativeMessagingHosts\{NAME}");
        let output = std::process::Command::new("reg.exe")
            .args(["add", &key, "/ve", "/t", "REG_SZ", "/d"])
            .arg(&manifest)
            .arg("/f")
            .creation_flags(0x08000000)
            .output()
            .map_err(|error| error.to_string())?;
        if !output.status.success() {
            return Err("无法注册 Chrome 本机连接。".into());
        }
    }
    Ok(())
}

pub fn start(
    path: PathBuf,
    respond: impl Fn(Request) -> Value + Send + Sync + 'static,
) -> Result<()> {
    let listener =
        TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|error| error.to_string())?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let secret = vault::random::<32>();
    vault::write_atomic(
        &path,
        json!({"port": port, "secret": hex::encode(secret)})
            .to_string()
            .as_bytes(),
        false,
    )?;
    let respond = Arc::new(respond);
    let active = Arc::new(AtomicUsize::new(0));
    thread::spawn(move || {
        for socket in listener.incoming().flatten() {
            if active.fetch_add(1, Ordering::Relaxed) >= 24 {
                active.fetch_sub(1, Ordering::Relaxed);
                continue;
            }
            let respond = Arc::clone(&respond);
            let active = Arc::clone(&active);
            thread::spawn(move || {
                let _ = exchange(socket, &secret, |request| respond(request));
                active.fetch_sub(1, Ordering::Relaxed);
            });
        }
    });
    Ok(())
}

fn read(reader: &mut BufReader<&TcpStream>) -> io::Result<Value> {
    let mut frame = Vec::new();
    reader.take(MAX_SIZE as u64).read_until(b'\n', &mut frame)?;
    if frame.last() != Some(&b'\n') {
        return Err(io::ErrorKind::InvalidData.into());
    }
    serde_json::from_slice(&frame).map_err(Into::into)
}

fn proof(secret: &[u8; 32], label: &str, nonce: &str) -> Digest {
    let mut digest = Digest::new_from_slice(secret).expect("valid HMAC key");
    digest.update(label.as_bytes());
    digest.update(nonce.as_bytes());
    digest
}

fn exchange(
    socket: TcpStream,
    secret: &[u8; 32],
    respond: impl FnOnce(Request) -> Value,
) -> io::Result<()> {
    socket.set_read_timeout(Some(Duration::from_secs(3)))?;
    socket.set_write_timeout(Some(Duration::from_secs(3)))?;
    let mut reader = BufReader::new(&socket);
    let hello = read(&mut reader)?;
    let nonce = hello["nonce"].as_str().ok_or(io::ErrorKind::InvalidData)?;
    if nonce.len() != 64 || !nonce.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    writeln!(
        &socket,
        "{}",
        json!({"proof":hex::encode(proof(secret, "desktop:", nonce).finalize().into_bytes())})
    )?;
    let call = read(&mut reader)?;
    let token = call["proof"]
        .as_str()
        .and_then(|token| {
            if token.len() == 64 {
                hex::decode(token).ok()
            } else {
                None
            }
        })
        .ok_or(io::ErrorKind::InvalidData)?;
    proof(secret, "host:", nonce)
        .verify_slice(&token)
        .map_err(|_| io::ErrorKind::PermissionDenied)?;
    let request = serde_json::from_value(call["request"].clone())?;
    writeln!(&socket, "{}", respond(request))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_messaging_host_performs_the_authenticated_exchange() {
        use std::process::{Command, Stdio};

        let folder = tempfile::tempdir().unwrap();
        let app_data = if cfg!(target_os = "macos") {
            folder.path().join("Library/Application Support")
        } else {
            folder.path().to_owned()
        };
        let target = match (std::env::consts::OS, std::env::consts::ARCH) {
            ("macos", "aarch64") => "aarch64-apple-darwin",
            ("macos", "x86_64") => "x86_64-apple-darwin",
            ("windows", "aarch64") => "aarch64-pc-windows-msvc.exe",
            ("windows", "x86_64") => "x86_64-pc-windows-msvc.exe",
            _ => return,
        };
        let host = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join(format!("workdove-host-{target}"));
        start(app_data.join("WorkDove/bridge.json"), |request| {
            request.reply(&[Entry {
                id: Uuid::from_u128(123),
                username: "demo".into(),
                password: "demo secret".into(),
                space: Uuid::nil(),
                url: String::new(),
                notes: String::new(),
                created: 0,
                updated: 0,
                history: Vec::new(),
                origin: "https://example.com".into(),
                title: "Mail".into(),
            }])
        })
        .unwrap();
        let mut child = Command::new(host)
            .arg(EXTENSION)
            .env("HOME", folder.path())
            .env("APPDATA", &app_data)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let message = json!({
            "action": "fill", "origin": "https://example.com",
            "id": Uuid::from_u128(123), "field": "password"
        })
        .to_string();
        {
            let mut input = child.stdin.take().unwrap();
            input
                .write_all(&(message.len() as u32).to_le_bytes())
                .unwrap();
            input.write_all(message.as_bytes()).unwrap();
        }
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success());
        assert!(output.stdout.len() >= 4);
        let (header, body) = output.stdout.split_at(4);
        assert_eq!(
            u32::from_le_bytes(header.try_into().unwrap()) as usize,
            body.len()
        );
        assert_eq!(
            serde_json::from_slice::<Value>(body).unwrap(),
            json!({"value":"demo secret"})
        );
    }

    #[test]
    fn scopes_suggestion_and_fill_to_exact_origin() {
        let id = Uuid::new_v4();
        let entry = Entry {
            id,
            username: "demo".into(),
            password: "demo secret".into(),
            space: Uuid::nil(),
            url: String::new(),
            notes: String::new(),
            created: 0,
            updated: 0,
            history: Vec::new(),
            origin: "https://login.example.com".into(),
            title: "Mail".into(),
        };
        let mut request = Request {
            action: "suggest".into(),
            origin: entry.origin.clone(),
            id: None,
            field: None,
        };
        assert_eq!(
            request.reply(std::slice::from_ref(&entry))["suggestions"][0]["username"],
            "demo"
        );
        request.action = "fill".into();
        request.id = Some(id);
        request.field = Some("password".into());
        assert_eq!(
            request.reply(std::slice::from_ref(&entry))["value"],
            "demo secret"
        );
        request.origin = "https://login.example.com:8443".into();
        assert_eq!(request.reply(&[entry])["error"], "no_match");
    }
}
