use crate::{from, vault::Result};
use std::ffi::c_void;
use tauri::{Manager, WebviewWindow};

extern "C" {
    fn roc_permission(action: i32, parent: *mut c_void) -> i32;
    fn roc_automation() -> i32;
    fn roc_screen_allowed() -> bool;
}

pub fn needs_screen(mode: Option<&str>) -> bool {
    !mode.is_some_and(|m| m == "clipboard" || m.starts_with("float:") || m.starts_with("edit:"))
}

pub fn screen_allowed() -> bool {
    unsafe { roc_screen_allowed() }
}

// Only query a running target from a worker. Do not send an Apple event.
pub fn automation_status() -> i32 {
    if !super::network_recovery::tunnel_running() {
        return 3;
    }
    unsafe { roc_automation() }
}

#[tauri::command]
pub async fn tunnel_permission(window: WebviewWindow) -> Result<i32> {
    from(&window, "main")?;
    tauri::async_runtime::spawn_blocking(automation_status)
        .await
        .map_err(|_| "无法读取自动化权限".into())
}

#[tauri::command]
pub async fn permission_control(
    window: WebviewWindow,
    action: String,
) -> Result<serde_json::Value> {
    from(&window, "main")?;
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    let parent = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = tx.try_send(on_main(parent, &action));
        })
        .map_err(|e| e.to_string())?;
    rx.recv().await.ok_or("权限窗口已关闭")?
}

pub fn dismiss() {
    unsafe {
        roc_permission(4, std::ptr::null_mut());
    }
}

fn on_main(window: WebviewWindow, action: &str) -> Result<serde_json::Value> {
    let parent = window.ns_window().map_err(|e| e.to_string())?;
    let native = |code| unsafe { roc_permission(code, parent) };
    let code = match action {
        "status" => {
            return Ok(serde_json::json!({
                "screen": i32::from(screen_allowed()), "access": native(10),
                "notification": native(11), "guide": native(12)
            }))
        }
        "screen" => 0,
        "access" => 1,
        "automation" => 2,
        "notification" => 3,
        "dismiss" => 4,
        "restart" => {
            crate::lock(window.app_handle())?;
            window.app_handle().request_restart();
            return Ok(serde_json::Value::Null);
        }
        _ => return Err("未知权限操作".into()),
    };
    if native(code) == 0 {
        return Err(
            "请从「应用程序」启动 ROC Dove，或手动打开系统设置中的「隐私与安全性」。".into(),
        );
    }
    Ok(serde_json::Value::Null)
}

#[cfg(test)]
mod tests {
    #[test]
    fn local_edits_skip_screen_consent() {
        for mode in ["edit:abc", "clipboard", "float:screenshot-float-example"] {
            assert!(!super::needs_screen(Some(mode)));
        }
        for mode in [
            "region",
            "window",
            "full",
            "ocr",
            "scroll",
            "hot:smart",
            "repeat",
        ] {
            assert!(super::needs_screen(Some(mode)));
        }
        assert!(super::needs_screen(None));
    }
}
