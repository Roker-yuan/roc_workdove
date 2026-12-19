use super::{diagnostics::interface, run, NETWORK};
use serde::{Deserialize, Serialize};
use std::{
    io::ErrorKind,
    net::{IpAddr, SocketAddr, TcpStream},
    thread::sleep,
    time::Duration,
};

pub const KINDS: [(&str, &str); 3] = [
    ("web", "HTTP"),
    ("secureweb", "HTTPS"),
    ("socksfirewall", "SOCKS"),
];

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct Proxy {
    pub enabled: bool,
    pub local: Option<SocketAddr>,
}
fn field<'a>(s: &'a str, key: &str) -> Option<&'a str> {
    s.lines().find_map(|l| l.strip_prefix(key)).map(str::trim)
}
fn parse(s: &str) -> Option<Proxy> {
    let enabled = match field(s, "Enabled:")? {
        "Yes" => true,
        "No" => false,
        _ => return None,
    };
    let local = (|| {
        if field(s, "Authenticated Proxy Enabled:")? != "0" {
            return None;
        }
        let ip: IpAddr = match field(s, "Server:")? {
            "127.0.0.1" => "127.0.0.1".parse().ok()?,
            "::1" | "[::1]" => "::1".parse().ok()?,
            _ => return None,
        };
        let port = field(s, "Port:")?.parse::<u16>().ok().filter(|n| *n != 0)?;
        Some(SocketAddr::new(ip, port))
    })();
    Some(Proxy { enabled, local })
}
pub fn read(kind: &str) -> Option<Proxy> {
    parse(&run(NETWORK, &[&format!("-get{kind}proxy"), &service()?])?)
}
fn connection(addr: SocketAddr) -> Result<(), ErrorKind> {
    TcpStream::connect_timeout(&addr, Duration::from_millis(400))
        .map(|_| ())
        .map_err(|e| e.kind())
}
fn owner(port: u16) -> String {
    let text = run(
        "/usr/sbin/lsof",
        &[
            "-nP",
            "-a",
            &format!("-iTCP:{port}"),
            "-sTCP:LISTEN",
            "-Fpc",
        ],
    )
    .unwrap_or_default();
    let mut name = text.to_ascii_lowercase();
    if let Some(pid) = text
        .lines()
        .filter_map(|line| line.strip_prefix('p')?.parse::<u32>().ok())
        .next()
    {
        if let Some(path) = run("/bin/ps", &["-p", &pid.to_string(), "-o", "comm="]) {
            name.push_str(&path.to_lowercase());
        }
    }
    if name.contains("/com.example.nice/") {
        return "NICE 网络".into();
    }
    let label =
        if name.contains("mihomotag") || name.contains("mihomo-tag") || name.contains("tagv2") {
            "TAG 系列"
        } else if name.contains("mihomo") {
            "Mihomo"
        } else if name.contains("nice网络") {
            "NICE"
        } else {
            "归属未确认"
        };
    label.into()
}
pub fn toggle(kind: &str, on: bool) -> bool {
    let Some(service) = service() else {
        return false;
    };
    run(
        NETWORK,
        &[
            &format!("-set{kind}proxystate"),
            &service,
            if on { "on" } else { "off" },
        ],
    )
    .is_some()
        && read(kind).is_some_and(|p| p.enabled == on)
}
pub fn proxies(clean: bool, notes: &mut Vec<String>) -> (String, bool) {
    let mut states = vec![];
    for (kind, name) in KINDS {
        let Some(proxy) = read(kind) else {
            states.push(format!("{name} 未知"));
            continue;
        };
        if !proxy.enabled {
            continue;
        }
        let Some(addr) = proxy.local else {
            states.push(format!("{name} 已开启（外部或认证）"));
            continue;
        };
        let status = match connection(addr) {
            Ok(()) => format!("监听中 · {}", owner(addr.port())),
            Err(ErrorKind::ConnectionRefused) => {
                if clean {
                    sleep(Duration::from_millis(350));
                    if read(kind).as_ref() == Some(&proxy)
                        && connection(addr) == Err(ErrorKind::ConnectionRefused)
                        && !super::personal_running()
                    {
                        if toggle(kind, false) {
                            notes.push(format!(
                                "已关闭失效的 {name} 本机代理（端口 {}）。",
                                addr.port()
                            ));
                            continue;
                        }
                        notes.push(format!("{name} 关闭失败，请检查系统网络设置。"));
                    }
                }
                "端口拒绝连接".into()
            }
            Err(_) => "无法确认监听".into(),
        };
        states.push(format!("{name} :{} {status}", addr.port()));
    }
    if states.is_empty() {
        ("HTTP、HTTPS、SOCKS 均关闭".into(), true)
    } else {
        (states.join(" · "), false)
    }
}

fn parse_service(list: &str) -> Option<(String, String)> {
    let lines = list.lines().collect::<Vec<_>>();
    let mut found = lines.windows(2).filter_map(|pair| {
        let (index, name) = pair[0].split_once(") ")?;
        if index.contains('*')
            || !index.starts_with('(')
            || name.starts_with('-')
            || name.is_empty()
        {
            return None;
        }
        let dev = pair[1]
            .strip_prefix("(Hardware Port: Wi-Fi, Device: ")?
            .strip_suffix(')')?;
        (dev.starts_with("en") && interface(dev) != "未知")
            .then(|| (name.to_owned(), dev.to_owned()))
    });
    let first = found.next()?;
    found.next().is_none().then_some(first)
}
fn service_pair() -> Option<(String, String)> {
    parse_service(&run(NETWORK, &["-listnetworkserviceorder"])?)
}
pub fn service() -> Option<String> {
    service_pair().map(|p| p.0)
}
pub fn wifi() -> Option<String> {
    service_pair().map(|p| p.1)
}
#[test]
fn renamed_wifi() {
    let row = "(2) Work LAN\n(Hardware Port: Wi-Fi, Device: en0)\n";
    assert_eq!(
        parse_service(row),
        Some(("Work LAN".to_owned(), "en0".to_owned()))
    );
    assert!(parse_service(&row.repeat(2)).is_none());
    assert!(parse_service(&row.replace("(2)", "(*)")).is_none());
}
fn address(dev: &str) -> bool {
    run("/usr/sbin/ipconfig", &["getifaddr", dev])
        .and_then(|s| s.trim().parse::<std::net::Ipv4Addr>().ok())
        .is_some_and(|a| !a.is_link_local() && !a.is_unspecified())
}
fn powered(dev: &str) -> bool {
    run(NETWORK, &["-getairportpower", dev]).is_some_and(|s| s.trim().ends_with(": On"))
}
pub fn link() -> String {
    let Some(dev) = wifi() else {
        return "未识别 Wi-Fi 服务".into();
    };
    let state = if address(&dev) {
        "已分配 IPv4"
    } else if powered(&dev) {
        "未获取可用 IPv4"
    } else {
        "未开启或不可用"
    };
    format!("{dev} · {state}")
}
pub fn route(ip: &str) -> String {
    run("/sbin/route", &["-n", "get", ip])
        .and_then(|s| {
            s.lines().find_map(|l| {
                l.trim()
                    .strip_prefix("interface: ")
                    .map(|i| interface(i).to_owned())
            })
        })
        .unwrap_or_else(|| "未知".into())
}
pub fn gateway() -> String {
    let Some(raw) = run("/sbin/route", &["-n", "get", "default"]) else {
        return "未找到 IPv4 默认路由".into();
    };
    let dev = raw
        .lines()
        .find_map(|l| l.trim().strip_prefix("interface: "))
        .map(interface)
        .unwrap_or("未知");
    let configured = raw.lines().any(|l| l.trim().starts_with("gateway:"));
    format!(
        "{dev} · {}",
        if configured {
            "已配置网关"
        } else {
            "未见网关"
        }
    )
}
pub fn system_web(url: &str) -> String {
    let http = run(
        "/usr/bin/nscurl",
        &[
            "-I",
            "-m",
            "6",
            "--ignore-location",
            "-D",
            "-",
            "-o",
            "/dev/null",
            url,
        ],
    )
    .and_then(|raw| {
        raw.lines()
            .filter(|l| l.starts_with("HTTP/"))
            .filter_map(|l| l.split_whitespace().nth(1)?.parse::<u16>().ok())
            .next_back()
    });
    match http {
        Some(code) => format!("可达 · HTTP {code}"),
        None => "连接失败或超时".into(),
    }
}
pub fn manual_dns() -> Option<Vec<IpAddr>> {
    let text = run(NETWORK, &["-getdnsservers", &service()?])?;
    if text.starts_with("There aren't any DNS Servers set on ") {
        return Some(vec![]);
    }
    if text.trim().is_empty() {
        return None;
    }
    text.lines().map(|s| s.trim().parse().ok()).collect()
}
pub fn reconnect(notes: &mut Vec<String>) {
    let Some(dev) = wifi().filter(|d| powered(d)) else {
        notes.push("Wi-Fi 未开启或服务未识别，已跳过重连。".into());
        return;
    };
    // Re-association triggers DHCP negotiation without replacing a static address or client ID.
    let dhcp = service()
        .and_then(|name| run(NETWORK, &["-getinfo", &name]))
        .is_some_and(|s| s.starts_with("DHCP Configuration"));
    let script = format!(
        r#"do shell script "trap '/usr/sbin/networksetup -setairportpower {dev} on' EXIT; /usr/sbin/networksetup -setairportpower {dev} off && /bin/sleep 2 && /usr/sbin/networksetup -setairportpower {dev} on" with administrator privileges"#
    );
    let ok = run("/usr/bin/osascript", &["-e", &script]).is_some();
    if !powered(&dev) {
        run(NETWORK, &["-setairportpower", &dev, "on"]);
    }
    if !ok {
        notes.push("重连被取消或未完成，请检查 Wi-Fi 开关。".into());
        return;
    }
    for _ in 0..12 {
        sleep(Duration::from_secs(1));
        if address(&dev) {
            notes.push(
                if dhcp {
                    "Wi-Fi 已重新获取 IPv4（DHCP 模式）。"
                } else {
                    "Wi-Fi 已恢复 IPv4，保留原地址设置。"
                }
                .into(),
            );
            return;
        }
    }
    notes.push("Wi-Fi 暂未获取 IPv4，请检查连接。".into());
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_only() {
        let good = "Enabled: Yes\nServer: 127.0.0.1\nPort: 17898\nAuthenticated Proxy Enabled: 0";
        assert_eq!(parse(good).unwrap().local.unwrap().port(), 17898);
        for (key, value) in [
            ("127.0.0.1", "10.0.0.1"),
            ("17898", "65536"),
            ("17898", "0"),
            (": 0", ": 1"),
            ("127.0.0.1", "localhost.example.com"),
        ] {
            assert_eq!(parse(&good.replace(key, value)).unwrap().local, None);
        }
        assert!(parse("").is_none());
    }
}
