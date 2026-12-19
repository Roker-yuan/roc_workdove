// Only emit known labels, validated interface names, addresses' categories and numbers.
// Never include raw command output, VPN profile names, SSIDs or DNS search domains.
use super::{run, run_output};
use std::{collections::BTreeMap, net::IpAddr};

pub(super) fn interface(s: &str) -> &str {
    let name = s.trim();
    if [
        "utun", "en", "ppp", "tun", "tap", "bridge", "lo", "ipsec", "awdl", "llw", "gif", "stf",
    ]
    .iter()
    .any(|prefix| {
        name.strip_prefix(prefix)
            .is_some_and(|n| !n.is_empty() && n.len() <= 4 && n.bytes().all(|c| c.is_ascii_digit()))
    }) {
        name
    } else {
        "未知"
    }
}

fn dns(text: &str) -> String {
    let mut counts = BTreeMap::new();
    let mut resolvers = 0;
    for line in text.lines().map(str::trim) {
        if line.starts_with("resolver #") {
            resolvers += 1;
        }
        if line.starts_with("nameserver[") {
            let addr = line
                .split_once(':')
                .map(|(_, v)| v.trim().split('%').next().unwrap_or(""));
            let kind = match addr.and_then(|s| s.parse::<IpAddr>().ok()) {
                Some(a) if a.is_loopback() => "本机",
                Some(IpAddr::V4(a)) if a.is_private() || a.is_link_local() => "内网 IPv4",
                Some(IpAddr::V4(a)) if matches!(a.octets(), [198, 18 | 19, _, _]) => {
                    "基准测试网段 IPv4"
                }
                Some(IpAddr::V4(_)) => "其他 IPv4",
                Some(IpAddr::V6(_)) => "IPv6",
                None => "未知地址类型",
            };
            *counts.entry(kind).or_insert(0) += 1;
        }
        if line.starts_with("if_index") {
            if let Some((_, value)) = line.split_once('(') {
                *counts
                    .entry(interface(value.trim_end_matches(')')))
                    .or_insert(0) += 1;
            }
        }
    }
    format!(
        "{resolvers} 个解析器条目（含分接口配置），{}",
        summary(counts)
    )
}

fn summary(items: BTreeMap<&str, usize>) -> String {
    if items.is_empty() {
        return "无匹配项".into();
    }
    items
        .into_iter()
        .map(|(key, n)| format!("{key} × {n}"))
        .collect::<Vec<_>>()
        .join("，")
}

fn processes(text: &str) -> String {
    let mut found = BTreeMap::new();
    for line in text.lines() {
        let name = line
            .rsplit('/')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let kind = match name.as_str() {
            "trustagentservice" | "trustdservice" | "trustagentlauncher" => "TrustAgent",
            "mihomotag-serv" | "mihomo-tag" => "TAG 系列服务",
            "openvpn" | "openvpnstart" => "OpenVPN",
            name if name.starts_with("mihomo") && name.contains("tag") => "TAG 内核",
            name if name.starts_with("mihomo") && line.contains("/com.example.nice/") => {
                "NICE 内核"
            }
            name if name.starts_with("mihomo") => "其他 Mihomo",
            _ => continue,
        };
        *found.entry(kind).or_insert(0) += 1;
    }
    summary(found)
}

fn routes(text: &str) -> String {
    let mut counts = BTreeMap::new();
    let mut default = Vec::new();
    for row in text.lines() {
        let mut fields = row.split_whitespace();
        let dst = fields.next();
        let Some(raw) = fields.nth(2) else { continue };
        let dev = interface(raw);
        if dst == Some("default") {
            default.push(dev)
        }
        if dev.starts_with("utun") {
            *counts.entry(dev).or_insert(0) += 1
        }
    }
    let d = if default.is_empty() {
        "未发现".into()
    } else {
        default.join(", ")
    };
    format!("默认路由 {d}，隧道路由条数 {}", summary(counts))
}

fn proxy(text: &str) -> String {
    let enabled = [
        ("HTTPEnable", "HTTP"),
        ("HTTPSEnable", "HTTPS"),
        ("SOCKSEnable", "SOCKS"),
        ("ProxyAutoConfigEnable", "PAC"),
        ("ProxyAutoDiscoveryEnable", "自动发现"),
    ]
    .into_iter()
    .filter_map(|(key, label)| {
        text.lines()
            .any(|l| l.trim() == format!("{key} : 1"))
            .then_some(label)
    })
    .collect::<Vec<_>>();
    if enabled.is_empty() {
        "未发现已开启项".into()
    } else {
        enabled.join("、")
    }
}

fn extension(text: &str) -> String {
    match text
        .lines()
        .find(|l| l.contains("com.legendsec.trustagentlauncher.dnsproxy "))
    {
        Some(l) if l.contains("[activated enabled]") => "已启用",
        Some(_) => "已注册，未确认启用",
        None => "未发现",
    }
    .into()
}

fn query(path: &str, args: &[&str], parse: fn(&str) -> String) -> String {
    run(path, args)
        .as_deref()
        .map(parse)
        .unwrap_or_else(|| "读取失败".into())
}

pub(super) fn snapshot() -> Vec<String> {
    let version = run("/usr/bin/sw_vers", &["-productVersion"]).unwrap_or_default();
    let os = version.trim();
    let os = if !os.is_empty() && os.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        os
    } else {
        "未知"
    };
    let mut rows = vec![format!(
        "macOS {os} / {} / ROC Dove {}",
        std::env::consts::ARCH,
        env!("CARGO_PKG_VERSION")
    )];
    for (label, path, args, parse) in [
        (
            "相关后台进程",
            "/bin/ps",
            &["-axo", "comm="][..],
            processes as fn(&str) -> String,
        ),
        (
            "TrustAgent DNS 扩展",
            "/usr/bin/systemextensionsctl",
            &["list"],
            extension,
        ),
        ("系统代理开启项", "/usr/sbin/scutil", &["--proxy"], proxy),
        ("DNS", "/usr/sbin/scutil", &["--dns"], dns),
        ("IPv4", "/usr/sbin/netstat", &["-rn", "-f", "inet"], routes),
        ("IPv6", "/usr/sbin/netstat", &["-rn", "-f", "inet6"], routes),
    ] {
        rows.push(format!("{label}：{}", query(path, args, parse)));
    }
    rows
}

pub(super) fn web() -> (String, String) {
    let Some(output)=run_output("/usr/bin/curl",&["-q","--noproxy","*","-IsS","--max-time","6","-o","/dev/null","-w","%{http_code} %{exitcode} %{time_namelookup} %{time_connect} %{time_appconnect} %{time_total}","https://www.apple.com.cn/"],true)
        else{return ("检测未完成".into(),"HTTPS 测试未返回数据".into())};
    parse_web(&output)
}

fn parse_web(raw: &str) -> (String, String) {
    let fields: Vec<_> = raw.split_whitespace().collect();
    let [code, exit, dns, tcp, tls, total] = fields.as_slice() else {
        return ("检测未完成".into(), "无有效计时数据".into());
    };
    let status = code.parse::<u16>().unwrap_or(0);
    let err = exit.parse::<u16>().unwrap_or(999);
    let label = match err {
        0 if status >= 100 => format!("可达 · HTTP {status}"),
        6 => "域名解析失败".into(),
        7 => "无法建立连接".into(),
        28 => "连接或响应超时".into(),
        35 | 60 => "TLS 握手或证书验证失败".into(),
        _ => format!("访问失败 · curl {err}"),
    };
    let ms = |v: &str| {
        v.parse::<f64>()
            .ok()
            .filter(|n| *n > 0.0 && *n < 60.0)
            .map(|n| format!("{:.1}", n * 1000.0))
            .unwrap_or_else(|| "—".into())
    };
    (label,format!("Apple 中国官网 HEAD（绕过手动代理，可能经隧道）curl={err}，HTTP={status}，累计毫秒：DNS {} / TCP {} / TLS {} / 总计 {}（— 表示无计时）",ms(dns),ms(tcp),ms(tls),ms(total)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn allowlist_only() {
        let secret = "private-user";
        for result in [
            processes("/Users/private-user/com.example.nice/mihomo-darwin-arm64\n/private-user/unknown"),
            routes("default 10.0.0.1 UG private-user\n10.0.0.2 10.0.0.1 UG utun2"),
            dns("resolver #1\n domain : private-user\n nameserver[0] : 10.0.0.1\n if_index : 2 (private-user)"),
            proxy("ProxyAutoConfigEnable : 1\nProxyAutoConfigURLString : https://private-user"),
        ]{assert!(!result.contains(secret) && !result.contains("10.0.0."));}
        assert_eq!(interface("utun12"), "utun12");
        assert_eq!(interface("utun1-secret"), "未知");
        assert!(routes("default 10.1.1.1 UG en0\n0/1 10.0.0.1 UG utun2").contains("utun2 × 1"));
    }
    #[test]
    fn classify_failures() {
        assert_eq!(parse_web("000 6 0 0 0 0.02").0, "域名解析失败");
        assert!(parse_web("000 60 0.1 0.2 0 0.3").0.contains("TLS"));
        assert!(parse_web("200 0 0.01 0.02 0.03 0.1").1.contains("TCP 20.0"));
    }
}
