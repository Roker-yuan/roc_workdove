use crate::{from, screenshot_capture, show_main, vault::Result, Desktop};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

pub fn dismiss(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("launcher") {
        let _ = window.emit("launcher-dismiss", ());
        let _ = window.hide();
    }
}

pub fn toggle(app: &AppHandle) {
    if app
        .get_webview_window(screenshot_capture::OVERLAY)
        .is_some()
    {
        return;
    }
    let Some(panel) = app.get_webview_window("launcher") else {
        return;
    };
    if panel.is_visible().unwrap_or(false) {
        dismiss(app);
        return;
    }
    if let Ok(Some(screen)) = panel
        .cursor_position()
        .and_then(|p| panel.monitor_from_point(p.x, p.y))
    {
        let a = screen.work_area();
        let scale = screen.scale_factor();
        let width = (660.0 * scale).round().min(a.size.width as f64) as u32;
        let height = (452.0 * scale).round().min(a.size.height as f64) as u32;
        let _ = panel.set_size(tauri::PhysicalSize::new(width, height));
        let _ = panel.set_position(tauri::PhysicalPosition::new(
            a.position.x + ((a.size.width - width) / 2) as i32,
            a.position.y + ((a.size.height - height) / 3) as i32,
        ));
    }
    let _ = panel.show();
    let _ = panel.set_focus();
    let _ = panel.emit("launcher-open", ());
}

#[tauri::command]
pub fn launcher_data(window: WebviewWindow, private: bool) -> Result<serde_json::Value> {
    from(&window, "launcher")?;
    let desktop = window.state::<Desktop>();
    let inner = desktop.state.lock().unwrap();
    let unlocked = inner.session.is_some() && !private;
    let pins = if unlocked {
        inner.recent_pins.iter().map(|n|serde_json::json!({"id":n.id,"text":n.text.chars().take(240).collect::<String>()})).collect::<Vec<_>>()
    } else {
        vec![]
    };
    Ok(
        serde_json::json!({"unlocked":unlocked,"pins":pins,"appearance":inner.settings.appearance,"shortcut":inner.settings.capture.shortcut}),
    )
}

#[tauri::command]
pub async fn launcher_action(window: WebviewWindow, action: String) -> Result<()> {
    from(&window, "launcher")?;
    let app = window.app_handle();
    dismiss(app);
    match action.as_str() {
        "" => return Ok(()),
        "capture" => {
            screenshot_capture::launch(app);
            return Ok(());
        }
        "capture-window" | "capture-scroll" | "capture-full" | "capture-ocr"
        | "capture-clipboard" => {
            screenshot_capture::launch_mode(app, &action[8..]);
            return Ok(());
        }
        "float-toggle" => {
            crate::float_tools::group(app, "toggle");
            return Ok(());
        }
        "float-clipboard" => {
            screenshot_capture::launch_mode(app, "pin-clipboard");
            return Ok(());
        }
        "vpn-switch" | "newnote" | "newpin" | "home" | "notes" | "pins" | "vault"
        | "screenshots" | "network" | "settings" => {}
        _ => {
            let (kind, raw) = action.split_once(':').ok_or("未知操作")?;
            let id = uuid::Uuid::parse_str(raw).map_err(|_| "无效记录")?;
            let desktop = app.state::<Desktop>();
            let inner = desktop.state.lock().unwrap();
            if inner.session.is_none() {
                return Err("保险库已锁定".into());
            }
            if kind == "copy" {
                let text = inner
                    .recent_pins
                    .iter()
                    .find(|p| p.id == id)
                    .ok_or("便签已移除")?
                    .text
                    .clone();
                drop(inner);
                return crate::pins::copy(text);
            }
            if kind != "note" {
                return Err("未知操作".into());
            }
        }
    }
    show_main(app);
    app.emit_to("main", "launcher-action", action)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn note_from_ocr(window: WebviewWindow, app: AppHandle, text: String) -> Result<()> {
    if window.label() != screenshot_capture::OVERLAY
        && !window.label().starts_with(crate::screenshots::FLOAT_PREFIX)
    {
        return Err("不可用".into());
    }
    if text.trim().is_empty() || text.chars().count() > 50_000 {
        return Err("请选择 1 至 50,000 个字符。".into());
    }
    app.emit_to("main", "ocr-note", text)
        .map_err(|e| e.to_string())?;
    show_main(&app);
    Ok(())
}

#[tauri::command]
pub fn quick_utility(window: WebviewWindow, kind: String, text: String) -> Result<String> {
    if window.label() != "main" && window.label() != "launcher" {
        return Err("不可用".into());
    }
    match kind.as_str() {
        "pin" => crate::pin(window.app_handle(), text)?,
        "copy"
            if text.len() <= 64
                && (text.parse::<std::net::Ipv4Addr>().is_ok()
                    || text.parse::<f64>().is_ok_and(f64::is_finite)) =>
        {
            crate::pins::copy(text)?
        }
        "ip" => {
            // UDP connect selects a source interface without sending any packet.
            let address = || -> std::io::Result<_> {
                let socket = std::net::UdpSocket::bind("0.0.0.0:0")?;
                socket.connect("192.0.2.1:9")?;
                Ok(socket.local_addr()?.ip().to_string())
            };
            return address().map_err(|_| "无法读取本机 IPv4 地址".into());
        }
        _ => return Err("无效快捷操作".into()),
    }
    Ok(String::new())
}
