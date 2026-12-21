type Signals = {
  clients: string;
  web: string;
  system: string;
  domestic: string;
  routes: string;
  proxy: string;
  gateway: string;
  link: string;
  diagnostics: string[];
};
export type Sample = ReturnType<typeof snapshot>;
export function snapshot(report: Signals) {
  const diagnostic = (key: string) =>
    report.diagnostics.find((s) => s.startsWith(key + '：'))?.slice(key.length + 1) || '未采样';
  const service =
    report.diagnostics
      .find((s) => s.startsWith('自定义服务（地址已隐藏） · '))
      ?.split(' · ')
      .slice(1)
      .join(' · ') || '未检测';
  return {
    客户端: report.clients,
    网关: report.gateway,
    代理: report.proxy,
    DNS: diagnostic('DNS'),
    公网路由: report.routes,
    系统访问: report.system,
    国内站点: report.domestic,
    自定义服务: service,
    TrustAgent扩展: diagnostic('TrustAgent DNS 扩展'),
  };
}
export function changes(before: Sample, after: Sample) {
  return (Object.keys(after) as (keyof Sample)[])
    .filter((k) => before[k] !== after[k])
    .map((k) => [k, before[k], after[k]]);
}
export function assess(r: Signals, expected: string) {
  const sample = snapshot(r);
  const ok = (text: string) => /HTTP 2\d\d/.test(text);
  const sites = [r.system, r.domestic].filter(ok).length;
  const tunnel = r.routes.includes('utun');
  const uncertain = /未知|失败|未找到/.test(r.routes) || !r.routes;
  const service = sample.自定义服务;
  const status = service.match(/HTTP (\d{3})/)?.[1];
  const denied = status === '401' || status === '403';
  const stats = [
    ['公网抽查', sites + ' / 2 个站点通过'],
    ['路由抽查', tunnel ? '经过隧道' : uncertain ? '路径待确认' : '未见隧道'],
    ['自定义服务', status ? 'HTTP ' + status + (denied ? ' · 需授权' : '') : service],
  ];
  const hints: string[] = [];
  if (r.proxy.includes('拒绝连接')) hints.push('本机代理拒绝连接。先退出对应客户端，再预览轻度修复。');
  if (r.web.includes('解析失败')) hints.push('检测到域名解析失败。请对比 DNS 基准，确认当前网络的解析配置。');
  if (sites < 2 && ok(r.web) && !ok(r.system)) hints.push('绕过手动代理时可达，请检查系统代理、PAC 或过滤器。');
  if (r.clients.split('、').filter((n) => ['TAG', 'TAGv2', 'NICE 网络', 'Tunnelblick'].includes(n)).length > 1)
    hints.push('多个个人 VPN 进程正在运行，请确认上一个客户端已断开。');
  if (expected === 'direct' && tunnel) hints.push('希望直连，但抽查流量仍经过隧道。请检查上一个客户端的连接状态。');
  if (denied) hints.push('服务已响应，请检查登录或访问权限。');
  else if (service !== '未检测' && !ok(service))
    hints.push(
      status
        ? '目标服务未返回成功状态，请核查服务或 HEAD 请求支持情况。'
        : '目标服务未响应，请核对客户端登录、内网 DNS 和分流路由。',
    );
  if (!sites && !hints.length) hints.push('公网抽查均未通过，请先检查网络连接与默认网关。');
  if (expected === 'vpn' && !tunnel) hints.push('抽查未确认 VPN 路径，分流模式下请用目标内网服务复测。');
  return { stats, hints, summary: [...stats.map(([k, v]) => k + ' · ' + v), ...hints].join('\n') };
}
