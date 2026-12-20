use crate::{
    screenshots::{float_for, Screenshots, FLOAT_PREFIX},
    vault::Result,
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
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

fn fit(w: &WebviewWindow, snap: bool) -> tauri::Result<()> {
    let Some(m) = w.current_monitor()?.or(w.primary_monitor()?) else {
        return Ok(());
    };
    let a = m.work_area();
    let p = w.outer_position()?;
    let size = w.outer_size()?;
    let edge = |value: i32, origin: i32, length: u32, extent: u32| {
        let far = origin + length.saturating_sub(extent) as i32;
        let tolerance = if snap {
            (10. * m.scale_factor()) as i32
        } else {
            0
        };
        if value <= origin + tolerance {
            origin
        } else if value >= far - tolerance {
            far
        } else {
            value
        }
    };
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
    let menu = Menu::new(w)?;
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
        if id.is_empty() {
            menu.append(&PredefinedMenuItem::separator(w)?)?;
        } else {
            menu.append(&MenuItem::with_id(
                w,
                format!("{}:{id}", w.label()),
                text,
                true,
                None::<&str>,
            )?)?;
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
        "top" => window.set_always_on_top(val > 0.),
        "through" => window.set_ignore_cursor_events(true),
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
