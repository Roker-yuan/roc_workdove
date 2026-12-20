use crate::{
    screenshots::{float_for, Screenshots, FLOAT_PREFIX},
    vault::Result,
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    AppHandle, Emitter, Manager, WebviewWindow,
};

fn floats(app: &AppHandle) -> Vec<WebviewWindow> {
    app.webview_windows()
        .into_values()
        .filter(|w| w.label().starts_with(FLOAT_PREFIX))
        .collect()
}
pub fn group(app: &AppHandle, action: &str) {
    let windows = floats(app);
    let hide = action == "hide"
        || (action == "toggle" && windows.iter().any(|w| w.is_visible().unwrap_or(false)));
    for w in windows {
        if action == "closeAll" {
            let _ = w.destroy();
        } else if hide {
            let _ = w.hide();
        } else {
            let _ = w.set_ignore_cursor_events(false);
            let _ = w.show();
            let _ = w.emit("float-command", "restored");
            let _ = fit(&w, false);
        }
    }
}

// Leave a window spanning two screens alone until the pointer is released.
fn dragging() -> bool {
    #[cfg(target_os = "macos")]
    {
        return objc2_app_kit::NSEvent::pressedMouseButtons() & 1 != 0;
    }
    #[cfg(target_os = "windows")]
    {
        return unsafe { windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState(1) < 0 };
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        false
    }
}

fn snap_axis(value: i32, origin: i32, length: u32, extent: u32, tolerance: i32) -> i32 {
    let far = origin.saturating_add_unsigned(length.saturating_sub(extent));
    let pos = value.clamp(origin, far);
    let left = pos.abs_diff(origin);
    let right = pos.abs_diff(far);
    if left.min(right) > tolerance as u32 {
        pos
    } else if left <= right {
        origin
    } else {
        far
    }
}

#[test]
fn snap_respects_negative_displays_and_nearest_edge() {
    assert_eq!(snap_axis(-1910, -1920, 1920, 550, 10), -1920);
    assert_eq!(snap_axis(-600, -1920, 1920, 550, 10), -600);
    assert_eq!(snap_axis(-555, -1920, 1920, 550, 10), -550);
    assert_eq!(snap_axis(9, 0, 1000, 990, 10), 10);
    assert_eq!(snap_axis(45, 0, 1000, 1040, 10), 0);
}

fn fit(w: &WebviewWindow, snap: bool) -> tauri::Result<()> {
    let Some(m) = w.current_monitor()?.or(w.primary_monitor()?) else {
        return Ok(());
    };
    let a = m.work_area();
    let p = w.outer_position()?;
    let size = w.outer_size()?;
    let tolerance = if snap {
        (10. * m.scale_factor()).round() as i32
    } else {
        0
    };
    let edge = |value, origin, length, extent| snap_axis(value, origin, length, extent, tolerance);
    let next = tauri::PhysicalPosition::new(
        edge(p.x, a.position.x, a.size.width, size.width),
        edge(p.y, a.position.y, a.size.height, size.height),
    );
    if next != p {
        w.set_position(next)?;
    }
    Ok(())
}
fn opacity(w: &WebviewWindow, value: f64) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    w.with_webview(move |v| {
        let native = unsafe { &*v.ns_window().cast::<objc2_app_kit::NSWindow>() };
        native.setAlphaValue(value);
    })?;
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::WindowsAndMessaging::*;
        let handle = w.hwnd()?;
        unsafe {
            let flags = GetWindowLongW(handle, GWL_EXSTYLE);
            SetWindowLongW(handle, GWL_EXSTYLE, flags | WS_EX_LAYERED.0 as i32);
            SetLayeredWindowAttributes(
                handle,
                Default::default(),
                (255. * value).round() as u8,
                LWA_ALPHA,
            )
            .map_err(|e| tauri::Error::Io(std::io::Error::other(e.to_string())))?;
        }
    }
    Ok(())
}
fn popup(w: &WebviewWindow, locked: bool, top: bool) -> tauri::Result<()> {
    let hidden = w
        .state::<crate::Desktop>()
        .state
        .lock()
        .unwrap()
        .settings
        .capture
        .hidden_menu
        .clone();
    let menu = Menu::new(w)?;
    let display = Submenu::new(w, "大小与外观", true)?;
    let mut inside_display = false;
    for (id, text) in [
        ("copy", "复制图片     ⌘/Ctrl C"),
        ("save", "保存图片     ⌘/Ctrl S"),
        ("edit", "编辑标注     ⌘/Ctrl E"),
        ("ocr", "提取文字     ⌘/Ctrl T"),
        ("", ""),
        ("actual", "原始大小     1"),
        ("reset", "适应大小     0"),
        ("rotate", "顺时针旋转 90°"),
        #[cfg(target_os = "macos")]
        ("corners", "切换圆角 / 直角"),
        ("alpha", "透明度     100 / 75 / 50 / 25%"),
        ("", ""),
        (
            "top",
            if top {
                "✓ 始终置顶"
            } else {
                "始终置顶"
            },
        ),
        (
            "lock",
            if locked {
                "✓ 锁定位置"
            } else {
                "锁定位置"
            },
        ),
        ("through", "鼠标穿透 · 从托盘恢复"),
        ("", ""),
        ("hide", "隐藏所有贴图"),
        ("closeAll", "关闭所有贴图…"),
        ("close", "关闭当前贴图     Esc"),
    ] {
        if id == "actual" {
            inside_display = true;
        }
        if inside_display && id.is_empty() {
            menu.append(&display)?;
            inside_display = false;
        }
        if hidden.iter().any(|key| key == id) {
            continue;
        }
        if id.is_empty() {
            menu.append(&PredefinedMenuItem::separator(w)?)?;
        } else {
            let item =
                MenuItem::with_id(w, format!("{}:{id}", w.label()), text, true, None::<&str>)?;
            if inside_display {
                display.append(&item)?;
            } else {
                menu.append(&item)?;
            }
        }
    }
    w.popup_menu(&menu)
}

#[tauri::command]
pub async fn float_tool(
    window: WebviewWindow,
    action: String,
    value: Option<f64>,
    locked: Option<bool>,
) -> Result<Option<String>> {
    let app = window.app_handle();
    if action == "toggle" || action == "restore" || action == "closeAll" || action == "hide" {
        if window.label() != "main" && !window.label().starts_with(FLOAT_PREFIX) {
            return Err("不可用".into());
        }
        group(app, &action);
        return Ok(None);
    }
    if action == "clipboard" && window.label() == "main" {
        crate::screenshots::pin_clipboard_image(app.clone()).await?;
        return Ok(None);
    }
    let state = app.state::<Screenshots>();
    let image = float_for(&window, &state)?;
    let val = value.unwrap_or(1.);
    match action.as_str() {
        #[cfg(target_os = "macos")]
        "corners" => window.with_webview(move |v| {
            extern "C" {
                fn roc_pin_corners(window: *mut std::ffi::c_void, rounded: i32);
            }
            unsafe { roc_pin_corners(v.ns_window(), i32::from(val > 0.)) }
        }),
        "alpha" => opacity(&window, val.clamp(0.2, 1.)),
        "position-lock" => {
            let mut locks = state.locked_floats.lock().unwrap();
            if val > 0. {
                locks.insert(window.label().to_owned());
            } else {
                locks.remove(window.label());
            }
            return Ok(None);
        }
        "top" => window.set_always_on_top(val > 0.),
        "through" => window.set_ignore_cursor_events(true),
        "snap" if dragging() => return Ok(Some("dragging".into())),
        "snap" => fit(&window, true),
        "menu" => popup(&window, locked.unwrap_or(false), val > 0.),
        "edit" => {
            crate::screenshot_capture::open_overlay(app, Some(format!("float:{}", window.label())))
                .await?;
            return Ok(None);
        }
        "ocr" => {
            return tauri::async_runtime::spawn_blocking(move || {
                crate::screenshot_ocr::recognize(&crate::screenshots::encode(&image)?).map(Some)
            })
            .await
            .map_err(|_| "识别失败")?
        }
        "rotate" => {
            let rotated = tauri::async_runtime::spawn_blocking(move || {
                image::imageops::rotate90(image.as_ref())
            })
            .await
            .map_err(|_| "旋转失败")?;
            state.replace_float(window.label(), rotated)?;
            return Ok(None);
        }
        _ => return Err("无效贴图操作".into()),
    }
    .map_err(|e| e.to_string())?;
    Ok(None)
}

#[tauri::command]
pub fn copy_float_text(window: WebviewWindow, text: String) -> Result<()> {
    float_for(&window, &window.state::<Screenshots>())?;
    crate::pins::copy(text)
}

pub fn recover_positions(app: &AppHandle) {
    for w in floats(app) {
        let _ = fit(&w, false);
    }
}

#[tauri::command]
pub async fn manage_floats(
    window: WebviewWindow,
    app: AppHandle,
    action: String,
    label: Option<String>,
) -> Result<Vec<serde_json::Value>> {
    crate::from(&window, "main")?;
    let mut windows = floats(&app);
    windows.sort_by_key(|w| w.label().to_owned());
    let locks = app
        .state::<Screenshots>()
        .locked_floats
        .lock()
        .unwrap()
        .clone();
    match action.as_str() {
        "list" => {}
        "show" | "hide" | "close" => {
            let target = windows
                .iter()
                .find(|w| Some(w.label()) == label.as_deref())
                .ok_or("贴图已经关闭")?;
            match action.as_str() {
                "show" => {
                    target
                        .set_ignore_cursor_events(false)
                        .map_err(|e| e.to_string())?;
                    target.show().map_err(|e| e.to_string())?;
                    let _ = fit(target, false);
                    let _ = target.set_focus();
                    let _ = target.emit("float-command", "restored");
                }
                "hide" => target.hide().map_err(|e| e.to_string())?,
                _ => target.destroy().map_err(|e| e.to_string())?,
            }
        }
        "tile" if !windows.is_empty() => {
            let targets: Vec<_> = windows
                .iter()
                .filter(|w| !locks.contains(w.label()) && w.is_visible().unwrap_or(false))
                .collect();
            if targets.is_empty() {
                return Err("没有可平铺的贴图，请先显示或解锁贴图。".into());
            }
            let m = window
                .current_monitor()
                .map_err(|e| e.to_string())?
                .ok_or("找不到显示器")?;
            let area = m.work_area();
            let cols = (targets.len() as f64).sqrt().ceil() as u32;
            let rows = (targets.len() as u32).div_ceil(cols);
            let cell = [area.size.width / cols, area.size.height / rows];
            for (i, w) in targets.into_iter().enumerate() {
                let image = float_for(w, &app.state::<Screenshots>())?;
                let base = crate::float_zoom::initial(image.width(), image.height());
                let z = (cell[0] as f64 / base[0]).min(cell[1] as f64 / base[1]) / m.scale_factor();
                let zoom = (z * 0.94).clamp(0.1, 1.0);
                let pos = |i: u32, s: u32, b: f64| {
                    (i * s) as i32 + ((s as f64 - b * zoom * m.scale_factor()) / 2.).round() as i32
                };
                w.set_position(tauri::PhysicalPosition::new(
                    area.position.x + pos(i as u32 % cols, cell[0], base[0]),
                    area.position.y + pos(i as u32 / cols, cell[1], base[1]),
                ))
                .map_err(|e| e.to_string())?;
                w.emit("float-command", format!("tile:{zoom}"))
                    .map_err(|e| e.to_string())?;
            }
        }
        "tile" => {}
        _ => return Err("未知贴图操作".into()),
    }
    let mut items = Vec::new();
    for w in windows {
        if action == "close" && Some(w.label()) == label.as_deref() {
            continue;
        }
        if let Ok(image) = float_for(&w, &app.state::<Screenshots>()) {
            items.push(serde_json::json!({"label":w.label(),"width":image.width(),"height":image.height(),
                "locked":locks.contains(w.label()),"visible":w.is_visible().unwrap_or(false),"url":crate::screenshots::thumbnail(&image)?}));
        }
    }
    Ok(items)
}
