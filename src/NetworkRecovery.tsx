import { Spark, stats, type NetworkSummary } from './Workspace';
import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Laptop,
  History,
  Activity,
  AppWindow,
  ArrowRightLeft,
  Cable,
  Globe,
  Route,
  ScanLine,
  ShieldCheck,
  Unplug,
  Wifi,
} from 'lucide-react';
import { NetworkLog, useNetworkLog } from './NetworkLog';
import './network-recovery.css';

const checks = [
  ['link', 'Wi-Fi 连接', Wifi],
  ['gateway', 'IPv4 默认网关', Cable],
  ['clients', '客户端进程', AppWindow],
  ['proxy', 'Wi-Fi 手动代理', ShieldCheck],
  ['routes', '公网路由抽查', Route],
  ['web', 'Apple · 绕过手动代理', Globe],
  ['system', 'Apple · 系统设置', Globe],
  ['domestic', '百度 · 系统设置', Globe],
] as const;
type Report = Record<(typeof checks)[number][0], string> & {
  comparison: [string, string, string][];
  notes: string[];
  diagnostics: string[];
  baseline: number | null;
  diff: string[];
  restore: string[];
};
const modes = {
  check: '网络诊断',
  save: '保存基准',
  light: '轻度修复',
  standard: '标准修复',
  deep: '深度修复',
  restore: '基准恢复',
  switch: '切换 VPN',
};
type Mode = keyof typeof modes;
const panels = [
  ['overview', '网络概览', Activity],
  ['repair', '分级修复', Unplug],
  ['switch', '切换 VPN', ArrowRightLeft],
  ['baseline', '网络基准', ScanLine],
  ['history', '诊断历史', History],
] as const;
const clients = ['NICE 网络', 'TAG', 'TAGv2', 'Tunnelblick', 'TrustAgent'];

function reportText(report: Report, stage: string, start: Date) {
  return [
    '【' + stage + '】' + start.toISOString() + ' 至 ' + new Date().toISOString(),
    ...checks.map(([key, label]) => label + '：' + report[key]),
    ...report.diagnostics,
    ...report.notes,
    ...report.diff.map((line) => '基准差异 · ' + line),
  ].join('\n');
}

export function NetworkRecovery({
  active,
  onSummary,
  limit,
}: {
  active: boolean;
  onSummary: (s: NetworkSummary) => void;
  limit: number;
}) {
  const [result, setResult] = useState<Report>();
  const [time, setTime] = useState('');
  const [panel, setPanel] = useState<(typeof panels)[number][0]>('overview');
  const [level, setLevel] = useState<'light' | 'standard' | 'deep'>('standard');
  const [target, setTarget] = useState('Tunnelblick');
  const [options, setOptions] = useState<string[]>([]);
  const [flush, setFlush] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const confirm = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState<Mode>('check');
  const log = useNetworkLog(limit);
  const [pick, select] = useState<{ index: number }>();
  const [states, setStates] = useState<[string, boolean, boolean][]>([]);
  const [points, setPoints] = useState<(number | null)[]>([]);
  const [testing, test] = useState(false);
  const [mean, jitter, loss] = stats(points);
  const bad =
    !!result &&
    (result.notes.some((n) => !n.startsWith('已保存当前正常网络基准')) ||
      ![result.system, result.domestic].every((x) => x.includes('HTTP 2')));
  const proxyError = result?.proxy.includes('拒绝连接');
  const title = proxyError
    ? '检测到本机代理异常'
    : !result
      ? '等待网络诊断'
      : bad
        ? '连接需要检查'
        : '网站访问正常';
  useEffect(() => {
    if (result || points.length)
      onSummary({ title, info: time ? '上次诊断 · ' + time : '仅延迟采样', bad, points });
  }, [onSummary, title, bad, time, points, result]);
  useEffect(() => {
    if (!active) {
      test(false);
      select(undefined);
    }
    if (active && panel === 'switch' && !busy) {
      let live = true;
      invoke<[string, boolean, boolean][]>('client_states')
        .then((v) => {
          if (live) setStates(v);
        })
        .catch(() => {
          if (live) setStates([]);
        });
      return () => {
        live = false;
      };
    }
  }, [active, panel, busy]);
  useEffect(() => {
    if (!testing || !active || panel !== 'overview') {
      test(false);
      return;
    }
    let stopped = false,
      timer: number;
    const stop = () => {
      if (document.hidden) test(false);
    };
    async function sample() {
      try {
        const value = await invoke<number | null>('latency_sample');
        if (stopped) return;
        setPoints((prev) => [...prev, value].slice(-60));
        timer = window.setTimeout(sample, 1000);
      } catch {
        if (!stopped) {
          test(false);
          setError('无法读取延迟。');
        }
      }
    }
    document.addEventListener('visibilitychange', stop);
    void sample();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', stop);
    };
  }, [active, testing, panel]);

  async function run(mode: Mode) {
    if (busy) return;
    const changes = mode !== 'check' && mode !== 'save';
    test(false);
    const name = mode === 'switch' ? '切换至 ' + target : modes[mode];
    setBusy(changes ? '正在记录操作前的网络状态…' : '正在检查连接、路由和代理…');
    setError('');
    const capture = async (action: Mode, stage: string, append: boolean) => {
      const start = new Date();
      const report = await invoke<Report>('network_recovery', {
        mode: action,
        target,
        options,
        flush: flush && action !== 'check',
      });
      const sampled = points.length
        ? '\n最近一次手动采样（独立于本次诊断） · Ping 223.5.5.5 · ' +
          points.length +
          ' 次 · 平均 ' +
          mean +
          ' ms · 抖动 ' +
          jitter +
          ' ms · 丢包率 ' +
          loss +
          '%'
        : '';
      log.add(reportText(report, stage, start) + sampled, append);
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
    } finally {
      setBusy('');
    }
  }

  function ask(mode: Mode) {
    setPending(mode);
    confirm.current?.showModal();
  }
  if (!active) return null;
  const alert = result?.notes ?? [];
  return (
    <section className="network-recovery">
      <header className="network-head">
        <h1>网络急救箱</h1>
        <NetworkLog records={log.records} clear={log.clear} busy={!!busy} pick={pick} />
        <button className="primary" disabled={!!busy} onClick={() => run('check')}>
          <Activity size={16} />
          {result ? '重新诊断' : '开始诊断'}
        </button>
      </header>
      <p className="network-disclosure">
        诊断会访问 Apple 中国官网和百度。本机保留最近 {limit} 组记录，报告不会自动上传。
      </p>
      <nav className="network-tabs" aria-label="网络工具">
        {panels.map(([id, label, Icon]) => (
          <button key={id} aria-pressed={panel === id} disabled={!!busy} onClick={() => setPanel(id)}>
            <Icon size={15} />
            {label}
            {id === 'baseline' && !!result?.diff.length && ' · ' + result.diff.length}
          </button>
        ))}
      </nav>
      {panel === 'overview' && (
        <>
          <section className="card v-route" data-bad={bad}>
            <header>
              <h2>{title}</h2>
              <time className="v-end">{time ? '上次诊断 · ' + time : '点击开始诊断，检查网络路径'}</time>
            </header>
            <div>
              {(
                [
                  ['这台 Mac', Laptop, result?.link],
                  ['默认网关', Cable, result?.gateway],
                  [proxyError ? '本机代理' : '客户端进程', ShieldCheck, proxyError ? '拒绝连接' : result?.clients],
                  [
                    '互联网',
                    Globe,
                    result ? (result.web.includes('HTTP 2') ? '绕过手动代理可达' : '查看诊断明细') : null,
                  ],
                ] as const
              ).map(([name, Icon, value]) => (
                <div key={name}>
                  <Icon size={22} />
                  <b>{name}</b>
                  <small title={value || ''}>{value || '—'}</small>
                </div>
              ))}
            </div>
          </section>
          <div className="v-net-grid">
            <section className="card">
              <header>
                <h2>网络质量</h2>
                <button
                  disabled={!!busy}
                  className="secondary"
                  onClick={() => {
                    if (!testing) setPoints([]);
                    test(!testing);
                  }}
                >
                  {testing ? '停止采样' : '开始采样'}
                </button>
              </header>
              <div className="v-metrics">
                {[mean, jitter, loss].map((x, i) => (
                  <div key={i}>
                    <small>{['平均延迟', '抖动', '丢包率'][i]}</small>
                    <b>{x}</b> {i === 2 ? '%' : 'ms'}
                  </div>
                ))}
              </div>
              <Spark points={points} />
              <small>
                Ping 223.5.5.5 ·{' '}
                {points.length && mean === '—'
                  ? '暂无响应，ICMP 可能受限'
                  : '最近 ' + points.length + ' / 60 次采样'}
              </small>
            </section>
            <section className="card">
              <header>
                <h2>诊断明细</h2>
                <a
                  className="v-end"
                  href="#network-details"
                  onClick={() => {
                    const el = document.querySelector<HTMLDetailsElement>('#network-details');
                    if (el) el.open = true;
                  }}
                >
                  查看详情 ›
                </a>
              </header>
              <dl>
                {(
                  [
                    [
                      'DNS 解析',
                      result?.diagnostics
                        .join(' ')
                        .match(/DNS ([0-9.]+)/)?.[1]
                        ?.concat(' ms'),
                    ],
                    ['系统代理（Wi-Fi）', result?.proxy],
                    ['国内网站', result?.domestic],
                    ['公网路由', result?.routes],
                    [
                      'TrustAgent 扩展',
                      result?.diagnostics.find((t) => t.includes('TrustAgent DNS'))?.split('：')[1],
                    ],
                  ] as const
                ).map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd title={v}>{v || '—'}</dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>
          <div className="card v-row v-hint">
            <ShieldCheck size={18} />
            {proxyError ? (
              <>
                {'本机代理拒绝连接，请先确认对应客户端是否已退出。'}
                <button
                  className="secondary"
                  onClick={() => {
                    setLevel('light');
                    setPanel('repair');
                  }}
                >
                  查看轻度修复
                </button>
              </>
            ) : (
              <>
                {!result
                  ? '诊断仅检查网络状态，不会修改设置。'
                  : result.baseline
                    ? '与基准相比有 ' + result.diff.length + ' 项变化。'
                    : '网络正常时可保存一份基准，方便排查切换后的变化。'}
                <button className="secondary" onClick={() => setPanel('baseline')}>
                  网络基准
                </button>
              </>
            )}
          </div>
        </>
      )}
      {panel === 'history' ? (
        <section className="card v-history">
          {log.records.length ? (
            [...log.records].reverse().map((row, i) => (
              <button className="v-row" key={i} disabled={!!busy} onClick={() => select({ index: i })}>
                <History size={16} />
                {row.slice(1, row.indexOf('】'))}
                <time className="v-end">
                  {new Date(row.split('】')[1]?.split(' 至 ')[0]).toLocaleString('zh-CN')}
                </time>
                查看报告 ›
              </button>
            ))
          ) : (
            <div className="v-empty">诊断后可在这里回看报告</div>
          )}
        </section>
      ) : (
        panel !== 'overview' && (
          <section className="card network-actions">
            {panel === 'repair' && (
              <>
                <header className="v-levels">
                  {(['light', 'standard', 'deep'] as const).map((id) => (
                    <button
                      key={id}
                      className="secondary"
                      aria-pressed={level === id}
                      disabled={!!busy}
                      onClick={() => setLevel(id)}
                    >
                      <Unplug size={19} />
                      {modes[id]}
                      <small>{{ light: '保留 VPN', standard: '断开个人代理', deep: '额外重连 Wi-Fi' }[id]}</small>
                    </button>
                  ))}
                </header>
                <p>
                  {level === 'light'
                    ? '保留 VPN 连接。个人代理退出后，可关闭连续拒绝连接的本机 Wi-Fi 代理。'
                    : '退出 NICE、TAG 和 TAGv2，请求断开 Tunnelblick 全部连接，并检查失效的本机代理。保留 TrustAgent。'}
                  {level === 'deep' && '还会重连 Wi-Fi，DHCP 模式下重新获取地址。'}
                </p>
                <footer>
                  <label>
                    <input
                      type="checkbox"
                      checked={flush}
                      disabled={!!busy}
                      onChange={(e) => setFlush(e.target.checked)}
                    />
                    刷新 DNS 缓存（需授权）
                  </label>
                  <button
                    className="primary"
                    disabled={!!busy}
                    onClick={() => (level === 'light' ? run(level) : ask(level))}
                  >
                    {level === 'standard' ? '断开并恢复联网' : '执行' + modes[level]}
                  </button>
                </footer>
              </>
            )}
            {panel === 'switch' && (
              <>
                <div className="v-clients">
                  {clients.map((name) => {
                    const st = states.find((x) => x[0] === name);
                    return (
                      <button
                        key={name}
                        className="v-row secondary"
                        disabled={!!busy}
                        aria-pressed={target === name}
                        onClick={() => setTarget(name)}
                      >
                        <AppWindow size={17} />
                        {name}
                        <small className="v-end">
                          {!st ? '状态未知' : st[2] ? '进程运行中' : st[1] ? '未运行' : '未找到应用'}
                        </small>
                      </button>
                    );
                  })}
                </div>
                <header>
                  <h2>切换到</h2>
                  <select
                    aria-label="目标客户端"
                    value={target}
                    disabled={!!busy}
                    onChange={(e) => setTarget(e.target.value)}
                  >
                    {clients.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                  <button className="primary" disabled={!!busy} onClick={() => ask('switch')}>
                    检查并切换
                  </button>
                </header>
                <p>
                  退出个人代理、断开 Tunnelblick 并检查端口及隧道，确认释放后打开目标客户端。请自行断开
                  TrustAgent，并在目标客户端选择线路或登录。
                </p>
              </>
            )}
            {panel === 'baseline' && (
              <>
                <header>
                  <h2>
                    {result?.baseline
                      ? '基准 · ' + new Date(result.baseline * 1000).toLocaleString('zh-CN')
                      : '正常网络基准'}
                  </h2>
                  <button className="secondary" disabled={!!busy} onClick={() => ask('save')}>
                    保存正常状态
                  </button>
                </header>
                <p>
                  {!result
                    ? '先开始诊断以查看已有基准。'
                    : !result.baseline
                      ? '请在 Wi-Fi 联网正常、个人代理和 VPN 均已退出时保存。'
                      : result.diff.length
                        ? '以下变化仅供排查。请确认当前连接的是保存基准时的网络。'
                        : '未检测到与基准不同的项目。'}
                </p>
                {!!result?.comparison?.length && (
                  <table className="v-compare">
                    <thead>
                      <tr>
                        <th>检查项</th>
                        <th>正常基准</th>
                        <th>当前状态</th>
                        <th>对比结果</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.comparison.map(([key, old, value]) => (
                        <tr key={key} className={value === old ? '' : 'gold'}>
                          <td>{key}</td>
                          <td>{old}</td>
                          <td>{value}</td>
                          <td>{old === value ? '一致' : '有变化'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {result?.diff
                  .filter((line) => !result.comparison?.some(([k]) => line.startsWith(k + '：')))
                  .map((line) => (
                    <p key={line} className="network-diff">
                      {line}
                    </p>
                  ))}
                {!!result?.restore.length && (
                  <footer>
                    {result.restore.map((key) => (
                      <label key={key}>
                        <input
                          type="checkbox"
                          disabled={!!busy}
                          checked={options.includes(key)}
                          onChange={(e) =>
                            setOptions(e.target.checked ? [...options, key] : options.filter((v) => v !== key))
                          }
                        />
                        {key === 'dns' ? '还原 DNS' : '关闭 ' + key + ' 代理'}
                      </label>
                    ))}
                    <button className="primary" disabled={!!busy || !options.length} onClick={() => ask('restore')}>
                      恢复所选项
                    </button>
                  </footer>
                )}
              </>
            )}
          </section>
        )
      )}
      <div role="status">
        {busy || error || alert.map((note) => <p key={note}>{note}</p>)}
        {log.warning && <p>{log.warning}</p>}
      </div>
      <details id="network-details" className="v-details">
        <summary>完整诊断明细</summary>
        <section className="card network-health" aria-busy={!!busy}>
          <header>
            <h2>连接状况</h2>
            <time>{time || '等待诊断'}</time>
          </header>
          <dl>
            {checks.map(([key, label, Icon]) => (
              <div key={key}>
                <dt>
                  <Icon size={15} />
                  {label}
                </dt>
                <dd>{result?.[key] ?? '—'}</dd>
              </div>
            ))}
          </dl>
          {result && (
            <details>
              <summary>DNS、后台进程和路由详情</summary>
              {result.diagnostics.map((row) => (
                <p key={row}>{row}</p>
              ))}
            </details>
          )}
        </section>
      </details>
      <dialog className="network-log network-confirm" ref={confirm}>
        <h2>{pending === 'switch' ? '切换至 ' + target : modes[pending]}</h2>
        <p>
          {pending === 'save'
            ? '覆盖之前的基准？Wi-Fi DNS 地址、代理开关及脱敏状态会保存到本机，导出报告不含 DNS 地址。'
            : pending === 'restore'
              ? '仅恢复勾选的设置。还原 DNS 会覆盖当前 Wi-Fi 的 DNS 配置。请确认仍在原网络且允许修改。'
              : '将退出 NICE、TAG 和 TAGv2，并请求断开 Tunnelblick 的全部连接。下载和远程工作可能中断。'}
          {pending === 'deep' && '将申请管理员权限关闭再打开 Wi-Fi，重连可能需要手动选择网络。'}
        </p>
        <footer>
          <button className="secondary" onClick={() => confirm.current?.close()}>
            取消
          </button>
          <button
            className="primary"
            onClick={() => {
              confirm.current?.close();
              void run(pending);
            }}
          >
            确认{modes[pending]}
          </button>
        </footer>
      </dialog>
    </section>
  );
}
