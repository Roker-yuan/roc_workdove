#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod capture_hud;
mod float_tools;
#[cfg(any(target_os = "macos", target_os = "windows"))]
mod float_zoom;
mod launcher;
#[cfg(target_os = "macos")]
mod network_recovery;
#[cfg(target_os = "macos")]
mod permissions;
mod pin_window;
mod pins;
mod preferences;
mod quick_notes;
#[cfg(any(target_os = "macos", target_os = "windows"))]
mod screenshot_capture;
mod screenshot_ocr;
mod screenshot_settings;
mod screenshots;
mod updates;
mod vault;
mod vault_management;
mod vault_transfer;
mod workspace_background;

use pins::Pin;
use preferences::Settings;
use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    sync::Mutex,
    thread,
    time::{Duration, SystemTime},
};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, State, WebviewWindow, WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;
use vault::{Result, Session};
use zeroize::Zeroizing;

#[derive(Default)]
struct Inner {
    settings: Settings,
    background: Option<workspace_background::Background>,
    session: Option<Session>,
    busy: bool,
    generation: u64,
    expires: Option<SystemTime>,
    cards: Vec<Uuid>,
    recent_pins: Vec<Pin>,
    previous_clip: String,
    clip_sequence: Option<i64>,
    pending_note: Option<quick_notes::QuickNote>,
    hotkey_available: bool,
    bridge_available: bool,
    pin_placed: bool,
    verified_spaces: std::collections::HashSet<Uuid>,
    verified_admin: bool,
    pending_import: Option<vault_transfer::PendingImport>,
}

impl Inner {
    fn touch(&mut self) {
        self.expires =
            Some(SystemTime::now() + Duration::from_secs(self.settings.lock_minutes * 60));
    }

    fn lock(&mut self) {
        self.generation += 1;
        self.session = None;
        self.pending_note = None;
        self.verified_spaces.clear();
        self.verified_admin = false;
        self.pending_import = None;
        self.expires = None;
    }
}

struct Desktop {
    data: PathBuf,
    state: Mutex<Inner>,
}

impl Desktop {
    fn file(&self) -> PathBuf {
        self.data.join("vault.json")
    }
    fn view(&self, inner: &Inner) -> Value {
        let (spaces, entries, trash) = vault_management::view(inner);
        json!({
            "pinEnabled": vault::quick_unlock::enabled(&self.file()), "exists": self.file().exists(), "unlocked": inner.session.is_some(), "settings": inner.settings,
            "hotkeyAvailable": inner.hotkey_available, "bridgeAvailable": inner.bridge_available, "entries": entries,
            "spaces": spaces, "trash": trash, "trashVerified": inner.verified_admin,
            "appVersion": env!("CARGO_PKG_VERSION"), "dataDirectory": self.data,
            "backupFolder": inner.settings.backup_folder(&self.data),
            "backgroundImage": inner.background.as_ref().map(|background| &background.meta)
        })
    }

    fn settings(&self, inner: &mut Inner, updated: Settings) -> Result<()> {
        let bytes = serde_json::to_vec(&updated).map_err(|error| error.to_string())?;
        vault::write_atomic(&self.data.join("settings.json"), &bytes, false)?;
        inner.settings = updated;
        Ok(())
    }
}

fn from(window: &WebviewWindow, label: &str) -> Result<()> {
    if window.label() == label {
        Ok(())
    } else {
        Err("此操作不可用。".into())
    }
}

fn show_pins(app: &AppHandle) -> Result<()> {
    let window = app.get_webview_window("pins").ok_or("无法显示置顶便笺。")?;
    let desktop = app.state::<Desktop>();
    let place = {
        let mut inner = desktop.state.lock().unwrap();
        let place = !inner.pin_placed;
        inner.pin_placed = true;
        place
    };
    if place {
        if let Ok(Some(monitor)) = app
            .cursor_position()
            .and_then(|p| app.monitor_from_point(p.x, p.y))
        {
            let area = monitor.work_area();
            let scale = monitor.scale_factor();
            let x = area.position.x + area.size.width as i32 - (401.0 * scale) as i32;
            let y = area.position.y + (35.0 * scale) as i32;
            let _ = window.set_position(tauri::PhysicalPosition::new(x.max(area.position.x), y));
        }
    }
    pin_window::show(&window)
}

fn pin(app: &AppHandle, text: String) -> Result<()> {
    if text.trim().is_empty() {
        return Err("剪贴板里没有可置顶的文本。".into());
    }
    if text.chars().count() > 50_000 {
        return Err("一次可置顶最多 50,000 个字符。".into());
    }
    let desktop = app.state::<Desktop>();
    {
        let mut inner = desktop.state.lock().unwrap();
        inner.previous_clip = text.clone();
        pins::remember(&mut inner, text);
        pins::emit_board(app, &inner);
    }
    let _ = app.emit_to("pins", "show-active-pins", ());
    show_pins(app)
}

fn lock(app: &AppHandle) -> Result<()> {
    let desktop = app.state::<Desktop>();
    let mut inner = desktop.state.lock().unwrap();
    if let Err(error) = quick_notes::flush(&desktop.file(), &mut inner) {
        let _ = app.emit_to("main", "note-save-error", &error);
        return Err(error);
    }
    inner.lock();
    if let Some(window) = app.get_webview_window("pins") {
        let _ = pin_window::keyboard(&window, false);
    }
    pins::emit_board(app, &inner);
    let _ = app.emit_to("main", "vault-changed", desktop.view(&inner));
    drop(inner);
    launcher::dismiss(app);
    Ok(())
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn state(window: WebviewWindow, desktop: State<Desktop>) -> Result<Value> {
    from(&window, "main")?;
    Ok(desktop.view(&desktop.state.lock().unwrap()))
}

#[tauri::command]
fn vault_seconds_left(window: WebviewWindow, desktop: State<Desktop>) -> Result<u64> {
    from(&window, "main")?;
    let inner = desktop.state.lock().unwrap();
    Ok(inner
        .expires
        .and_then(|t| t.duration_since(SystemTime::now()).ok())
        .unwrap_or_default()
        .as_secs())
}

#[tauri::command]
fn create_pin(window: WebviewWindow, app: AppHandle, text: String) -> Result<()> {
    from(&window, "main")?;
    pin(&app, text)
}

#[tauri::command]
fn pin_clipboard(window: WebviewWindow, app: AppHandle) -> Result<()> {
    from(&window, "main")?;
    pin(&app, pins::read())
}

#[tauri::command]
fn open_pins(window: WebviewWindow, app: AppHandle) -> Result<()> {
    from(&window, "main")?;
    show_pins(&app)
}

#[tauri::command]
fn open_pin_vault(window: WebviewWindow, app: AppHandle) -> Result<()> {
    from(&window, "pins")?;
    pin_window::hide(&window)?;
    show_main(&app);
    app.emit_to("main", "open-pin-vault", ())
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn hide_pins(window: WebviewWindow) -> Result<()> {
    from(&window, "pins")?;
    pin_window::hide(&window)
}

#[tauri::command]
fn drag_pins(window: WebviewWindow) -> Result<()> {
    from(&window, "pins")?;
    pin_window::drag(&window)
}

#[tauri::command]
fn edit_pin_title(window: WebviewWindow, editing: bool) -> Result<()> {
    from(&window, "pins")?;
    pin_window::keyboard(&window, editing)
}

#[tauri::command]
fn auto_pin(window: WebviewWindow, desktop: State<Desktop>, enabled: bool) -> Result<Value> {
    from(&window, "main")?;
    let mut inner = desktop.state.lock().unwrap();
    let mut settings = inner.settings.clone();
    settings.auto_pin = enabled;
    if enabled {
        inner.clip_sequence = pins::sequence();
        inner.previous_clip = pins::read();
    }
    desktop.settings(&mut inner, settings)?;
    Ok(desktop.view(&inner))
}

#[tauri::command]
fn browser(window: WebviewWindow, desktop: State<Desktop>, enabled: bool) -> Result<Value> {
    from(&window, "main")?;
    let mut inner = desktop.state.lock().unwrap();
    if enabled {
        if !inner.bridge_available {
            return Err("本机连接未启动，请重启后重试。".into());
        }
        bridge::register(&desktop.data)?;
    }
    let mut settings = inner.settings.clone();
    settings.browser_enabled = enabled;
    desktop.settings(&mut inner, settings)?;
    Ok(desktop.view(&inner))
}

#[tauri::command]
fn extension_folder(window: WebviewWindow, app: AppHandle) -> Result<()> {
    from(&window, "main")?;
    let mut folder = app
        .path()
        .resource_dir()
        .map_err(|error| error.to_string())?
        .join("ChromeExtension");
    if cfg!(debug_assertions) && !folder.is_dir() {
        folder = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../ChromeExtension");
    }
    app.opener()
        .open_path(folder.to_string_lossy(), None::<&str>)
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn unlock(
    window: WebviewWindow,
    app: AppHandle,
    password: String,
    confirmation: String,
    mode: Option<String>,
    pin: Option<String>,
    repeat: Option<String>,
) -> Result<Value> {
    from(&window, "main")?;
    let desktop = app.state::<Desktop>();
    let file = desktop.file();
    let (generation, create) = {
        let mut inner = desktop.state.lock().unwrap();
        if inner.session.is_some() {
            return Ok(desktop.view(&inner));
        }
        if inner.busy {
            return Err("保险库正在处理，请稍后重试。".into());
        }
        let create = !file.exists();
        let confirmation = Zeroizing::new(confirmation);
        if create && password != *confirmation {
            return Err("两次输入的主密码不一致。".into());
        }
        inner.busy = true;
        (inner.generation, create)
    };
    let result = tauri::async_runtime::spawn_blocking(move || {
        vault::quick_unlock::access(
            &file,
            &Zeroizing::new(password),
            create,
            mode.as_deref().unwrap_or("master"),
            &Zeroizing::new(pin.unwrap_or_default()),
            &Zeroizing::new(repeat.unwrap_or_default()),
        )
    })
    .await
    .map_err(|error| error.to_string());
    let mut inner = desktop.state.lock().unwrap();
    inner.busy = false;
    let session = result??;
    if generation == inner.generation {
        inner.session = Some(session);
        inner.touch();
        pins::emit_board(&app, &inner);
    }
    Ok(desktop.view(&inner))
}

#[tauri::command]
fn lock_vault(window: WebviewWindow, app: AppHandle) -> Result<()> {
    from(&window, "main")?;
    lock(&app)
}

fn background(app: AppHandle) {
    thread::spawn(move || {
        let mut previous_tick = SystemTime::now();
        let mut cleanup = previous_tick;
        loop {
            thread::sleep(Duration::from_millis(420));
            let now = SystemTime::now();
            let resumed = now
                .duration_since(previous_tick)
                .is_ok_and(|delta| delta > Duration::from_secs(5));
            if resumed {
                let _ = app.emit_to("main", "workspace-resumed", ());
            }
            previous_tick = now;
            if resumed || now.duration_since(cleanup).is_ok_and(|d| d.as_secs() > 300) {
                screenshots::store::maintain(&app, false, false);
                cleanup = now;
                if resumed {
                    float_tools::recover_positions(&app);
                }
            }
            let desktop = app.state::<Desktop>();
            let (expired, auto) = {
                let inner = desktop.state.lock().unwrap();
                (
                    inner.session.is_some()
                        && (resumed || inner.expires.is_some_and(|expiry| expiry <= now)),
                    inner.settings.auto_pin,
                )
            };
            if expired {
                if lock(&app).is_err() {
                    // Never leave an expired vault open when storage fails.
                    let mut inner = desktop.state.lock().unwrap();
                    inner.lock();
                    pins::emit_board(&app, &inner);
                    let _ = app.emit_to("main", "vault-changed", desktop.view(&inner));
                    drop(inner);
                    launcher::dismiss(&app);
                }
            }
            if !auto {
                continue;
            }
            let main = app.clone();
            let _ = app.run_on_main_thread(move || {
                let desktop = main.state::<Desktop>();
                if let Some(sequence) = pins::sequence() {
                    let mut inner = desktop.state.lock().unwrap();
                    if inner.clip_sequence == Some(sequence) {
                        return;
                    }
                    inner.clip_sequence = Some(sequence);
                }
                let text = pins::read();
                {
                    let mut inner = desktop.state.lock().unwrap();
                    if !inner.settings.auto_pin || inner.previous_clip == text {
                        return;
                    }
                    inner.previous_clip = text.clone();
                }
                if !text.is_empty() {
                    let _ = pin(&main, text);
                }
            });
        }
    });
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            show_main(app)
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::Updates::default())
        .on_menu_event(|app, event| {
            if let Some((label, action)) = event.id().as_ref().split_once(':') {
                if label.starts_with(screenshots::FLOAT_PREFIX) {
                    if let Some(w) = app.get_webview_window(label) {
                        let _ = w.emit("float-command", action);
                    }
                }
            }
        })
        .manage(screenshots::Screenshots::default())
        .manage(screenshot_capture::Scrolling::default())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    if screenshot_settings::recording(app) {
                        return;
                    }
                    let capture = app
                        .state::<Desktop>()
                        .state
                        .lock()
                        .unwrap()
                        .settings
                        .capture
                        .clone();
                    if screenshot_capture::shortcut(&capture.shortcut).ok() == Some(*shortcut)
                        && !capture.conflicts.iter().any(|v| v == "region")
                    {
                        screenshot_capture::launch(app);
                    } else if let Some(i) =
                        capture.bindings.iter().enumerate().position(|(i, v)| {
                            !capture.conflicts.contains(&i.to_string())
                                && screenshot_capture::shortcut(v).ok() == Some(*shortcut)
                        })
                    {
                        match i {
                            0 => {
                                let _ = pin(app, pins::read());
                            }
                            4 => screenshot_capture::launch_mode(app, "pin-clipboard"),
                            5 => float_tools::group(app, "toggle"),
                            7 => launcher::toggle(app),
                            _ => screenshot_capture::launch_mode(
                                app,
                                ["", "smart", "scroll", "ocr", "", "", "repeat"][i],
                            ),
                        }
                    }
                })
                .build(),
        )
        .setup(|app| {
            let mut data = dirs::data_dir().ok_or("无法确定资料目录")?.join("WorkDove");
            if cfg!(debug_assertions) {
                if let Some(custom) = std::env::var_os("WORKDOVE_TEST_DIR") {
                    data = custom.into();
                }
            }
            let mut settings: Settings = fs::read(data.join("settings.json"))
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                .unwrap_or_default();
            settings.normalize();
            if settings.browser_enabled && bridge::register(&data).is_err() {
                settings.browser_enabled = false;
            }
            let initial = if settings.auto_pin {
                pins::read()
            } else {
                String::new()
            };
            let capture = &mut settings.capture;
            if !screenshot_capture::shortcut(&capture.shortcut)
                .is_ok_and(|key| app.global_shortcut().register(key).is_ok())
            {
                capture.conflicts.push("region".into());
            }
            for (i, v) in capture.bindings.iter().enumerate() {
                if !v.is_empty()
                    && !screenshot_capture::shortcut(v).is_ok_and(|key| {
                        !app.global_shortcut().is_registered(key)
                            && app.global_shortcut().register(key).is_ok()
                    })
                {
                    capture.conflicts.push(i.to_string());
                }
            }
            let hotkey_available =
                !capture.bindings[0].is_empty() && !capture.conflicts.iter().any(|v| v == "0");
            app.manage(Desktop {
                data: data.clone(),
                state: Mutex::new(Inner {
                    settings,
                    background: workspace_background::Background::load(&data),
                    previous_clip: initial,
                    hotkey_available,
                    ..Default::default()
                }),
            });
            screenshots::store::maintain(app.handle(), true, false);
            let handle = app.handle().clone();
            let result = bridge::start(data.join("bridge.json"), move |request| {
                let desktop = handle.state::<Desktop>();
                let mut inner = desktop.state.lock().unwrap();
                if !inner.settings.browser_enabled {
                    return json!({"error":"disabled"});
                }
                let Some(session) = &inner.session else {
                    return json!({"error":"locked"});
                };
                let response = request.reply(session.records.entries.iter().filter(|entry| {
                    session
                        .records
                        .spaces
                        .iter()
                        .any(|space| space.id == entry.space && !space.protected)
                }));
                if response.get("value").is_some() {
                    inner.touch();
                }
                response
            });
            app.state::<Desktop>()
                .state
                .lock()
                .unwrap()
                .bridge_available = result.is_ok();

            let open = MenuItem::with_id(app, "open", "打开 ROC Dove", true, None::<&str>)?;
            let pin_item = MenuItem::with_id(app, "pin", "置顶剪贴板", true, None::<&str>)?;
            let show_notes = MenuItem::with_id(app, "show-pins", "显示便笺", true, None::<&str>)?;
            let start_capture =
                MenuItem::with_id(app, "start-capture", "桌面截图", true, None::<&str>)?;
            let stop_capture =
                MenuItem::with_id(app, "stop-capture", "结束滚动截图", true, None::<&str>)?;
            let lock_item = MenuItem::with_id(app, "lock", "锁定保险库", true, None::<&str>)?;
            let exit = MenuItem::with_id(app, "quit", "退出 ROC Dove", true, None::<&str>)?;
            let smart = MenuItem::with_id(app, "smart", "智能窗口截图", true, None::<&str>)?;
            let repeat = MenuItem::with_id(app, "repeat", "重复上次选区", true, None::<&str>)?;
            let paste =
                MenuItem::with_id(app, "pin-clipboard", "剪贴板图片钉图", true, None::<&str>)?;
            let toggle = MenuItem::with_id(
                app,
                "toggle-floats",
                "隐藏 / 显示全部贴图",
                true,
                None::<&str>,
            )?;
            let restore =
                MenuItem::with_id(app, "restore-floats", "恢复贴图交互", true, None::<&str>)?;
            #[cfg(target_os = "macos")]
            let diagnose = MenuItem::with_id(app, "diagnose", "快速网络诊断", true, None::<&str>)?;
            #[cfg(target_os = "macos")]
            let repair = MenuItem::with_id(app, "repair", "轻度网络修复…", true, None::<&str>)?;
            let launch_panel =
                MenuItem::with_id(app, "launcher", "快速启动面板", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &open,
                    &launch_panel,
                    &pin_item,
                    &show_notes,
                    &start_capture,
                    &smart,
                    &repeat,
                    &stop_capture,
                    &paste,
                    &toggle,
                    &restore,
                    #[cfg(target_os = "macos")]
                    &diagnose,
                    #[cfg(target_os = "macos")]
                    &repair,
                    &lock_item,
                    &exit,
                ],
            )?;
            TrayIconBuilder::with_id("desktop")
                .icon(if cfg!(target_os = "macos") {
                    Image::from_bytes(include_bytes!("../icons/tray.png"))?
                } else {
                    Image::from_bytes(include_bytes!("../icons/icon.png"))?
                })
                .menu(&menu)
                .tooltip("ROC Dove")
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show_main(app),
                    "launcher" => launcher::toggle(app),
                    "pin" => {
                        let _ = pin(app, pins::read());
                    }
                    "show-pins" => {
                        let _ = show_pins(app);
                    }
                    "start-capture" => screenshot_capture::launch(app),
                    id @ ("smart" | "repeat" | "pin-clipboard") => {
                        screenshot_capture::launch_mode(app, id)
                    }
                    "toggle-floats" => float_tools::group(app, "toggle"),
                    "restore-floats" => float_tools::group(app, "restore"),
                    #[cfg(target_os = "macos")]
                    id @ ("diagnose" | "repair") => {
                        network_recovery::quick_action(app, id == "repair")
                    }
                    "stop-capture" => {
                        screenshot_capture::stop_scroll(app);
                    }
                    "lock" => {
                        if lock(app).is_err() {
                            show_main(app);
                        }
                    }
                    "quit" => {
                        if lock(app).is_ok() {
                            app.exit(0);
                        } else {
                            show_main(app);
                        }
                    }
                    _ => {}
                })
                .build(app)?;
            background(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "launcher" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                }
                if matches!(
                    event,
                    WindowEvent::Focused(false) | WindowEvent::CloseRequested { .. }
                ) {
                    launcher::dismiss(window.app_handle());
                }
                return;
            }
            if window.label() == screenshot_capture::OVERLAY {
                if matches!(event, WindowEvent::Destroyed) {
                    screenshot_capture::clear_overlay(window.app_handle());
                }
                return;
            }
            if window.label().starts_with(screenshots::FLOAT_PREFIX) {
                if matches!(event, WindowEvent::Destroyed) {
                    window
                        .state::<screenshots::Screenshots>()
                        .remove_float(window.label());
                }
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if window.label() == "main" {
                    if lock(window.app_handle()).is_err() {
                        return;
                    }
                    #[cfg(target_os = "macos")]
                    permissions::dismiss();
                }
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            state,
            launcher::note_from_ocr,
            screenshots::history::transform_shot,
            screenshots::history::output_composition,
            launcher::launcher_data,
            launcher::quick_utility,
            launcher::launcher_action,
            #[cfg(target_os = "macos")]
            permissions::permission_control,
            #[cfg(target_os = "macos")]
            permissions::tunnel_permission,
            #[cfg(target_os = "macos")]
            network_recovery::network_recovery,
            #[cfg(target_os = "macos")]
            network_recovery::check_service,
            #[cfg(target_os = "macos")]
            network_recovery::save_network_log,
            #[cfg(target_os = "macos")]
            network_recovery::stop_switch,
            quick_notes::stage_quick_note,
            quick_notes::list_quick_notes,
            quick_notes::note_trash,
            quick_notes::export_markdown,
            #[cfg(target_os = "macos")]
            network_recovery::network_context,
            quick_notes::reveal_quick_note,
            quick_notes::change_quick_note,
            updates::check_app_update,
            updates::install_app_update,
            updates::cancel_app_update,
            pins::pin_board,
            create_pin,
            vault_seconds_left,
            pins::discard_pin,
            screenshot_capture::capture_from_workspace,
            screenshots::history::edit_history,
            float_tools::manage_floats,
            screenshots::shot_history,
            screenshots::shot_history_action,
            #[cfg(target_os = "macos")]
            network_recovery::latency_sample,
            #[cfg(target_os = "macos")]
            network_recovery::client_states,
            pin_clipboard,
            open_pins,
            screenshots::read_screenshot_clipboard,
            screenshots::output_screenshot,
            screenshots::copy_edited_screenshot,
            screenshots::original_screenshot,
            screenshots::apply_screenshot,
            screenshots::recognize_screenshot,
            screenshots::copy_screenshot_text,
            screenshots::pin_screenshot,
            float_tools::float_tool,
            float_tools::copy_float_text,
            float_zoom::zoom_floating_screenshot,
            screenshots::floating_screenshot,
            screenshots::copy_floating_screenshot,
            screenshot_capture::close_desktop_screenshot,
            screenshot_capture::show_screenshot_overlay,
            screenshot_capture::screenshot_overlay_state,
            screenshot_settings::shortcut_recording,
            screenshot_settings::set_screenshot_preference,
            screenshot_settings::choose_screenshot_folder,
            screenshot_capture::begin_scroll_screenshot,
            screenshot_capture::crop_screenshot_region,
            screenshot_capture::list_screenshot_windows,
            screenshot_capture::smart_windows,
            screenshot_capture::capture_screenshot_windows,
            open_pin_vault,
            hide_pins,
            drag_pins,
            edit_pin_title,
            pins::remove_pin,
            pins::repin,
            pins::copy_pin,
            pins::save_pin_favorite,
            pins::copy_pin_favorite,
            pins::remove_pin_favorite,
            auto_pin,
            browser,
            extension_folder,
            unlock,
            lock_vault,
            preferences::set_preference,
            workspace_background::choose_workspace_background,
            workspace_background::get_workspace_background,
            workspace_background::clear_workspace_background,
            preferences::choose_backup_directory,
            preferences::open_settings_folder,
            preferences::create_backup,
            preferences::restore_backup,
            vault_management::vault_manage,
            vault_management::vault_verify,
            vault_management::vault_field,
            vault_transfer::vault_pick_import,
            vault_transfer::vault_cancel_import,
            vault_transfer::vault_import,
            vault_transfer::vault_export,
            vault_transfer::vault_copy_export_key
        ])
        .build(tauri::generate_context!())
        .expect("无法启动 ROC Dove")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested {
                api, code: None, ..
            } = event
            {
                if lock(app).is_err() {
                    api.prevent_exit();
                    show_main(app);
                }
            }
        });
}
