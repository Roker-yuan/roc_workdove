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
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Emitter;
static STOP: AtomicBool = AtomicBool::new(false);
#[tauri::command]
pub fn stop_switch(window: tauri::WebviewWindow) -> Result<(), String> {
    crate::from(&window, "main")?;
    STOP.store(true, Ordering::Release);
    Ok(())
}
static BUSY: Mutex<()> = Mutex::new(());

#[derive(serde::Serialize, Debug)]
pub struct Report {
    network: String,
    os: String,
    preview: Vec<String>,
    revision: Option<String>,
    status: &'static str,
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
    profile: Option<u8>,
    revision: Option<String>,
) -> Result<Report, String> {
    crate::from(&window, "main")?;
    let slot = profile.unwrap_or(0);
    if slot > 15 {
        return Err("场景编号无效。".into());
    }
    let file = desktop.data.join(if slot == 0 {
        "network-baseline-v1.json".to_owned()
    } else {
        format!("network-baseline-scene-{slot}.json")
    });
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = BUSY
            .try_lock()
            .map_err(|_| "网络急救箱正在运行。".to_string())?;
        STOP.store(false, Ordering::Release);
        if mode == Mode::Restore && (revision.is_none() || revision != baseline::revision(&file)) {
            return Err("网络配置已变化或无法确认，请重新诊断并确认后再恢复。".into());
        }
        if mode == Mode::Switch {
            let id = target_id(&target).ok_or("请选择支持的客户端。")?;
            if objc2_app_kit::NSWorkspace::sharedWorkspace()
                .URLForApplicationWithBundleIdentifier(&NSString::from_str(id))
                .is_none()
            {
                return Err("未找到目标客户端，原连接已保留。".to_string());
            }
        }
        if matches!(mode, Mode::Standard | Mode::Deep | Mode::Switch)
            && crate::permissions::automation_status() == 0
        {
            let _ = window.emit("permission-needed", "automation");
            return Err("请允许控制 Tunnelblick 或先手动退出它，再重新确认操作。".into());
        }
        Ok(execute(mode, flush, &target, &options, &file, |step| {
            let _ = window.emit("switch-step", step);
        }))
    })
    .await
    .map_err(|_| "网络检测中断，请重新检测。".to_string())?
}

#[tauri::command]
pub async fn network_context(window: tauri::WebviewWindow) -> Result<String, String> {
    crate::from(&window, "main")?;
    tauri::async_runtime::spawn_blocking(baseline::context)
        .await
        .map_err(|_| "无法检查网络变化。".into())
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

pub(super) fn tunnel_running() -> bool {
    running(TUNNEL)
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

fn execute(
    mode: Mode,
    flush: bool,
    target: &str,
    options: &[String],
    file: &Path,
    progress: impl Fn(u8),
) -> Report {
    let mut notes = vec![];
    let ready = if matches!(mode, Mode::Standard | Mode::Deep | Mode::Switch) {
        if mode == Mode::Switch {
            progress(2)
        }
        disconnect(&mut notes)
    } else {
        true
    };
    if mode == Mode::Restore {
        baseline::restore(file, options, &mut notes)
    }
    if mode == Mode::Switch {
        progress(3)
    }
    let (mut proxy, clear) = health::proxies(
        matches!(
            mode,
            Mode::Light | Mode::Standard | Mode::Deep | Mode::Switch
        ) && !personal_running()
            && !(mode == Mode::Switch && STOP.load(Ordering::Acquire)),
        &mut notes,
    );
    if mode == Mode::Switch {
        if STOP.load(Ordering::Acquire) {
            notes.push("已停止后续切换，之前的断开操作不会撤回。".into())
        } else {
            progress(4);
            switch(target, ready && clear, &mut notes);
        }
        progress(5);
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
    let status = classify(
        &system,
        &domestic,
        &proxy,
        &paths.join(" "),
        personal_count(&active),
    );
    let mut report = Report {
        network: baseline::context(),
        os: format!(
            "macOS {}",
            run("/usr/bin/sw_vers", &["-productVersion"])
                .unwrap_or_default()
                .trim()
        ),
        revision: None,
        preview: vec![],
        status,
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
    if !report.restore.is_empty() {
        report.revision = baseline::revision(file)
    }
    report
}
fn personal_count(active: &[&str]) -> usize {
    active
        .iter()
        .filter(|name| CLIENTS.iter().any(|(_, n)| name == &n))
        .count()
}
fn classify(
    system: &str,
    domestic: &str,
    proxy: &str,
    paths: &str,
    personal: usize,
) -> &'static str {
    let sites = [system, domestic]
        .iter()
        .filter(|s| s.contains("HTTP 2"))
        .count();
    if proxy.contains("拒绝连接") {
        return "error";
    }
    if sites == 0 {
        return if [system, domestic]
            .iter()
            .all(|v| v.is_empty() || v.contains("未知"))
        {
            "unknown"
        } else {
            "error"
        };
    }
    if sites < 2
        || personal > 1
        || proxy.contains("无法确认")
        || proxy.contains("未知")
        || paths.contains("未知")
    {
        return "warning";
    }
    if paths.contains("utun") {
        "tunnel"
    } else {
        "ok"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn health_is_independent_of_operation_messages() {
        assert_eq!(classify("HTTP 200", "HTTP 200", "", "utun3", 1), "tunnel");
        assert_eq!(classify("HTTP 200", "HTTP 200", "", "en0", 0), "ok");
        assert_eq!(
            classify("HTTP 200", "HTTP 200", "拒绝连接", "en0", 0),
            "error"
        );
        assert_eq!(classify("失败", "HTTP 200", "", "en0", 0), "warning");
        assert_eq!(classify("", "", "", "", 0), "unknown");
    }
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
        let report = execute(
            Mode::Check,
            true,
            "",
            &[],
            &dir.path().join("test.json"),
            |_| {},
        );
        println!("{report:?}");
        assert!(!report.link.is_empty() && !report.system.is_empty());
    }
}

#[tauri::command]
pub async fn save_network_log(
    window: tauri::WebviewWindow,
    text: String,
    summary: Option<String>,
) -> Result<bool, String> {
    crate::from(&window, "main")?;
    let json = text.starts_with('{')
        && serde_json::from_str::<serde_json::Value>(&text).is_ok_and(|v| v["records"].is_array());
    if summary.as_ref().is_some_and(|v| {
        !json || !v.starts_with("ROC Dove · 网络诊断") || v.len() > 8 * 1024 * 1024
    }) {
        return Err("诊断包内容无效".into());
    }
    let ext = if summary.is_some() {
        "zip"
    } else if json {
        "json"
    } else {
        "txt"
    };
    if text.len() > 8 * 1024 * 1024 || !(json || text.starts_with("ROC Dove · 网络诊断")) {
        return Err("报告内容无效。".into());
    }
    let selected = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("保存网络诊断报告")
        .set_file_name(format!("ROC-Dove-network-{}.{ext}", crate::vault::now()))
        .add_filter("诊断报告", &[ext])
        .blocking_save_file();
    let Some(selected) = selected else {
        return Ok(false);
    };
    let path = selected.into_path().map_err(|_| "无效的保存路径。")?;
    if path.extension().and_then(|v| v.to_str()) != Some(ext) {
        return Err("请保留报告文件扩展名。".into());
    }
    let bytes = if let Some(summary) = summary {
        diagnostic_zip(&text, &summary).map_err(|_| "生成诊断包失败")?
    } else {
        text.into_bytes()
    };
    std::fs::write(path, bytes).map_err(|_| "保存失败，请选择其他位置。")?;
    Ok(true)
}

#[tauri::command]
pub async fn latency_sample(
    window: tauri::WebviewWindow,
    probe: Option<String>,
) -> Result<Option<f64>, String> {
    crate::from(&window, "main")?;
    let target = match probe.as_deref() {
        Some("1.1.1.1") => "1.1.1.1",
        Some("119.29.29.29") => "119.29.29.29",
        _ => "223.5.5.5",
    };
    tauri::async_runtime::spawn_blocking(move || {
        let text = run(
            "/sbin/ping",
            &["-n", "-c", "1", "-W", "900", "-t", "2", target],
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

pub fn quick_action(app: &tauri::AppHandle, repair: bool) {
    use tauri::Manager;
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if repair&&!app.dialog().message("将检测网络，仅在个人代理已退出且本机代理连续拒绝连接时关闭对应的失效代理。请先保存工作，确认允许修改。").title("ROC Dove · 轻度网络修复").buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel).blocking_show(){return}
        let Ok(guard) = BUSY.try_lock() else {
            app.dialog().message("网络急救箱正在运行。").show(|_| {});
            return;
        };
        let data = app
            .state::<crate::Desktop>()
            .data
            .join("network-baseline-v1.json");
        let mut steps = vec![execute(Mode::Check, false, "", &[], &data, |_| {})];
        if repair {
            steps.push(execute(Mode::Light, false, "", &[], &data, |_| {}));
            std::thread::sleep(std::time::Duration::from_millis(1200));
            steps.push(execute(Mode::Check, false, "", &[], &data, |_| {}));
        }
        drop(guard);
        let _ = app.emit_to("main", "quick-network", &steps);
        if let Some(report) = steps.last() {
            app.dialog()
                .message(format!(
                    "系统访问  {}\n国内站点  {}\n代理  {}\n路由  {}\n\n详见网络急救箱的诊断历史。",
                    report.system, report.domestic, report.proxy, report.routes
                ))
                .title(if repair {
                    "ROC Dove · 修复后复测"
                } else {
                    "ROC Dove · 网络诊断"
                })
                .show(|_| {});
        }
    });
}

fn probe_url(raw: &str) -> Result<String, String> {
    let u = url::Url::parse(raw.trim()).map_err(|_| "请输入完整的 HTTPS 或 HTTP 地址")?;
    if !matches!(u.scheme(), "http" | "https")
        || u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
        || raw.len() > 512
    {
        return Err("仅支持不带账号、查询参数和片段的 HTTP 或 HTTPS 地址。".into());
    }
    Ok(u.to_string())
}
#[tauri::command]
pub async fn check_service(
    window: tauri::WebviewWindow,
    address: String,
    validate: bool,
) -> Result<String, String> {
    crate::from(&window, "main")?;
    let url = probe_url(&address)?;
    if validate {
        return Ok(url);
    }
    tauri::async_runtime::spawn_blocking(move || health::system_web(&url))
        .await
        .map_err(|_| "检测服务失败".into())
}

fn diagnostic_zip(text: &str, summary: &str) -> std::io::Result<Vec<u8>> {
    use std::io::{Cursor, Write};
    let mut z = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, body) in [("timeline.json", text), ("diagnostics.txt", summary)] {
        z.start_file(
            name,
            zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored),
        )?;
        z.write_all(body.as_bytes())?;
    }
    Ok(z.finish()?.into_inner())
}

#[cfg(test)]
mod quick_tests {
    #[test]
    fn rejects_sensitive_addresses() {
        for u in [
            "file:///tmp/file",
            "https://user:secret@example.org",
            "https://example.org/?key=abc",
            "https://example.org/#token",
        ] {
            assert!(super::probe_url(u).is_err());
        }
        assert!(super::probe_url("https://portal.example.org:8443/health").is_ok());
    }
    #[test]
    fn bundle_contains_plain_summary_and_timeline() {
        let data = super::diagnostic_zip("{}", "sample").unwrap();
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(data)).unwrap();
        assert_eq!(archive.len(), 2);
        assert_eq!(archive.by_name("timeline.json").unwrap().size(), 2);
        assert_eq!(archive.by_name("diagnostics.txt").unwrap().size(), 6);
    }
}
