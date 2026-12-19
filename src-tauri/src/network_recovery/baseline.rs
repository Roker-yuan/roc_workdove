use super::{
    health::{self, Proxy, KINDS},
    run, Report, NETWORK,
};
use serde::{Deserialize, Serialize};
use std::{net::IpAddr, path::Path};

#[derive(Serialize, Deserialize)]
struct Snapshot {
    saved: u64,
    device: String,
    dns: Vec<IpAddr>,
    proxies: [Option<Proxy>; 3],
    fields: Vec<(String, String)>,
}
fn load(file: &Path) -> Option<Snapshot> {
    serde_json::from_slice(&std::fs::read(file).ok()?).ok()
}
fn fields(report: &Report) -> Vec<(String, String)> {
    let mut fields = vec![
        ("Wi-Fi".into(), report.link.clone()),
        ("网关".into(), report.gateway.clone()),
        ("客户端".into(), report.clients.clone()),
        ("公网出口".into(), report.routes.clone()),
        ("系统访问".into(), report.system.clone()),
        ("绕过手动代理".into(), report.web.clone()),
    ];
    for row in &report.diagnostics {
        if let Some((key, value)) = row.split_once('：') {
            if [
                "相关后台进程",
                "TrustAgent DNS 扩展",
                "系统代理开启项",
                "DNS",
                "IPv4",
                "IPv6",
                "网络服务",
            ]
            .contains(&key)
            {
                fields.push((key.into(), value.into()));
            }
        }
    }
    fields
}
fn current() -> [Option<Proxy>; 3] {
    KINDS.map(|(kind, _)| health::read(kind))
}
pub fn compare(file: &Path, save: bool, report: &mut Report) {
    let Some(device) = health::wifi() else {
        report.baseline = load(file).map(|b| b.saved);
        if save || report.baseline.is_some() {
            report
                .notes
                .push("未识别 Wi-Fi 服务，无法保存或对比基准。".into());
        }
        return;
    };
    let dns = health::manual_dns();
    let proxies = current();
    let now = fields(report);
    if save {
        let normal = report.system.contains("HTTP 2")
            && report.web.contains("HTTP 2")
            && report
                .routes
                .split(" · ")
                .all(|r| r.ends_with(&format!("→ {device}")))
            && !super::personal_running();
        if !normal || dns.is_none() || proxies.iter().any(|p| p.as_ref().is_none_or(|p| p.enabled))
        {
            report.notes.push("未保存。请退出个人代理，断开 VPN，关闭 Wi-Fi 手动代理，并确认两种 Apple 访问测试均正常。".into())
        } else {
            let data = Snapshot {
                saved: crate::vault::now(),
                device: device.clone(),
                dns: dns.clone().unwrap_or_default(),
                proxies: proxies.clone(),
                fields: now.clone(),
            };
            match serde_json::to_vec(&data)
                .ok()
                .and_then(|bytes| crate::vault::write_atomic(file, &bytes, false).ok())
            {
                Some(()) => report.notes.push("已保存当前正常网络基准。".into()),
                None => report.notes.push("保存失败，请检查本机存储。".into()),
            }
        }
    }
    let Some(base) = load(file) else { return };
    report.baseline = Some(base.saved);
    if base.device != device {
        report
            .diff
            .push("Wi-Fi 设备已改变，请重新建立基准。".into());
        return;
    }
    for (key, value) in now {
        if let Some((_, old)) = base.fields.iter().find(|(k, _)| k == &key) {
            report
                .comparison
                .push((key.clone(), old.clone(), value.clone()));
            if &value != old {
                report.diff.push(format!("{key}：{old} → {value}"))
            }
        }
    }
    if dns.as_ref() != Some(&base.dns) {
        report
            .diff
            .push("Wi-Fi DNS 设置与基准不同或无法读取。".into());
        if dns.is_some() {
            report.restore.push("dns".into())
        }
    }
    for (i, (_, label)) in KINDS.iter().enumerate() {
        if proxies[i] != base.proxies[i] {
            report.diff.push(format!("{label} 代理设置变化"));
            if can_disable(base.proxies[i].as_ref(), proxies[i].as_ref()) {
                report.restore.push(label.to_string())
            }
        }
    }
}
fn can_disable(old: Option<&Proxy>, new: Option<&Proxy>) -> bool {
    old.is_some_and(|p| !p.enabled)
        && new.is_some_and(|p| p.enabled && p.local.is_some_and(|a| a.ip().is_loopback()))
}

pub fn restore(file: &Path, options: &[String], notes: &mut Vec<String>) {
    let Some(base) = load(file) else {
        notes.push("未找到有效的基准。".into());
        return;
    };
    if health::wifi().as_ref() != Some(&base.device)
        || super::personal_running()
        || ["1.1.1.1", "223.5.5.5"]
            .iter()
            .any(|ip| health::route(ip) != base.device)
    {
        notes.push("请先退出个人代理并确认两条公网路由均走原 Wi-Fi，再恢复基准。".into());
        return;
    }
    if options.iter().any(|o| o == "dns") {
        let mut values = base.dns.iter().map(ToString::to_string).collect::<Vec<_>>();
        if values.is_empty() {
            values.push("Empty".into())
        }
        let mut args = vec!["-setdnsservers", "Wi-Fi"];
        args.extend(values.iter().map(String::as_str));
        let ok = run(NETWORK, &args).is_some() && health::manual_dns().as_ref() == Some(&base.dns);
        notes.push(
            if ok {
                "已还原 Wi-Fi DNS 设置。"
            } else {
                "DNS 恢复未确认，请检查网络设置。"
            }
            .into(),
        );
    }
    for (i, (kind, label)) in KINDS.iter().enumerate() {
        if options.iter().any(|o| o == label) {
            let ok = can_disable(base.proxies[i].as_ref(), health::read(kind).as_ref())
                && health::toggle(kind, false);
            notes.push(format!(
                "{label} 本机代理{}",
                if ok {
                    "已关闭"
                } else {
                    "未修改或未确认"
                }
            ))
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restoration_scope() {
        let off = Proxy {
            enabled: false,
            local: None,
        };
        let mut on = Proxy {
            enabled: true,
            local: Some("127.0.0.1:9999".parse().unwrap()),
        };
        assert!(can_disable(Some(&off), Some(&on)));
        assert!(!can_disable(None, Some(&on)));
        on.local = None;
        assert!(!can_disable(Some(&off), Some(&on)));
    }
}
