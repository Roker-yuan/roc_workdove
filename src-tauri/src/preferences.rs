use crate::{from, vault, Desktop};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;
use vault::Result;
use zeroize::Zeroizing;

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Appearance {
    #[default]
    #[serde(alias = "default")]
    GoldNoir,
    #[serde(alias = "mist")]
    DeepOcean,
    Forest,
    #[serde(alias = "violet")]
    RoseDusk,
    #[serde(alias = "sand")]
    SilverMist,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub auto_pin: bool,
    pub browser_enabled: bool,
    pub appearance: Appearance,
    pub lock_minutes: u64,
    pub clipboard_seconds: u64,
    pub backup_directory: Option<PathBuf>,
    pub capture: crate::screenshot_settings::ScreenshotSettings,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            auto_pin: false,
            browser_enabled: false,
            appearance: Appearance::GoldNoir,
            lock_minutes: 10,
            clipboard_seconds: 30,
            backup_directory: None,
            capture: Default::default(),
        }
    }
}

impl Settings {
    pub fn normalize(&mut self) {
        if ![1, 5, 10, 15, 30].contains(&self.lock_minutes) {
            self.lock_minutes = 10;
        }
        if ![15, 30, 60].contains(&self.clipboard_seconds) {
            self.clipboard_seconds = 30;
        }
    }

    pub fn backup_folder(&self, data: &Path) -> PathBuf {
        self.backup_directory
            .clone()
            .unwrap_or_else(|| data.join("backups"))
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
pub enum Preference {
    Appearance(Appearance),
    LockMinutes(u64),
    ClipboardSeconds(u64),
}

#[tauri::command]
pub fn set_preference(
    window: WebviewWindow,
    desktop: State<Desktop>,
    preference: Preference,
) -> Result<Value> {
    from(&window, "main")?;
    let mut inner = desktop.state.lock().unwrap();
    let mut settings = inner.settings.clone();
    let update_timer = match preference {
        Preference::Appearance(value) => {
            settings.appearance = value;
            false
        }
        Preference::LockMinutes(value) if [1, 5, 10, 15, 30].contains(&value) => {
            settings.lock_minutes = value;
            true
        }
        Preference::ClipboardSeconds(value) if [15, 30, 60].contains(&value) => {
            settings.clipboard_seconds = value;
            false
        }
        _ => return Err("请选择可用的时间选项。".into()),
    };
    desktop.settings(&mut inner, settings)?;
    if update_timer && inner.session.is_some() {
        inner.touch();
    }
    Ok(desktop.view(&inner))
}

#[tauri::command]
pub async fn choose_backup_directory(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Option<Value>> {
    from(&window, "main")?;
    let desktop = app.state::<Desktop>();
    let current = desktop
        .state
        .lock()
        .unwrap()
        .settings
        .backup_folder(&desktop.data);
    let folder = app
        .dialog()
        .file()
        .set_title("选择 WorkDove 备份目录")
        .set_directory(if current.is_dir() {
            current
        } else {
            desktop.data.clone()
        })
        .blocking_pick_folder();
    let Some(folder) = folder else {
        return Ok(None);
    };
    let folder = folder.into_path().map_err(|error| error.to_string())?;
    if !folder.is_dir() {
        return Err("所选目录不可用。".into());
    }
    let mut inner = desktop.state.lock().unwrap();
    let mut settings = inner.settings.clone();
    settings.backup_directory = Some(folder);
    desktop.settings(&mut inner, settings)?;
    Ok(Some(desktop.view(&inner)))
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Folder {
    Backup,
    Data,
}

#[tauri::command]
pub fn open_settings_folder(
    window: WebviewWindow,
    app: AppHandle,
    desktop: State<Desktop>,
    folder: Folder,
) -> Result<()> {
    from(&window, "main")?;
    let path = match folder {
        Folder::Backup => desktop
            .state
            .lock()
            .unwrap()
            .settings
            .backup_folder(&desktop.data),
        Folder::Data => desktop.data.clone(),
    };
    fs::create_dir_all(&path).map_err(|error| error.to_string())?;
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|error| error.to_string())
}

fn copy_backup(vault_path: &Path, backup_root: &Path) -> Result<PathBuf> {
    let bytes = fs::read(vault_path).map_err(|_| "无法读取保险库。请先创建保险库。")?;
    let destination = backup_root.join(format!(
        "WorkDove-vault-{}-{}.json",
        vault::now(),
        Uuid::new_v4()
    ));
    vault::write_atomic(&destination, &bytes, true)?;
    Ok(destination)
}

#[tauri::command]
pub async fn create_backup(window: WebviewWindow, app: AppHandle) -> Result<String> {
    from(&window, "main")?;
    let desktop = app.state::<Desktop>();
    let directory = desktop
        .state
        .lock()
        .unwrap()
        .settings
        .backup_folder(&desktop.data);
    let source = desktop.file();
    tauri::async_runtime::spawn_blocking(move || {
        copy_backup(&source, &directory).map(|file| file.to_string_lossy().into_owned())
    })
    .await
    .map_err(|error| error.to_string())?
}

fn restore_snapshot(source: &Path, vault_path: &Path, password: &str) -> Result<()> {
    if vault_path.exists() {
        return Err("已有本机保险库，恢复仅在首次设置时可用。".into());
    }
    let bytes = fs::read(source).map_err(|_| "无法读取所选备份。")?;
    let mut snapshot = tempfile::NamedTempFile::new().map_err(|error| error.to_string())?;
    snapshot
        .write_all(&bytes)
        .map_err(|error| error.to_string())?;
    vault::open(snapshot.path(), password, false)?;
    vault::write_atomic(vault_path, &bytes, true)
}

#[tauri::command]
pub async fn restore_backup(
    window: WebviewWindow,
    app: AppHandle,
    password: String,
) -> Result<Option<Value>> {
    from(&window, "main")?;
    let password = Zeroizing::new(password);
    let desktop = app.state::<Desktop>();
    let destination = desktop.file();
    if destination.exists() {
        return Err("已有本机保险库，恢复仅在首次设置时可用。".into());
    }
    let folder = desktop
        .state
        .lock()
        .unwrap()
        .settings
        .backup_folder(&desktop.data);
    let selected = app
        .dialog()
        .file()
        .set_title("选择 WorkDove 加密备份")
        .set_directory(if folder.is_dir() {
            folder
        } else {
            desktop.data.clone()
        })
        .add_filter("WorkDove 加密备份", &["json"])
        .blocking_pick_file();
    let Some(selected) = selected else {
        return Ok(None);
    };
    let source = selected.into_path().map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        restore_snapshot(&source, &destination, &password)
    })
    .await
    .map_err(|error| error.to_string())??;
    let inner = desktop.state.lock().unwrap();
    Ok(Some(desktop.view(&inner)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_theme_preferences_map_to_the_new_palettes() {
        for (previous, current) in [
            ("default", "gold_noir"),
            ("mist", "deep_ocean"),
            ("forest", "forest"),
            ("violet", "rose_dusk"),
            ("sand", "silver_mist"),
        ] {
            let appearance: Appearance =
                serde_json::from_value(serde_json::json!(previous)).unwrap();
            assert_eq!(
                serde_json::to_value(appearance).unwrap(),
                serde_json::json!(current)
            );
        }
    }

    #[test]
    fn existing_settings_pick_up_new_defaults_and_invalid_timers_are_replaced() {
        let mut settings: Settings =
            serde_json::from_str(r#"{"autoPin":true,"browserEnabled":true,"lockMinutes":0}"#)
                .unwrap();
        settings.normalize();
        assert!(settings.auto_pin && settings.browser_enabled);
        assert_eq!(settings.lock_minutes, 10);
        assert_eq!(settings.clipboard_seconds, 30);
    }

    #[test]
    fn encrypted_backup_round_trips_and_never_replaces_an_existing_vault() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("source.json");
        let destination = directory.path().join("restored.json");
        let password = "test backup password";
        vault::open(&source, password, true).unwrap();
        let backup = copy_backup(&source, &directory.path().join("backups")).unwrap();
        assert_eq!(fs::read(&source).unwrap(), fs::read(&backup).unwrap());
        assert!(restore_snapshot(&backup, &destination, "incorrect").is_err());
        assert!(!destination.exists());
        restore_snapshot(&backup, &destination, password).unwrap();
        assert_eq!(fs::read(&source).unwrap(), fs::read(&destination).unwrap());
        assert!(restore_snapshot(&backup, &destination, password).is_err());
        vault::open(&destination, password, false).unwrap();
    }
}
