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
    pub format: Format,
    pub prefix: String,
    pub folder: Option<PathBuf>,
    pub sound: bool,
    pub copy_feedback: bool,
    pub history_enabled: bool,
}

impl Default for ScreenshotSettings {
    fn default() -> Self {
        Self {
            shortcut: "Alt+Shift+S".into(),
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
    match preference {
        CapturePreference::Shortcut(value) => {
            shortcut(&value)?;
            updated.shortcut = value;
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
    let previous = shortcut(&current.shortcut)?;
    let replacement = shortcut(&updated.shortcut)?;
    if previous != replacement {
        app.global_shortcut()
            .register(replacement)
            .map_err(|_| "快捷键已被占用，请录入其他组合。")?;
        let _ = app.global_shortcut().unregister(previous);
    }
    let saved = {
        let mut inner = desktop.state.lock().unwrap();
        let mut settings = inner.settings.clone();
        settings.capture = updated.clone();
        desktop.settings(&mut inner, settings)
    };
    if saved.is_err() && previous != replacement {
        let _ = app.global_shortcut().unregister(replacement);
        let _ = app.global_shortcut().register(previous);
    }
    saved?;
    if !updated.history_enabled {
        use tauri::{Emitter, Manager};
        app.state::<crate::screenshots::Screenshots>()
            .forget_history();
        let _ = app.emit_to("main", "shot-history-changed", ());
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
