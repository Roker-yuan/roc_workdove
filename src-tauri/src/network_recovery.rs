mod baseline;
mod diagnostics;
mod health;
use objc2_app_kit::NSRunningApplication;
use objc2_foundation::NSString;
use std::path::Path;
use std::{
    process::{Command, Stdio},
    sync::Mutex,
    thread::sleep,
    time::{Duration, Instant},
};
use tauri_plugin_dialog::DialogExt;

const CLIENTS: [(&str, &str); 3] = [
    ("com.example.nice", "NICE 网络"),
    ("com.tag.lab", "TAG"),
    ("com.tag.lab.v2", "TAGv2"),
];
const TUNNEL: &str = "net.tunnelblick.tunnelblick";
const NETWORK: &str = "/usr/sbin/networksetup";
static BUSY: Mutex<()> = Mutex::new(());

#[derive(serde::Serialize, Debug)]
pub struct Report {
    clients: String,
    link: String,
    gateway: String,
    system: String,
    domestic: String,
    comparison: Vec<(String, String, String)>,
    diff: Vec<String>,
    restore: Vec<String>,
    baseline: Option<u64>,
    proxy: String,
    routes: String,
    web: String,
    notes: Vec<String>,
    diagnostics: Vec<String>,
}

#[derive(serde::Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Check,
    Save,
    Light,
    Standard,
    Deep,
    Restore,
    Switch,
}

#[tauri::command]
pub async fn network_recovery(
    window: tauri::WebviewWindow,
    desktop: tauri::State<'_, crate::Desktop>,
    mode: Mode,
    target: String,
    options: Vec<String>,
    flush: bool,
) -> Result<Report, String> {
    crate::from(&window, "main")?;
    let file = desktop.data.join("network-baseline-v1.json");
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = BUSY
            .try_lock()
            .map_err(|_| "网络急救箱正在运行。".to_string())?;
        if mode == Mode::Switch {
            let id = target_id(&target).ok_or("请选择支持的客户端。")?;
            if objc2_app_kit::NSWorkspace::sharedWorkspace()
                .URLForApplicationWithBundleIdentifier(&NSString::from_str(id))
                .is_none()
            {
                return Err("未找到目标客户端，原连接已保留。".to_string());
            }
        }
        Ok(execute(mode, flush, &target, &options, &file))
    })
    .await
    .map_err(|_| "网络检测中断，请重新检测。".to_string())?
}

fn run(path: &str, args: &[&str]) -> Option<String> {
    run_output(path, args, false)
}

fn run_output(path: &str, args: &[&str], keep_error: bool) -> Option<String> {
    use std::io::Read;
    let mut child = Command::new(path)
        .args(args)
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    // Drain concurrently so a large routing table cannot fill the pipe.
    let stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout.take(4 * 1024 * 1024).read_to_end(&mut bytes).ok()?;
        Some(String::from_utf8_lossy(&bytes).into_owned())
    });
    let start = Instant::now();
    let timeout = Duration::from_secs(if path == "/usr/bin/osascript" { 90 } else { 9 });
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() || keep_error => return reader.join().ok()?,
            Ok(None) if start.elapsed() < timeout => sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

fn running(id: &str) -> bool {
    !NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(id))
        .is_empty()
}

fn target_id(target: &str) -> Option<&'static str> {
    match target {
        "Tunnelblick" => Some(TUNNEL),
        "TrustAgent" => Some("com.legendsec.trustagentlauncher"),
        _ => CLIENTS
            .iter()
            .find(|(_, name)| *name == target)
            .map(|(id, _)| *id),
    }
}

fn personal_running() -> bool {
    CLIENTS.iter().any(|(id, _)| running(id))
}

fn disconnect(notes: &mut Vec<String>) -> bool {
    let mut confirmed = true;
    if running(TUNNEL) {
        let result = run(
            "/usr/bin/osascript",
            &[
                "-e",
                r#"tell application id "net.tunnelblick.tunnelblick" to disconnect all"#,
            ],
        );
        match result.and_then(|s| s.trim().parse::<u32>().ok()) {
            Some(0) => notes.push("Tunnelblick 没有需要断开的连接。".into()),
            Some(n) => notes.push(format!("已请求 Tunnelblick 断开 {n} 个连接。")),
            None => {
                confirmed = false;
                notes.push("无法确认 Tunnelblick 已断开，请在客户端检查。".into())
            }
        }
    }
    for (id, _) in CLIENTS {
        for app in
            NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(id))
                .iter()
        {
            app.terminate();
        }
    }
    for _ in 0..20 {
        if !CLIENTS.iter().any(|(id, _)| running(id)) {
            break;
        }
        sleep(Duration::from_millis(500));
    }
    sleep(Duration::from_secs(2));
    confirmed && !personal_running()
}

fn switch(target: &str, ready: bool, notes: &mut Vec<String>) {
    let Some(id) = target_id(target) else { return };
    if !ready
        || ["1.1.1.1", "223.5.5.5"].iter().any(|ip| {
            let dev = health::route(ip);
            !dev.starts_with("en") && !dev.starts_with("bridge")
        })
    {
        notes.push(
            "原客户端、代理或隧道可能仍在工作，已暂停切换。请检查 TrustAgent 和原 VPN 的连接状态。"
                .into(),
        );
        return;
    }
    if run("/usr/bin/open", &["-b", id]).is_none() {
        notes.push(format!("无法打开 {target}，请确认已安装。"));
    } else {
        notes.push(format!(
            "已请求打开 {target}。请在客户端完成登录或选线，连接后重新诊断。"
        ));
        sleep(Duration::from_secs(2));
    }
}

fn execute(mode: Mode, flush: bool, target: &str, options: &[String], file: &Path) -> Report {
    let mut notes = vec![];
    let ready = if matches!(mode, Mode::Standard | Mode::Deep | Mode::Switch) {
        disconnect(&mut notes)
    } else {
        true
    };
    if mode == Mode::Restore {
        baseline::restore(file, options, &mut notes)
    }
    let (mut proxy, clear) = health::proxies(
        matches!(
            mode,
            Mode::Light | Mode::Standard | Mode::Deep | Mode::Switch
        ) && !personal_running(),
        &mut notes,
    );
    if mode == Mode::Switch {
        switch(target, ready && clear, &mut notes);
    }
    if mode == Mode::Deep {
        health::reconnect(&mut notes)
    }
    if matches!(mode, Mode::Switch | Mode::Deep) {
        proxy = health::proxies(false, &mut notes).0
    }
    let mut active: Vec<_> = CLIENTS
        .iter()
        .filter(|(id, _)| running(id))
        .map(|(_, name)| *name)
        .collect();
    if matches!(mode, Mode::Standard | Mode::Deep) && !active.is_empty() {
        notes.push("仍有个人代理客户端运行，请确认退出提示后重新检测。".into())
    }
    if running(TUNNEL) {
        active.push("Tunnelblick")
    }
    if running("com.legendsec.trustagentlauncher") {
        active.push("TrustAgent")
    }
    if matches!(mode, Mode::Standard | Mode::Deep | Mode::Light) && flush {
        let ok=run("/usr/bin/osascript",&["-e",r#"do shell script "/usr/bin/dscacheutil -flushcache && /usr/bin/killall -HUP mDNSResponder" with administrator privileges"#]).is_some();
        notes.push(
            if ok {
                "已刷新 DNS 缓存。"
            } else {
                "DNS 缓存刷新未完成或已取消。"
            }
            .into(),
        );
    }
    let paths = ["1.1.1.1", "223.5.5.5"].map(|ip| format!("{ip} → {}", health::route(ip)));
    if paths.iter().any(|s| s.contains("→ utun")) {
        notes.push(
            "抽查的公网流量经过隧道。若希望直连，请检查 TUN 开关和 TrustAgent 连接状态。".into(),
        );
    }
    let (mut diagnostics, (web, timing), system, domestic) = std::thread::scope(|scope| {
        let direct = scope.spawn(diagnostics::web);
        let apple = scope.spawn(|| health::system_web("https://www.apple.com.cn/"));
        let domestic = scope.spawn(|| health::system_web("https://www.baidu.com/"));
        let mut diagnostics = diagnostics::snapshot();
        let services = run(NETWORK, &["-listnetworkserviceorder"])
            .map(|s| {
                s.lines()
                    .filter(|l| l.starts_with('(') && !l.starts_with("(Hardware"))
                    .count()
                    .to_string()
            })
            .unwrap_or_else(|| "未知".into());
        diagnostics.push(format!("网络服务：{services} 项"));
        (
            diagnostics,
            direct.join().unwrap_or_default(),
            apple.join().unwrap_or_default(),
            domestic.join().unwrap_or_default(),
        )
    });
    diagnostics.push(timing);
    if !web.contains("HTTP 2") && !system.contains("HTTP 2") && !domestic.contains("HTTP 2") {
        notes.push("多个网站测试未通过，请检查 Wi-Fi、网关、DNS 和 VPN 连接。".into());
    }
    if proxy.contains("拒绝连接") {
        notes.push("检测到失效本机代理。退出对应客户端后可尝试轻度修复。".into())
    }
    if web.contains("HTTP 2") && !system.contains("HTTP 2") {
        notes.push("绕过代理时可达，系统请求异常。请检查系统代理、PAC 和网络过滤器。".into())
    }
    if web.contains("解析失败") {
        notes.push("域名解析失败，请检查 DNS 配置或刷新缓存。".into())
    }
    if active
        .iter()
        .filter(|name| CLIENTS.iter().any(|(_, n)| name == &n))
        .count()
        > 1
    {
        notes.push("多个个人代理客户端同步运行，请确认是否需要同时开启。".into())
    }
    let mut report = Report {
        clients: if active.is_empty() {
            "均未运行".into()
        } else {
            active.join("、")
        },
        proxy,
        routes: paths.join(" · "),
        web,
        diagnostics,
        notes,
        link: health::link(),
        gateway: health::gateway(),
        system,
        domestic,
        comparison: vec![],
        diff: vec![],
        restore: vec![],
        baseline: None,
    };
    baseline::compare(file, mode == Mode::Save, &mut report);
    report
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn known_clients_only() {
        assert_eq!(target_id("Tunnelblick"), Some(TUNNEL));
        assert_eq!(target_id("TAGv2"), Some("com.tag.lab.v2"));
        assert!(target_id("/tmp/unknown.app").is_none());
    }
    #[test]
    #[ignore = "Live read-only macOS network check"]
    fn live_check() {
        let dir = tempfile::tempdir().unwrap();
        let report = execute(Mode::Check, true, "", &[], &dir.path().join("test.json"));
        println!("{report:?}");
        assert!(!report.link.is_empty() && !report.system.is_empty());
    }
}

#[tauri::command]
pub async fn save_network_log(window: tauri::WebviewWindow, text: String) -> Result<bool, String> {
    crate::from(&window, "main")?;
    if text.len() > 1024 * 1024 || !text.starts_with("ROC Dove · 网络诊断") {
        return Err("报告内容无效。".into());
    }
    let selected = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("保存网络诊断报告")
        .set_file_name(format!("ROC-Dove-network-{}.txt", crate::vault::now()))
        .add_filter("文本文件", &["txt"])
        .blocking_save_file();
    let Some(selected) = selected else {
        return Ok(false);
    };
    let path = selected.into_path().map_err(|_| "无效的保存路径。")?;
    if path.extension().and_then(|v| v.to_str()) != Some("txt") {
        return Err("请选择 .txt 文本文件。".into());
    }
    std::fs::write(path, text).map_err(|_| "保存失败，请选择其他位置。")?;
    Ok(true)
}

#[tauri::command]
pub async fn latency_sample(window: tauri::WebviewWindow) -> Result<Option<f64>, String> {
    crate::from(&window, "main")?;
    tauri::async_runtime::spawn_blocking(|| {
        let text = run(
            "/sbin/ping",
            &["-n", "-c", "1", "-W", "900", "-t", "2", "223.5.5.5"],
        )?;
        text.split("time=")
            .nth(1)?
            .split_whitespace()
            .next()?
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite() && *v >= 0.)
    })
    .await
    .map_err(|_| "延迟采样失败。".into())
}

#[tauri::command]
pub fn client_states(
    window: tauri::WebviewWindow,
) -> Result<Vec<(&'static str, bool, bool)>, String> {
    crate::from(&window, "main")?;
    let workspace = objc2_app_kit::NSWorkspace::sharedWorkspace();
    Ok(["NICE 网络", "TAG", "TAGv2", "Tunnelblick", "TrustAgent"]
        .into_iter()
        .filter_map(|name| {
            let id = target_id(name)?;
            Some((
                name,
                workspace
                    .URLForApplicationWithBundleIdentifier(&NSString::from_str(id))
                    .is_some(),
                running(id),
            ))
        })
        .collect())
}
