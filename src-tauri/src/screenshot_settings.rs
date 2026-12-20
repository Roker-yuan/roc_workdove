use crate::{from, screenshot_capture::shortcut, vault::Result, Desktop};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::GlobalShortcutExt;

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    #[default]
    Png,
    Jpg,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ScreenshotSettings {
    pub shortcut: String,
    #[serde(deserialize_with = "read_bindings")]
    pub bindings: [String; 8],
    pub after_capture: String,
    pub retain_days: u32,
    pub thumbnail: bool,
    pub sensitivity: u32,
    pub hidden_menu: Vec<String>,
    #[serde(skip_deserializing)]
    pub conflicts: Vec<String>,
    pub format: Format,
    pub prefix: String,
    pub folder: Option<PathBuf>,
    pub sound: bool,
    pub copy_feedback: bool,
    pub history_enabled: bool,
}

fn launcher_key() -> String {
    if cfg!(target_os = "windows") {
        "Ctrl+Shift+Space"
    } else {
        "Alt+Space"
    }
    .into()
}
fn read_bindings<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<[String; 8], D::Error> {
    let mut keys = Vec::<String>::deserialize(d)?;
    if keys.len() == 7 {
        keys.push(launcher_key());
    }
    keys.try_into()
        .map_err(|_| serde::de::Error::custom("invalid shortcut count"))
}

impl Default for ScreenshotSettings {
    fn default() -> Self {
        Self {
            shortcut: "Alt+Shift+S".into(),
            bindings: ["V", "A", "W", "T", "P", "H", "R", ""].map(|k| {
                if k.is_empty() {
                    launcher_key()
                } else {
                    format!("Alt+Shift+{k}")
                }
            }),
            conflicts: Vec::new(),
            after_capture: "edit".into(),
            retain_days: 0,
            thumbnail: true,
            sensitivity: 100,
            hidden_menu: vec![],
            format: Format::Png,
            prefix: "ROC Dove".into(),
            folder: None,
            sound: false,
            copy_feedback: true,
            history_enabled: true,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
pub enum CapturePreference {
    Shortcut(String),
    Binding((usize, String)),
    AfterCapture(String),
    RetainDays(u32),
    Thumbnail(bool),
    Sensitivity(u32),
    HiddenMenu(Vec<String>),
    Format(Format),
    Prefix(String),
    Sound(bool),
    CopyFeedback(bool),
    HistoryEnabled(bool),
    ClearFolder,
}

#[tauri::command]
pub async fn set_screenshot_preference(
    window: WebviewWindow,
    app: AppHandle,
    desktop: State<'_, Desktop>,
    preference: CapturePreference,
) -> Result<ScreenshotSettings> {
    from(&window, "main")?;
    let current = desktop.state.lock().unwrap().settings.capture.clone();
    let mut updated = current.clone();
    let index = match &preference {
        CapturePreference::Binding((i, _)) if *i < 8 => Some(*i),
        CapturePreference::Binding(_) => return Err("未知快捷键".into()),
        _ => None,
    };
    let editing_key = index.is_some() || matches!(&preference, CapturePreference::Shortcut(_));
    match preference {
        CapturePreference::Shortcut(value) => {
            shortcut(&value)?;
            updated.shortcut = value;
        }
        CapturePreference::Binding((i, value)) => updated.bindings[i] = value,
        CapturePreference::AfterCapture(value)
            if matches!(value.as_str(), "edit" | "pin" | "copy" | "save") =>
        {
            updated.after_capture = value
        }
        CapturePreference::RetainDays(days) if matches!(days, 0 | 1 | 7 | 30) => {
            updated.retain_days = days
        }
        CapturePreference::Thumbnail(on) => updated.thumbnail = on,
        CapturePreference::HiddenMenu(hidden) => {
            if hidden.len() > 6
                || hidden.iter().any(|k| {
                    !matches!(
                        k.as_str(),
                        "save" | "ocr" | "rotate" | "actual" | "alpha" | "through"
                    )
                })
            {
                return Err("未知菜单项".into());
            }
            updated.hidden_menu = hidden;
        }
        CapturePreference::Sensitivity(n) => updated.sensitivity = n.clamp(40, 200),
        CapturePreference::AfterCapture(_) | CapturePreference::RetainDays(_) => {
            return Err("无效截图偏好".into())
        }
        CapturePreference::Format(value) => updated.format = value,
        CapturePreference::Prefix(value) => {
            let value = value.trim();
            if value.is_empty()
                || value.chars().count() > 50
                || value
                    .chars()
                    .any(|c| c.is_control() || "/\\:*?\"<>|".contains(c))
            {
                return Err("文件名前缀需为 1 至 50 个字符，且不能含路径符号。".into());
            }
            updated.prefix = value.into();
        }
        CapturePreference::Sound(value) => updated.sound = value,
        CapturePreference::CopyFeedback(value) => updated.copy_feedback = value,
        CapturePreference::HistoryEnabled(value) => updated.history_enabled = value,
        CapturePreference::ClearFolder => updated.folder = None,
    }
    let before = index
        .map(|i| current.bindings[i].as_str())
        .unwrap_or(&current.shortcut);
    let after = index
        .map(|i| updated.bindings[i].as_str())
        .unwrap_or(&updated.shortcut);
    let previous = if before.is_empty() {
        None
    } else {
        Some(shortcut(before)?)
    };
    let replacement = if after.is_empty() {
        None
    } else {
        Some(shortcut(after)?)
    };
    let slot = index.map(|i| i.to_string()).unwrap_or("region".into());
    let had_key = !current.conflicts.contains(&slot);
    let rebind = previous != replacement || (editing_key && !had_key);
    if rebind {
        if let Some(key) = replacement {
            if updated
                .bindings
                .iter()
                .enumerate()
                .any(|(i, v)| Some(i) != index && shortcut(v).ok() == Some(key))
                || (index.is_some() && shortcut(&updated.shortcut).ok() == Some(key))
            {
                return Err("与现有快捷键重复，请先修改另一个操作。".into());
            }
            app.global_shortcut()
                .register(key)
                .map_err(|_| "快捷键已被占用，请录入其他组合。")?;
        }
        updated.conflicts.retain(|v| v != &slot);
    }
    let saved = {
        let mut inner = desktop.state.lock().unwrap();
        let mut settings = inner.settings.clone();
        settings.capture = updated.clone();
        desktop.settings(&mut inner, settings)
    };
    if rebind {
        let drop_key = if saved.is_err() {
            replacement
        } else if had_key {
            previous
        } else {
            None
        };
        if let Some(key) = drop_key {
            let _ = app.global_shortcut().unregister(key);
        }
    }
    saved?;
    if index == Some(0) {
        desktop.state.lock().unwrap().hotkey_available =
            replacement.is_some() && !updated.conflicts.contains(&slot);
    }
    if current.history_enabled != updated.history_enabled
        || current.retain_days != updated.retain_days
    {
        tauri::async_runtime::spawn_blocking(move || {
            crate::screenshots::store::maintain(&app, false, true)
        })
        .await
        .map_err(|_| "同步历史失败")?;
    }
    Ok(updated)
}

#[tauri::command]
pub async fn choose_screenshot_folder(
    window: WebviewWindow,
    app: AppHandle,
    desktop: State<'_, Desktop>,
) -> Result<Option<ScreenshotSettings>> {
    from(&window, "main")?;
    let picked =
        tauri::async_runtime::spawn_blocking(move || app.dialog().file().blocking_pick_folder())
            .await
            .map_err(|_| "无法打开目录选择器。")?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let folder = picked.into_path().map_err(|_| "无法读取所选目录。")?;
    let mut inner = desktop.state.lock().unwrap();
    let mut settings = inner.settings.clone();
    settings.capture.folder = Some(folder);
    let capture = settings.capture.clone();
    desktop.settings(&mut inner, settings)?;
    Ok(Some(capture))
}

#[cfg(target_os = "macos")]
pub fn sound(app: &AppHandle) {
    use tauri::{path::BaseDirectory, Manager};
    if let Ok(path) = app
        .path()
        .resolve("screenshot-shutter.wav", BaseDirectory::Resource)
    {
        tauri::async_runtime::spawn_blocking(move || {
            let _ = std::process::Command::new("/usr/bin/afplay")
                .arg(path)
                .status();
        });
    }
}

#[cfg(target_os = "windows")]
pub fn sound(_: &AppHandle) {
    use windows::{
        core::PCSTR,
        Win32::Media::Audio::{PlaySoundA, SND_ASYNC, SND_MEMORY, SND_NODEFAULT},
    };
    static SHUTTER: &[u8] = include_bytes!("../assets/screenshot-shutter.wav");
    // PlaySound retains the buffer during asynchronous playback.
    unsafe {
        let _ = PlaySoundA(
            PCSTR(SHUTTER.as_ptr()),
            None,
            SND_MEMORY | SND_ASYNC | SND_NODEFAULT,
        );
    }
}

static RECORDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
#[tauri::command]
pub fn shortcut_recording(window: WebviewWindow, enabled: bool) -> Result<()> {
    from(&window, "main")?;
    RECORDING.store(enabled, std::sync::atomic::Ordering::Release);
    Ok(())
}
pub fn recording(app: &AppHandle) -> bool {
    use tauri::{Emitter, Manager};
    if !RECORDING.load(std::sync::atomic::Ordering::Acquire) {
        return false;
    }
    if let Some(main) = app
        .get_webview_window("main")
        .filter(|v| v.is_focused().unwrap_or(false))
    {
        let _ = main.emit("shortcut-conflict", ());
        return true;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migrate_and_parse_defaults() {
        let settings: ScreenshotSettings =
            serde_json::from_str(r#"{"shortcut":"Ctrl+Shift+7","historyEnabled":false}"#).unwrap();
        assert_eq!(settings.shortcut, "Ctrl+Shift+7");
        assert!(!settings.history_enabled);
        assert_eq!(settings.retain_days, 0);
        assert_eq!(settings.after_capture, "edit");
        let mut seen = std::collections::HashSet::new();
        for key in settings.bindings {
            assert!(seen.insert(shortcut(&key).unwrap().id()));
        }
        assert_eq!(seen.len(), 8);
        let old: ScreenshotSettings =
            serde_json::from_str(r#"{"bindings":["Ctrl+Shift+1","","","","","",""]}"#).unwrap();
        assert_eq!(old.bindings[0], "Ctrl+Shift+1");
        assert_eq!(old.bindings[7], launcher_key());
    }
}
