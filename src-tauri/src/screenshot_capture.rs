use crate::{
    from,
    screenshots::{commit, desktop_preview, stitch, Preview, Screenshots, MAX_PIXELS},
    vault::Result,
};
use image::{imageops, RgbaImage};
use serde::{Deserialize, Serialize};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use xcap::{Monitor, Window};

#[derive(Default)]
pub struct Scrolling {
    stop: AtomicBool,
    active: AtomicBool,
    snapshot: Mutex<Option<(u32, RgbaImage)>>,
    opening: AtomicBool,
    workspace_mode: Mutex<Option<String>>,
    previous: Mutex<Option<Selection>>,
    restore: AtomicBool,
    return_focus: Mutex<Option<Foreground>>,
}

pub const OVERLAY: &str = "screenshot-overlay";

#[cfg(target_os = "macos")]
struct Foreground(objc2::rc::Retained<objc2_app_kit::NSRunningApplication>);

#[cfg(target_os = "macos")]
impl Foreground {
    fn current() -> Option<Self> {
        use objc2_app_kit::{NSRunningApplication, NSWorkspace};
        let front = NSWorkspace::sharedWorkspace().frontmostApplication()?;
        (front != NSRunningApplication::currentApplication()).then_some(Self(front))
    }

    fn restore(self) {
        use objc2::{runtime::NSObjectProtocol, sel, MainThreadMarker};
        use objc2_app_kit::{NSApplication, NSApplicationActivationOptions, NSRunningApplication};
        let options = NSApplicationActivationOptions::empty();
        let current = NSRunningApplication::currentApplication();
        if let Some(main_thread) = MainThreadMarker::new() {
            let app = NSApplication::sharedApplication(main_thread);
            if app.respondsToSelector(sel!(yieldActivationToApplication:)) {
                app.yieldActivationToApplication(&self.0);
                if self.0.activateFromApplication_options(&current, options) {
                    return;
                }
            }
        }
        self.0.activateWithOptions(options);
    }
}

#[cfg(target_os = "windows")]
struct Foreground(isize);

#[cfg(target_os = "windows")]
impl Foreground {
    fn current() -> Option<Self> {
        use windows::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, GetWindowThreadProcessId,
        };
        unsafe {
            let window = GetForegroundWindow();
            let mut process = 0;
            if window.0.is_null()
                || GetWindowThreadProcessId(window, Some(&mut process)) == 0
                || process == std::process::id()
            {
                return None;
            }
            Some(Self(window.0 as isize))
        }
    }

    fn restore(self) {
        use windows::Win32::{
            Foundation::HWND,
            UI::WindowsAndMessaging::{IsWindow, SetForegroundWindow},
        };
        let window = HWND(self.0 as _);
        unsafe {
            if IsWindow(Some(window)).as_bool() {
                let _ = SetForegroundWindow(window);
            }
        }
    }
}

pub fn shortcut(key: &str) -> Result<tauri_plugin_global_shortcut::Shortcut> {
    key.parse().map_err(|_| "请选择有效的截图快捷键。".into())
}

#[tauri::command]
pub async fn capture_from_workspace(
    window: WebviewWindow,
    mode: String,
    id: Option<uuid::Uuid>,
) -> Result<()> {
    from(&window, "main")?;
    if mode == "edit" {
        return open_overlay(
            window.app_handle(),
            Some(format!("edit:{}", id.ok_or("请选择截图。")?)),
        )
        .await;
    }
    if !matches!(
        mode.as_str(),
        "region" | "scroll" | "ocr" | "window" | "full" | "clipboard" | "smart" | "repeat"
    ) {
        return Err("未知截图模式。".into());
    }
    open_overlay(window.app_handle(), Some(mode)).await
}

pub async fn open_overlay(app: &AppHandle, mode: Option<String>) -> Result<()> {
    if stop_scroll(app) {
        return Ok(());
    }
    let state = app.state::<Scrolling>();
    if app.get_webview_window(OVERLAY).is_some() || state.opening.swap(true, Ordering::AcqRel) {
        return if mode.is_some() {
            Err("已有截图任务，请先结束。".into())
        } else {
            Ok(())
        };
    }
    #[cfg(target_os = "macos")]
    if crate::permissions::needs_screen(mode.as_deref()) && !crate::permissions::screen_allowed() {
        state.opening.store(false, Ordering::Release);
        crate::show_main(app);
        return app
            .emit_to(
                "main",
                "permission-needed",
                mode.as_deref()
                    .unwrap_or("region")
                    .trim_start_matches("hot:"),
            )
            .map_err(|_| "请在设置中开启屏幕录制权限。".into());
    }
    if let Some(mode) = mode {
        let external = mode.starts_with("hot:") || mode.starts_with("float:");
        *state.workspace_mode.lock().unwrap() = Some(mode.trim_start_matches("hot:").to_string());
        if !external {
            if let Some(main) = app.get_webview_window("main") {
                if main.is_visible().unwrap_or(false) {
                    if main.hide().is_err() {
                        state.workspace_mode.lock().unwrap().take();
                        state.opening.store(false, Ordering::Release);
                        return Err("无法隐藏主窗口。".into());
                    }
                    state.restore.store(true, Ordering::Release);
                    let _ = tauri::async_runtime::spawn_blocking(|| {
                        std::thread::sleep(Duration::from_millis(180))
                    })
                    .await;
                }
            }
        }
    }
    crate::capture_hud::hide(app);
    let result = prepare_overlay(app).await;
    if result.is_err() {
        restore_workspace(app);
        state.snapshot.lock().unwrap().take();
    }
    state.opening.store(false, Ordering::Release);
    result
}

async fn prepare_overlay(app: &AppHandle) -> Result<()> {
    let display = app
        .cursor_position()
        .ok()
        .and_then(|cursor| app.monitor_from_point(cursor.x, cursor.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
        .ok_or("找不到显示器。")?;
    let position = *display.position();
    let size = *display.size();
    let scale = display.scale_factor();
    let app_for_capture = app.clone();
    let mode = app
        .state::<Scrolling>()
        .workspace_mode
        .lock()
        .unwrap()
        .clone();
    let editing = mode
        .as_deref()
        .is_some_and(|m| m.starts_with("edit:") || m.starts_with("float:") || m == "clipboard");
    #[cfg(target_os = "macos")]
    let pointer = crate::capture_hud::pointer_screen(app).await;
    #[cfg(not(target_os = "macos"))]
    let pointer = 0u32;
    let snapshot = tauri::async_runtime::spawn_blocking(move || {
        if editing{return Ok(true)}
        #[cfg(target_os = "macos")]
        if !crate::permissions::screen_allowed() {
            return Err("请在 macOS「系统设置 → 隐私与安全性 → 屏幕与系统音频录制」中允许 ROC Dove，再重试截图。".to_string());
        }
        let monitors = Monitor::all().map_err(|_| "无法读取显示器。")?;
        let same_display = |monitor: &&Monitor| {
            let expected = if cfg!(target_os = "macos") { scale } else { 1.0 };
            let (Ok(x), Ok(y), Ok(width), Ok(height)) = (monitor.x(), monitor.y(), monitor.width(), monitor.height()) else { return false; };
            let near = |a: f64, b: f64| (a - b).abs() < 4.0;
            near(f64::from(width) * expected, f64::from(size.width)) &&
                near(f64::from(height) * expected, f64::from(size.height)) &&
                (near(f64::from(x) * expected, f64::from(position.x)) || near(f64::from(x), f64::from(position.x))) &&
                (near(f64::from(y) * expected, f64::from(position.y)) || near(f64::from(y), f64::from(position.y)))
        };
        // If display coordinates differ across graphics APIs, keep capture and overlay on the primary display.
        let matching = monitors.iter().find(|entry|pointer!=0 && entry.id().ok()==Some(pointer)).or_else(||monitors.iter().find(same_display));
        let monitor = matching.or_else(|| monitors.iter().find(|entry| entry.is_primary().unwrap_or(false)))
            .ok_or("找不到显示器。")?;
        let id = monitor.id().map_err(|_| "无法识别显示器。")?;
        let picture = monitor.capture_image().map_err(|_| "无法读取屏幕，请检查截图权限。")?;
        *app_for_capture.state::<Scrolling>().snapshot.lock().unwrap() = Some((id, picture));
        Ok::<bool, String>(matching.is_some())
    }).await.map_err(|_| "无法准备桌面截图。")??;
    let target = if snapshot {
        display
    } else {
        app.primary_monitor()
            .ok()
            .flatten()
            .ok_or("找不到主显示器。")?
    };
    let overlay = WebviewWindowBuilder::new(app, OVERLAY, WebviewUrl::App("index.html".into()))
        .title("ROC Dove · 桌面截图")
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .resizable(false)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .visible_on_all_workspaces(true)
        .accept_first_mouse(true)
        .build()
        .map_err(|_| "无法打开截图覆盖层。")?;
    let positioned = (|| -> tauri::Result<()> {
        overlay.set_position(*target.position())?;
        overlay.set_size(*target.size())
    })();
    #[cfg(target_os = "macos")]
    {
        let display = app
            .state::<Scrolling>()
            .snapshot
            .lock()
            .unwrap()
            .as_ref()
            .map(|item| item.0)
            .unwrap_or(pointer);
        crate::capture_hud::locate(&overlay, display, -1);
    }
    if positioned.is_err() {
        let _ = overlay.destroy();
        return Err("无法显示截图覆盖层。".into());
    }
    Ok(())
}

#[tauri::command]
pub fn show_screenshot_overlay(window: WebviewWindow) -> Result<()> {
    from(&window, OVERLAY)?;
    show_overlay(&window)
}

fn show_overlay(window: &WebviewWindow) -> Result<()> {
    if let Some(target) = Foreground::current() {
        *window.state::<Scrolling>().return_focus.lock().unwrap() = Some(target);
    }
    window
        .show()
        .and_then(|_| window.set_focus())
        .map_err(|_| "无法显示截图覆盖层。".into())
}

pub fn launch(app: &AppHandle) {
    launch_mode(app, "region")
}
pub fn launch_mode(app: &AppHandle, mode: &str) {
    let mode = mode.to_string();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result = match mode.as_str() {
            "pin-clipboard" => crate::screenshots::pin_clipboard_image(app.clone()).await,
            "region" => open_overlay(&app, None).await,
            _ => open_overlay(&app, Some(format!("hot:{mode}"))).await,
        };
        if let Err(error) = result {
            app.dialog()
                .message(error)
                .title("ROC Dove · 桌面截图")
                .show(|_| {});
        }
    });
}

#[tauri::command]
pub async fn close_desktop_screenshot(window: WebviewWindow) -> Result<()> {
    from(&window, OVERLAY)?;
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    let overlay = window.clone();
    window
        .run_on_main_thread(move || {
            let target = overlay
                .state::<Scrolling>()
                .return_focus
                .lock()
                .unwrap()
                .take();
            if let Some(target) = target.filter(|_| overlay.is_focused().unwrap_or(false)) {
                target.restore();
            }
            let _ = sender.try_send(overlay.destroy());
        })
        .map_err(|_| "无法关闭截图。")?;
    receiver
        .recv()
        .await
        .ok_or("无法关闭截图。")?
        .map_err(|_| "无法关闭截图。".into())
}

fn restore_workspace(app: &AppHandle) {
    let state = app.state::<Scrolling>();
    state.workspace_mode.lock().unwrap().take();
    if state.restore.swap(false, Ordering::AcqRel) {
        crate::show_main(app);
    }
}

pub fn clear_overlay(app: &AppHandle) {
    restore_workspace(app);
    stop_scroll(app);
    app.state::<Scrolling>().snapshot.lock().unwrap().take();
    app.state::<Scrolling>().return_focus.lock().unwrap().take();
    app.state::<Screenshots>().clear();
}

pub fn stop_scroll(app: &AppHandle) -> bool {
    let state = app.state::<Scrolling>();
    if state.active.load(Ordering::Acquire) {
        state.stop.store(true, Ordering::Release);
        true
    } else {
        false
    }
}

#[derive(Serialize)]
pub struct ScreenPreview {
    mode: Option<String>,
    monitor: u32,
    preview: Preview,
    shortcut: String,
    after: String,
    previous: Option<Selection>,
}

#[tauri::command]
pub async fn screenshot_overlay_state(window: WebviewWindow) -> Result<ScreenPreview> {
    from(&window, OVERLAY)?;
    let app = window.app_handle().clone();
    let settings = app
        .state::<crate::Desktop>()
        .state
        .lock()
        .unwrap()
        .settings
        .capture
        .clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Scrolling>();
        let mode = state.workspace_mode.lock().unwrap().clone();
        if let Some(label) = mode.as_deref().and_then(|v| v.strip_prefix("float:")) {
            let preview = app.state::<Screenshots>().edit_float(label)?;
            return Ok(ScreenPreview {
                mode: Some("edit".into()),
                monitor: 0,
                preview,
                shortcut: settings.shortcut,
                after: "edit".into(),
                previous: None,
            });
        }
        if let Some(raw) = mode.as_deref().and_then(|v| v.strip_prefix("edit:")) {
            let preview = app
                .state::<Screenshots>()
                .open_history(raw.parse().map_err(|_| "无效截图编号。")?)?;
            return Ok(ScreenPreview {
                mode: Some("edit".into()),
                monitor: 0,
                preview,
                shortcut: settings.shortcut,
                after: "edit".into(),
                previous: None,
            });
        }
        if mode.as_deref() == Some("clipboard") {
            return Ok(ScreenPreview {
                mode,
                monitor: 0,
                preview: desktop_preview(&RgbaImage::new(1, 1))?,
                shortcut: settings.shortcut,
                after: "edit".into(),
                previous: None,
            });
        }
        let snapshot = state.snapshot.lock().unwrap();
        let (id, image) = snapshot.as_ref().ok_or("桌面截图已关闭。")?;
        let previous = state
            .previous
            .lock()
            .unwrap()
            .clone()
            .filter(|v| v.monitor == *id);
        Ok(ScreenPreview {
            mode,
            monitor: *id,
            preview: desktop_preview(image)?,
            after: settings.after_capture,
            previous,
            shortcut: settings.shortcut,
        })
    })
    .await
    .map_err(|_| "无法读取桌面截图。")?
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Selection {
    monitor: u32,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
}

impl Selection {
    fn region(&self, width: u32, height: u32) -> Result<[u32; 4]> {
        if [self.left, self.top, self.right, self.bottom]
            .into_iter()
            .any(|value| !value.is_finite() || !(0.0..=1.0).contains(&value))
        {
            return Err("选区必须在显示器范围内。".into());
        }
        let x = (self.left * f64::from(width)).round() as u32;
        let y = (self.top * f64::from(height)).round() as u32;
        let w = ((self.right * f64::from(width)).round() as u32).saturating_sub(x);
        let h = ((self.bottom * f64::from(height)).round() as u32).saturating_sub(y);
        if w == 0 || h == 0 {
            return Err("请框选截图范围。".into());
        }
        Ok([x, y, w, h])
    }
}

#[tauri::command]
pub async fn begin_scroll_screenshot(
    window: WebviewWindow,
    app: AppHandle,
    selection: Selection,
) -> Result<()> {
    from(&window, OVERLAY)?;
    let state = app.state::<Scrolling>();
    if state
        .active
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("已有滚动截图正在采集。".into());
    }
    state.stop.store(false, Ordering::Release);
    if window.hide().is_err() {
        state.active.store(false, Ordering::Release);
        return Err("无法隐藏截图窗口。".into());
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let worker = handle.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            let controls = worker.state::<Scrolling>();
            let screenshots = worker.state::<Screenshots>();
            let _busy = screenshots.start()?;
            let monitor = Monitor::all()
                .map_err(|_| "无法读取显示器。")?
                .into_iter()
                .find(|monitor| monitor.id().ok() == Some(selection.monitor))
                .ok_or("选中的显示器已断开。")?;
            let width = monitor.width().map_err(|_| "无法读取显示器宽度。")?;
            let height = monitor.height().map_err(|_| "无法读取显示器高度。")?;
            let [x, y, w, h] = selection.region(width, height)?;
            if w < 32 || h < 64 {
                return Err("请框选更大的滚动区域。".into());
            }
            let read = || {
                monitor
                    .capture_region(x, y, w, h)
                    .map_err(|_| "无法读取滚动区域，请检查截图权限。")
            };
            std::thread::sleep(Duration::from_millis(500));
            let mut last = read()?;
            let mut joined = last.clone();
            let started = Instant::now();
            let mut frames = 1;
            let mut skipped = false;
            let mut rejected = 0usize;
            let show = |image: &RgbaImage, count: usize, miss: bool| {
                #[cfg(target_os = "macos")]
                if let Some(tray) = worker.tray_by_id("desktop") {
                    let _ = tray.set_title(Some(format!(
                        "{}{}",
                        count,
                        if miss { " !" } else { " 帧" }
                    )));
                }
                let k = f64::min(252. / image.width() as f64, 300. / image.height() as f64);
                let thumb = imageops::resize(
                    image,
                    (image.width() as f64 * k).max(1.) as u32,
                    (image.height() as f64 * k).max(1.) as u32,
                    imageops::FilterType::Nearest,
                );
                if let Ok(bytes) = crate::screenshots::encode(&thumb) {
                    crate::capture_hud::display(
                        &worker,
                        bytes,
                        selection.monitor,
                        [
                            selection.left,
                            selection.top,
                            selection.right,
                            selection.bottom,
                        ],
                        count,
                        miss,
                    );
                }
            };
            show(&joined, frames, false);
            while !controls.stop.load(Ordering::Acquire)
                && started.elapsed() < Duration::from_secs(120)
            {
                std::thread::sleep(Duration::from_millis(220));
                if controls.stop.load(Ordering::Acquire) {
                    break;
                }
                let next = match read() {
                    Ok(next) => next,
                    Err(_) => {
                        skipped = true;
                        break;
                    }
                };
                if last == next {
                    continue;
                }
                match stitch(&joined, &last, &next) {
                    Ok(result) => {
                        joined = result;
                        last = next;
                        frames += 1;
                        skipped = false;
                    }
                    Err(_) => {
                        rejected += 1;
                        if !skipped {
                            show(&joined, frames, true)
                        }
                        skipped = true;
                        continue;
                    }
                }
                show(&joined, frames, false);
            }
            let result = crate::screenshots::commit_long(&screenshots, joined, frames)?;
            Ok::<_, String>((result, skipped, frames, rejected))
        })
        .await;
        crate::capture_hud::hide(&handle);
        #[cfg(target_os = "macos")]
        if let Some(tray) = handle.tray_by_id("desktop") {
            let _ = tray.set_title(None::<&str>);
        }
        handle
            .state::<Scrolling>()
            .active
            .store(false, Ordering::Release);
        let Some(overlay) = handle.get_webview_window(OVERLAY) else {
            handle.state::<Screenshots>().clear();
            return;
        };
        let _ = show_overlay(&overlay);
        match result {
            Ok(Ok((image, skipped, frames, rejected))) => {
                let _ = handle.emit_to(OVERLAY, "screenshot-ready", &image);
                if skipped {
                    let _ = handle.emit_to(
                        OVERLAY,
                        "screenshot-error",
                        format!("已保留 {frames} 帧，末段未完成。跳过 {rejected} 帧未对齐画面，请减慢滚动速度后重试。"),
                    );
                }
            }
            Ok(Err(message)) => {
                let _ = handle.emit_to(OVERLAY, "screenshot-error", message);
            }
            Err(_) => {
                let _ = handle.emit_to(OVERLAY, "screenshot-error", "滚动截图中断。");
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn crop_screenshot_region(
    window: WebviewWindow,
    app: AppHandle,
    selection: Selection,
) -> Result<Preview> {
    from(&window, OVERLAY)?;
    let state = app.state::<Screenshots>();
    let _busy = state.start()?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let capture = handle.state::<Scrolling>();
        let snapshot = capture.snapshot.lock().unwrap();
        let (monitor, image) = snapshot.as_ref().ok_or("请重新获取屏幕预览。")?;
        if *monitor != selection.monitor {
            return Err("显示器已变更，请重新选择。".into());
        }
        let [x, y, width, height] = selection.region(image.width(), image.height())?;
        let frame = imageops::crop_imm(image, x, y, width, height).to_image();
        let result = commit(&handle.state::<Screenshots>(), frame, false)?;
        *capture.previous.lock().unwrap() = Some(selection);
        Ok(result)
    })
    .await
    .map_err(|_| "无法截取选区。")?
}

#[derive(Serialize)]
pub struct WindowChoice {
    id: u32,
    app: String,
    title: String,
}

fn available_windows() -> Result<Vec<Window>> {
    let windows = Window::all().map_err(|_| "无法读取系统窗口。")?;
    Ok(windows
        .into_iter()
        .filter(|window| {
            window.pid().ok() != Some(std::process::id())
                && !window.is_minimized().unwrap_or(true)
                && window.title().is_ok_and(|title| !title.trim().is_empty())
        })
        .take(100)
        .collect())
}

#[tauri::command]
pub async fn list_screenshot_windows(window: WebviewWindow) -> Result<Vec<WindowChoice>> {
    from(&window, OVERLAY)?;
    tauri::async_runtime::spawn_blocking(|| {
        Ok(available_windows()?
            .iter()
            .filter_map(|window| {
                Some(WindowChoice {
                    id: window.id().ok()?,
                    app: window.app_name().unwrap_or_default(),
                    title: window.title().ok()?,
                })
            })
            .collect())
    })
    .await
    .map_err(|_| "无法读取系统窗口。")?
}

#[tauri::command]
pub async fn capture_screenshot_windows(
    window: WebviewWindow,
    app: AppHandle,
    ids: Vec<u32>,
) -> Result<Preview> {
    from(&window, OVERLAY)?;
    if ids.is_empty() || ids.len() > 8 {
        return Err("请选择 1 至 8 个窗口。".into());
    }
    let state = app.state::<Screenshots>();
    let _busy = state.start()?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let windows = available_windows()?;
        let mut images = Vec::new();
        let mut width = 0;
        let mut height = 0u32;
        for id in ids {
            let source = windows
                .iter()
                .find(|item| item.id().ok() == Some(id))
                .ok_or("选中的窗口已关闭。")?;
            let image = source
                .capture_image()
                .map_err(|_| "无法截取选中的窗口，请检查截图权限。")?;
            width = width.max(image.width());
            height = height
                .checked_add(image.height())
                .ok_or("窗口合图尺寸过大。")?;
            if u64::from(width) * u64::from(height) > MAX_PIXELS {
                return Err("窗口合图尺寸过大，请减少所选窗口。".into());
            }
            images.push(image);
        }
        let mut joined = RgbaImage::new(width, height);
        let mut offset = 0;
        for image in images {
            imageops::replace(&mut joined, &image, 0, offset);
            offset += i64::from(image.height());
        }
        commit(&handle.state::<Screenshots>(), joined, false)
    })
    .await
    .map_err(|_| "窗口截图时发生错误。")?
}

#[tauri::command]
pub async fn smart_windows(window: WebviewWindow, monitor: u32) -> Result<Vec<[f64; 4]>> {
    from(&window, OVERLAY)?;
    tauri::async_runtime::spawn_blocking(move || {
        let screen = Monitor::all()
            .map_err(|_| "显示器不可用")?
            .into_iter()
            .find(|m| m.id().ok() == Some(monitor))
            .ok_or("显示器已断开")?;
        let (x, y, w, h) = (
            screen.x().unwrap_or(0) as f64,
            screen.y().unwrap_or(0) as f64,
            screen.width().unwrap_or(1) as f64,
            screen.height().unwrap_or(1) as f64,
        );
        Ok(available_windows()?
            .into_iter()
            .filter_map(|win| {
                let l = win.x().ok()? as f64 - x;
                let t = win.y().ok()? as f64 - y;
                let r = (l + win.width().ok()? as f64).min(w);
                let b = (t + win.height().ok()? as f64).min(h);
                let left = l.max(0.);
                let top = t.max(0.);
                (r - left >= 32. && b - top >= 24.).then_some([left / w, top / h, r / w, b / h])
            })
            .collect())
    })
    .await
    .map_err(|_| "无法读取窗口位置")?
}
