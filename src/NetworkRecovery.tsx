import { useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Activity, AppWindow, ArrowRightLeft, Cable, Globe, Route, ScanLine, ShieldCheck, Unplug, Wifi } from 'lucide-react';
import { NetworkLog, useNetworkLog } from './NetworkLog';
import './network-recovery.css';

const checks = [
  ['link', 'Wi-Fi 连接', Wifi], ['gateway', 'IPv4 默认网关', Cable],
  ['clients', '客户端进程', AppWindow], ['proxy', 'Wi-Fi 手动代理', ShieldCheck],
  ['routes', '公网路由抽查', Route], ['web', 'Apple · 绕过手动代理', Globe],
  ['system', 'Apple · 系统设置', Globe], ['domestic', '百度 · 系统设置', Globe],
] as const;
type Report = Record<typeof checks[number][0], string> & {
  notes: string[]; diagnostics: string[]; baseline: number | null; diff: string[]; restore: string[];
};
const modes = { check: '网络诊断', save: '保存基准', light: '轻度修复', standard: '标准修复', deep: '深度修复', restore: '基准恢复', switch: '切换 VPN' };
type Mode = keyof typeof modes;
const panels = [['repair','分级修复',Unplug],['switch','切换 VPN',ArrowRightLeft],['baseline','网络基准',ScanLine]] as const;
const clients = ['NICE 网络', 'TAG', 'TAGv2', 'Tunnelblick', 'TrustAgent'];

function reportText(report: Report, stage: string, start: Date) {
  return ['【' + stage + '】' + start.toISOString() + ' 至 ' + new Date().toISOString(),
    ...checks.map(([key,label]) => label + '：' + report[key]), ...report.diagnostics, ...report.notes,
    ...report.diff.map(line => '基准差异 · ' + line)].join('\n');
}

export function NetworkRecovery({ active }: { active: boolean }) {
  const [result, setResult] = useState<Report>();
  const [time, setTime] = useState('');
  const [panel, setPanel] = useState<typeof panels[number][0]>('repair');
  const [level, setLevel] = useState<'light'|'standard'|'deep'>('standard');
  const [target, setTarget] = useState('Tunnelblick');
  const [options, setOptions] = useState<string[]>([]);
  const [flush, setFlush] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const confirm = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState<Mode>('check');
  const log = useNetworkLog();

  async function run(mode: Mode) {
    if (busy) return;
    const changes = mode !== 'check' && mode !== 'save';
    const name = mode === 'switch' ? '切换至 ' + target : modes[mode];
    setBusy(changes ? '正在记录操作前的网络状态…' : '正在检查连接、路由和代理…');
    setError('');
    const capture = async (action: Mode, stage: string, append: boolean) => {
      const start = new Date();
      const report = await invoke<Report>('network_recovery', { mode: action, target, options, flush: flush && action !== 'check' });
      log.add(reportText(report, stage, start), append);
      setTime(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
      setResult(report);
    };
    try {
      if (changes) {
        await capture('check', name + '前', false);
        setBusy('正在执行' + name + '，请留意退出和系统授权提示…');
      }
      await capture(mode, name + (changes ? '后' : ''), changes);
      setOptions([]);
    } catch (e) {
      setError(typeof e === 'string' ? e : '无法完成操作，请在 Mac 桌面版中重试。');
    } finally { setBusy(''); }
  }

  function ask(mode: Mode) {
    setPending(mode);
    confirm.current?.showModal();
  }
  if (!active) return null;
  const alert = result?.notes ?? [];
  return <section className="network-recovery">
    <header className="network-head">
      <h1>网络急救箱</h1>
      <NetworkLog records={log.records} clear={log.clear} busy={!!busy}/>
      <button className="primary" disabled={!!busy} onClick={() => run('check')}><Activity size={16}/>{result ? '重新诊断' : '开始诊断'}</button>
    </header>
    <p className="network-disclosure">诊断会访问 Apple 中国官网和百度。本机保留最近 20 组记录，报告不会自动上传。</p>
    <nav className="network-tabs" aria-label="网络工具">
      {panels.map(([id,label,Icon]) => <button key={id} aria-pressed={panel===id} disabled={!!busy} onClick={() => setPanel(id)}>
        <Icon size={15}/>{label}{id==='baseline' && !!result?.diff.length && ' · ' + result.diff.length}
      </button>)}
    </nav>
    <section className="card network-actions">
      {panel==='repair' && <>
        <header>
          {(['light','standard','deep'] as const).map(id => <button key={id} className="secondary" aria-pressed={level===id} disabled={!!busy} onClick={() => setLevel(id)}>{modes[id]}</button>)}
        </header>
        <p>{level==='light' ? '保留 VPN 连接。个人代理退出后，可关闭连续拒绝连接的本机 Wi-Fi 代理。'
          : '退出 NICE、TAG 和 TAGv2，请求断开 Tunnelblick 全部连接，并检查失效的本机代理。保留 TrustAgent。'}
          {level==='deep' && '还会重连 Wi-Fi，DHCP 模式下重新获取地址。'}</p>
        <footer>
          <label><input type="checkbox" checked={flush} disabled={!!busy} onChange={e => setFlush(e.target.checked)}/>刷新 DNS 缓存（需授权）</label>
          <button className="primary" disabled={!!busy} onClick={() => level==='light' ? run(level) : ask(level)}>{level==='standard'?'断开并恢复联网':'执行'+modes[level]}</button>
        </footer>
      </>}
      {panel==='switch' && <>
        <header><h2>切换到</h2><select aria-label="目标客户端" value={target} disabled={!!busy} onChange={e => setTarget(e.target.value)}>
          {clients.map(name=><option key={name}>{name}</option>)}</select>
          <button className="primary" disabled={!!busy} onClick={() => ask('switch')}>检查并切换</button></header>
        <p>退出个人代理、断开 Tunnelblick 并检查端口及隧道，确认释放后打开目标客户端。请自行断开 TrustAgent，并在目标客户端选择线路或登录。</p>
      </>}
      {panel==='baseline' && <>
        <header><h2>{result?.baseline ? '基准 · ' + new Date(result.baseline*1000).toLocaleString('zh-CN') : '正常网络基准'}</h2>
          <button className="secondary" disabled={!!busy} onClick={() => ask('save')}>保存正常状态</button></header>
        <p>{!result ? '先开始诊断以查看已有基准。' : !result.baseline ? '请在 Wi-Fi 联网正常、个人代理和 VPN 均已退出时保存。'
          : result.diff.length ? '以下变化仅供排查。请确认当前连接的是保存基准时的网络。' : '未检测到与基准不同的项目。'}</p>
        {result?.diff.map(line => <p key={line} className="network-diff">{line}</p>)}
        {!!result?.restore.length && <footer>
          {result.restore.map(key => <label key={key}><input type="checkbox" disabled={!!busy} checked={options.includes(key)}
            onChange={e => setOptions(e.target.checked ? [...options,key] : options.filter(v=>v!==key))}/>{key==='dns'?'还原 DNS':'关闭 '+key+' 代理'}</label>)}
          <button className="primary" disabled={!!busy || !options.length} onClick={() => ask('restore')}>恢复所选项</button>
        </footer>}
      </>}
    </section>
    <div role="status">{busy || error || alert.map(note => <p key={note}>{note}</p>)}{log.warning && <p>{log.warning}</p>}</div>
    <section className="card network-health" aria-busy={!!busy}>
      <header><h2>连接状况</h2><time>{time || '等待诊断'}</time></header>
      <dl>{checks.map(([key, label, Icon]) =>
        <div key={key}><dt><Icon size={15}/>{label}</dt><dd>{result?.[key] ?? '—'}</dd></div>
      )}</dl>
      {result && <details><summary>DNS、后台进程和路由详情</summary>{result.diagnostics.map(row => <p key={row}>{row}</p>)}</details>}
    </section>
    <dialog className="network-log network-confirm" ref={confirm}>
      <h2>{pending==='switch' ? '切换至 '+target : modes[pending]}</h2>
      <p>{pending==='save' ? '覆盖之前的基准？Wi-Fi DNS 地址、代理开关及脱敏状态会保存到本机，导出报告不含 DNS 地址。'
        : pending==='restore' ? '仅恢复勾选的设置。还原 DNS 会覆盖当前 Wi-Fi 的 DNS 配置。请确认仍在原网络且允许修改。'
        : '将退出 NICE、TAG 和 TAGv2，并请求断开 Tunnelblick 的全部连接。下载和远程工作可能中断。'}
        {pending==='deep' && '将申请管理员权限关闭再打开 Wi-Fi，重连可能需要手动选择网络。'}</p>
      <footer><button className="secondary" onClick={() => confirm.current?.close()}>取消</button>
        <button className="primary" onClick={() => {confirm.current?.close(); void run(pending);}}>确认{modes[pending]}</button></footer>
    </dialog>
  </section>;
}
