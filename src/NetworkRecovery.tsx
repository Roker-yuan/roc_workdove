import { assess, snapshot, changes } from './networkInsights';
import { NetworkSnapshot } from './NetworkSnapshot';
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
import { listen } from '@tauri-apps/api/event';
import { entry, NetworkLog, useNetworkLog } from './NetworkLog';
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
  preview?: string[];
  network?: string;
  revision?: string;
  status: 'ok' | 'warning' | 'error' | 'tunnel' | 'unknown';
  os?: string;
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

function safeData(report: Report) {
  const { revision, network, preview, ...data } = report;
  return { ...data, dns: report.diagnostics.find((line) => line.startsWith('DNS：'))?.slice(4) || '未采样' };
}
function reportText(report: Report, stage: string, start: Date) {
  return [
    '【' + stage + '】' + start.toISOString() + ' 至 ' + new Date().toISOString(),
    ...checks.map(([key, label]) => label + '：' + report[key]),
    ...report.diagnostics,
    assess(report, 'auto').summary,
    ...report.notes,
    ...report.diff.map((line) => '基准差异 · ' + line),
  ].join('\n');
}

export function NetworkRecovery({
  active,
  switchRequest,
  onSummary,
  limit,
}: {
  active: boolean;
  switchRequest: number;
  onSummary: (s: NetworkSummary) => void;
  limit: number;
}) {
  const [service, setService] = useState(() => localStorage.getItem('roc:service') || '');
  const [address, setAddress] = useState(service);
  const [reach, showReach] = useState('');
  const [precheck, inspect] = useState<Report>();
  const [checking, preparing] = useState(false);
  const requestId = useRef(0);
  const [result, setResult] = useState<Report>();
  const [time, setTime] = useState('');
  const [panel, setPanel] = useState<(typeof panels)[number][0]>('overview');
  useEffect(() => {
    if (switchRequest) setPanel('switch');
  }, [switchRequest]);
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
  const [probe, probeAt] = useState('223.5.5.5'),
    [sampleTime, stamp] = useState(''),
    [source, fromClient] = useState('未指定');
  const [mean, jitter, loss] = stats(points);
  const [names, setNames] = useState<string[]>(() => {
    try {
      return (
        JSON.parse(localStorage.getItem('roc:scenes') || 'null') || [
          '默认（兼容旧基准）',
          '家庭',
          '公司',
          '手机热点',
          '自定义',
        ]
      );
    } catch {
      return ['默认', '家庭', '公司', '手机热点', '自定义'];
    }
  });
  const [profile, setProfile] = useState(0),
    [stale, expire] = useState(false),
    [expect, setExpect] = useState('auto'),
    [step, progress] = useState(0),
    [journey, track] = useState(''),
    [refresh, rescan] = useState(0),
    [filter, find] = useState(''),
    [agreed, agree] = useState(false);
  const stopping = useRef(false);
  const steps = ['记录现场', '断开原连接', '检查代理与路由', '请求打开目标', '检查访问情况', '等待登录', '连接后复测'];
  const pendingEvent = log.records.find((r) => r.id === journey);
  useEffect(() => {
    const invalidate = () => {
      expire(true);
      setOptions([]);
      agree(false);
      test(false);
      setPoints([]);
    };
    window.addEventListener('online', invalidate);
    window.addEventListener('offline', invalidate);
    const subs =
      '__TAURI_INTERNALS__' in window
        ? [listen('workspace-resumed', invalidate), listen<number>('switch-step', (e) => progress(e.payload))]
        : [];
    let alive = true;
    const check = () => {
      if (!busy && !stale && result?.network && !document.hidden)
        void invoke<string>('network_context')
          .then((v) => {
            if (alive && v !== result.network) invalidate();
          })
          .catch(() => {});
    };
    const timer = setInterval(check, 20000);
    window.addEventListener('focus', check);
    const ttl = result && !stale ? setTimeout(invalidate, 300000) : undefined;
    return () => {
      alive = false;
      clearTimeout(ttl);
      clearInterval(timer);
      window.removeEventListener('focus', check);
      window.removeEventListener('online', invalidate);
      window.removeEventListener('offline', invalidate);
      subs.forEach((s) => void s.then((f) => f()));
    };
  }, [result, stale, busy, testing]);
  const state =
    !result || stale ? 'unknown' : result.status === 'tunnel' && expect === 'direct' ? 'warning' : result.status;
  const bad = state === 'warning' || state === 'error';
  const proxyError = !stale && result?.proxy.includes('拒绝连接');
  const title = proxyError
    ? '检测到本机代理异常'
    : stale && result
      ? '网络状态待复测'
      : {
          ok: '网站访问正常',
          warning: '需要关注',
          error: '网络访问异常',
          tunnel: '公网经过隧道',
          unknown: '等待网络诊断',
        }[state] || '等待网络诊断';
  useEffect(() => {
    if (result || points.length || stale)
      onSummary({
        title,
        info: time ? '上次诊断 · ' + time : points.length ? '仅延迟采样' : '请重新检查连接',
        bad,
        points,
      });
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
  }, [active, panel, busy, refresh]);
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
        const value = await invoke<number | null>('latency_sample', { probe });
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
  }, [active, testing, panel, probe]);

  const updateLog = useRef(log.update);
  updateLog.current = log.update;
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return;
    const sub = listen<Report[]>('quick-network', ({ payload }) => {
      if (!payload.length) return;
      const row = entry(payload.length === 1 ? '菜单栏诊断' : '菜单栏轻度修复');
      row.steps = payload.map((r, i) => {
        const stage = payload.length === 1 ? '网络诊断' : ['修复前', '修复后', '自动复测'][i];
        return { stage, text: reportText(r, stage, new Date()), data: safeData(r), at: new Date().toISOString() };
      });
      updateLog.current(row);
      setResult(payload.at(-1));
      expire(false);
      setTime(new Date().toLocaleTimeString());
    });
    return () => {
      void sub.then(
        (stop) => stop(),
        () => {},
      );
    };
  }, []);
  async function checkService(url: string) {
    const value = await invoke<string>('check_service', { address: url, validate: false }).catch(() => '检测失败');
    showReach(value);
    return value;
  }
  async function saveService() {
    setBusy('正在验证自定义地址…');
    try {
      const url = address.trim()
        ? await invoke<string>('check_service', { address: address.trim(), validate: true })
        : '';
      if (url) localStorage.setItem('roc:service', url);
      else localStorage.removeItem('roc:service');
      if (url !== service) expire(true);
      setService(url);
      setAddress(url);
      showReach('');
      if (url) await checkService(url);
    } catch (e) {
      showReach(String(e));
    } finally {
      setBusy('');
    }
  }
  async function run(mode: Mode, retest = false) {
    if (busy) return;
    const switching = mode === 'switch';
    stopping.current = false;
    if (switching) {
      progress(1);
      track('');
    }
    const changes = mode !== 'check' && mode !== 'save';
    test(false);
    const name = mode === 'switch' ? '切换至 ' + target : modes[mode];
    setBusy(changes ? '正在记录操作前的网络状态…' : '正在检查连接、路由和代理…');
    setError('');
    let row =
      retest && pendingEvent
        ? pendingEvent
        : entry(
            name,
            switching ? target : undefined,
            points.length
              ? '独立采样 · ' +
                  sampleTime +
                  ' · Ping ' +
                  probe +
                  ' · ' +
                  points.length +
                  ' 次 · 平均 ' +
                  mean +
                  ' ms · 抖动 ' +
                  jitter +
                  ' ms · 丢包率 ' +
                  loss +
                  '%'
              : '',
          );
    if (switching) row.source = source;
    const capture = async (action: Mode, stage: string) => {
      const start = new Date();
      const report = await invoke<Report>('network_recovery', {
        mode: action,
        profile,
        revision: result?.revision,
        target,
        options,
        flush: flush && action !== 'check',
      });
      if (service && action === 'check' && (!changes || switching || stage === '自动复测')) {
        const status = await checkService(service);
        report.diagnostics.push('自定义服务（地址已隐藏） · ' + status);
      }
      const data = { ...safeData(report), service: snapshot(report).自定义服务 };
      if (action === 'check' && !row.steps.length && row.source === '未指定' && clients.includes(report.clients))
        row.source = report.clients;
      row = {
        ...row,
        system: report.os || 'macOS',
        steps: [...row.steps, { stage, text: reportText(report, stage, start), data, at: start.toISOString() }],
      };
      log.update(row);
      expire(false);
      if (action === 'switch') {
        if (report.notes.some((v) => v.startsWith('已请求打开'))) {
          track(row.id);
          progress(6);
        } else progress(-1);
      }
      setTime(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
      setResult(report);
      return report;
    };
    try {
      if (changes) {
        await capture('check', name + '前');
        if (switching && stopping.current) throw '切换已取消，未执行断开。';
        setBusy('正在执行' + name + '，请留意退出和系统授权提示…');
      }
      const changed = await capture(mode, retest ? '登录后复测' : name + (changes ? '后' : ''));
      if (changes && !switching) {
        setBusy('正在等待网络稳定并复测…');
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const verified = await capture('check', '自动复测');
        const status =
          verified.status === 'ok' || verified.status === 'tunnel' ? '公网抽查通过' : '仍有异常，请查看明细';
        setResult({ ...verified, notes: [...new Set(['自动复测 · ' + status, ...changed.notes, ...verified.notes])] });
      }
      if (retest) progress(7);
      setOptions([]);
    } catch (e) {
      const message = typeof e === 'string' ? e : '无法完成操作，请在 Mac 桌面版中重试。';
      if (switching) progress(-1);
      log.update({ ...row, steps: [...row.steps, { stage: '未完成', text: message }] });
      setError(message);
    } finally {
      setBusy('');
    }
  }

  function ask(mode: Mode) {
    agree(false);
    setPending(mode);
    confirm.current?.showModal();
    if (mode === 'switch') {
      const request = ++requestId.current;
      inspect(undefined);
      preparing(true);
      void invoke<Report>('network_recovery', { mode: 'check', profile, target, options: [], flush: false })
        .then((r) => {
          if (requestId.current === request) inspect(r);
        })
        .catch(() => {
          if (requestId.current === request) inspect(undefined);
        })
        .finally(() => {
          if (requestId.current === request) preparing(false);
        });
    }
  }
  if (!active) return null;
  const alert = result?.notes ?? [];
  const insights = result && !stale ? assess(result, expect) : undefined;
  const first = pendingEvent?.steps[0]?.data as Report | undefined;
  const last = pendingEvent?.steps.at(-1)?.data as Report | undefined;
  const deltas = first && last && first !== last ? changes(snapshot(first), snapshot(last)) : [];
  const visibleRows = [...log.records]
    .reverse()
    .map((row, i) => ({ row, i, day: new Date(row.date).toLocaleDateString('zh-CN') }))
    .filter(({ row, day }) =>
      [row.date, row.title, row.source, row.target, row.symptom, row.outcome, day]
        .join(' ')
        .toLowerCase()
        .includes(filter.toLowerCase()),
    );
  return (
    <section className="network-recovery">
      <header className="network-head">
        <h1>网络急救箱</h1>
        <NetworkLog update={log.update} records={log.records} clear={log.clear} busy={!!busy} pick={pick} />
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
          <details className="custom-probe">
            <summary>自定义服务检测　{service ? reach || '已设置' : '可选 · 例如公司内网'}</summary>
            <p>
              保存后，手动诊断、切换前检查及复测会向此地址发送 HEAD 请求。地址仅保存在本机，不写入诊断报告。HTTP
              响应不代表业务登录成功。
            </p>
            <div className="v-row">
              <input
                aria-label="自定义服务地址"
                placeholder="https://portal.example.org/health"
                value={address}
                disabled={!!busy}
                onChange={(e) => setAddress(e.target.value)}
              />
              <button className="secondary" disabled={!!busy} onClick={() => void saveService()}>
                {address.trim() ? '保存并检测' : '清除检测地址'}
              </button>
            </div>
            {reach && <p>{reach}</p>}
          </details>
          {result && insights && !busy && (
            <section className="net-insights">
              <div className="net-signals">
                {insights.stats.map(([name, value]) => (
                  <div key={name}>
                    <small>{name}</small>
                    <b>{value}</b>
                  </div>
                ))}
              </div>
              {insights.hints.length ? (
                insights.hints.map((h) => <p key={h}>{h}</p>)
              ) : (
                <p>抽查不能确认 VPN 登录状态，请用目标服务核对实际访问。</p>
              )}
              <NetworkSnapshot
                key={profile + '-' + time}
                profile={profile}
                abnormal={bad || state === 'unknown' || insights.hints.length > 0}
                sample={snapshot(result)}
                clients={clients}
                sourceTime={time}
                initial={
                  clients.includes(result.clients)
                    ? result.clients
                    : result.clients === '均未运行'
                      ? '未连接 VPN'
                      : target
                }
              />
            </section>
          )}
          <section className="card v-route" data-bad={bad}>
            <header>
              <h2>{title}</h2>
              <select aria-label="预期网络" value={expect} onChange={(e) => setExpect(e.target.value)}>
                <option value="auto">自动判断</option>
                <option value="direct">希望直连</option>
                <option value="vpn">希望使用 VPN</option>
              </select>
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
                <select
                  aria-label="Ping 目标"
                  value={probe}
                  disabled={testing || !!busy}
                  onChange={(e) => {
                    probeAt(e.target.value);
                    setPoints([]);
                  }}
                >
                  {['223.5.5.5', '119.29.29.29', '1.1.1.1'].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
                <button
                  disabled={!!busy}
                  className="secondary"
                  onClick={() => {
                    if (!testing) {
                      setPoints([]);
                      stamp(new Date().toISOString());
                    }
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
                Ping {probe} ·{' '}
                {points.length && mean === '—' ? '暂无响应，ICMP 可能受限' : '最近 ' + points.length + ' / 60 次采样'}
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
                    ['TrustAgent 扩展', result?.diagnostics.find((t) => t.includes('TrustAgent DNS'))?.split('：')[1]],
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
          <input
            type="search"
            placeholder="筛选时间、客户端、症状或结果"
            value={filter}
            onChange={(e) => find(e.target.value)}
          />
          {visibleRows.length ? (
            visibleRows.map(({ row, i, day }, index) => (
              <div key={row.id}>
                {visibleRows[index - 1]?.day !== day && <h3>{day}</h3>}
                <button className="v-row" key={i} disabled={!!busy} onClick={() => select({ index: i })}>
                  <History size={16} />
                  {row.title} · {row.outcome}
                  {row.symptom !== '未指定' ? ' · ' + row.symptom : ''}
                  <time className="v-end">{new Date(row.date).toLocaleString('zh-CN')}</time>
                  查看报告 ›
                </button>
                {row.steps.length > 0 && (
                  <details className="net-timeline">
                    <summary>变化时间线 · {row.steps.length} 次记录</summary>
                    {row.steps.map((item, j) => {
                      const data = item.data as ReturnType<typeof safeData> | undefined;
                      return (
                        <div key={j}>
                          <strong>{item.stage}</strong>{' '}
                          <time>{item.at ? new Date(item.at).toLocaleTimeString() : ''}</time>
                          {data ? (
                            <>
                              <p>
                                {data.clients} · {data.proxy}
                              </p>
                              <p>DNS　{data.dns || '未采样'}</p>
                              <p>{data.routes}</p>
                            </>
                          ) : (
                            <p>{item.text}</p>
                          )}
                        </div>
                      );
                    })}
                  </details>
                )}
              </div>
            ))
          ) : (
            <div className="v-empty">{filter ? '没有匹配记录' : '诊断后可在这里回看报告'}</div>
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
                  <button className="primary" disabled={!!busy} onClick={() => ask(level)}>
                    {level === 'standard' ? '断开并恢复联网' : '执行' + modes[level]}
                  </button>
                </footer>
              </>
            )}
            {panel === 'switch' && (
              <>
                <header>
                  <h2>选择目标客户端</h2>
                  <label>
                    原连接
                    <select value={source} disabled={!!busy} onChange={(e) => fromClient(e.target.value)}>
                      {['未指定', ...clients, '未连接 VPN', '其他'].map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                  <button className="secondary" disabled={!!busy} onClick={() => rescan((n) => n + 1)}>
                    刷新状态
                  </button>
                </header>
                {step !== 0 && (
                  <div className="six-progress">
                    <div>{step < 0 ? '切换未完成，请查看下方记录' : steps[step - 1]}</div>
                    <progress max={7} value={Math.max(step, 0)} />
                    {busy && step > 0 && step < 4 && (
                      <button
                        className="secondary"
                        onClick={() => {
                          stopping.current = true;
                          void invoke('stop_switch').catch(() => setError('无法停止当前操作。'));
                          setBusy('正在完成当前步骤，已请求停止后续切换…');
                        }}
                      >
                        停止后续切换
                      </button>
                    )}
                    {pendingEvent && step >= 6 && (
                      <>
                        <p>
                          已请求打开 {pendingEvent.target}
                          ，请完成登录、选线并验证目标服务。公网检测无法确认企业服务可用。
                        </p>
                        {step === 7 && last && (
                          <div className="switch-review">
                            <b>切换前后 · {deltas.length} 项变化</b>
                            {deltas.map(([k, a, b]) => (
                              <div className="snapshot-diff" key={k}>
                                <b>{k}</b>
                                <span>{a}</span>→<span>{b}</span>
                              </div>
                            ))}
                            <p>{assess(last, 'vpn').summary}</p>
                          </div>
                        )}
                        <button className="secondary" disabled={!!busy} onClick={() => run('check', true)}>
                          已登录，复测并归档
                        </button>
                      </>
                    )}
                  </div>
                )}
                <div className="v-clients">
                  {clients.map((name) => {
                    const st = states.find((x) => x[0] === name);
                    return (
                      <button
                        key={name}
                        className="v-row secondary"
                        disabled={!!busy}
                        aria-pressed={target === name}
                        onClick={() => {
                          setTarget(name);
                          progress(0);
                        }}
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
                    onChange={(e) => {
                      setTarget(e.target.value);
                      progress(0);
                    }}
                  >
                    {clients.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                  <button
                    className="primary"
                    disabled={!!busy || states.some((s) => s[0] === target && !s[1])}
                    onClick={() => ask('switch')}
                  >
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
                <div className="v-row six-scenes">
                  <b>网络场景</b>
                  <select
                    disabled={!!busy}
                    value={profile}
                    onChange={(e) => {
                      setProfile(+e.target.value);
                      setResult(undefined);
                      setTime('');
                      setOptions([]);
                      expire(true);
                      setPoints([]);
                    }}
                  >
                    {names.map((n, i) => (
                      <option key={i} value={i}>
                        {n || '场景 ' + (i + 1)}
                      </option>
                    ))}
                  </select>
                  <input
                    disabled={!!busy}
                    aria-label="场景名称"
                    maxLength={20}
                    value={names[profile]}
                    onChange={(e) => {
                      const next = names.slice();
                      next[profile] = e.target.value;
                      setNames(next);
                      localStorage.setItem('roc:scenes', JSON.stringify(next));
                    }}
                  />
                  <small>名称仅保存在本机</small>
                </div>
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
                    <button
                      className="primary"
                      disabled={!!busy || !options.length || stale || !result?.revision}
                      onClick={() => ask('restore')}
                    >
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
          {pending === 'light'
            ? '保留当前 VPN。个人代理退出后可能关闭已失效的本机代理，请确认允许修改。'
            : pending === 'save'
              ? '覆盖之前的基准？Wi-Fi DNS 地址、代理开关及脱敏状态会保存到本机，导出报告不含 DNS 地址。'
              : pending === 'restore'
                ? '仅恢复勾选的设置。还原 DNS 会覆盖当前 Wi-Fi 的 DNS 配置。请确认仍在原网络且允许修改。'
                : '将退出 NICE、TAG 和 TAGv2，并请求断开 Tunnelblick 的全部连接。下载和远程工作可能中断。'}
          {pending === 'deep' && '将申请管理员权限关闭再打开 Wi-Fi，重连可能需要手动选择网络。'}
        </p>
        {pending === 'switch' && (
          <section className="preflight">
            <b>{checking ? '正在检查切换前的连接…' : precheck ? '切换前检查' : '检查未完成，请取消后重试'}</b>
            {precheck && (
              <>
                <p>
                  {precheck.clients} · {precheck.proxy}
                </p>
                <p>{precheck.routes}</p>
                <p>DNS · {safeData(precheck).dns}</p>
                {precheck.diagnostics
                  .filter((d) => d.startsWith('相关后台进程'))
                  .map((d) => (
                    <p key={d}>{d}</p>
                  ))}
                {precheck.notes.map((n, i) => (
                  <p key={i}>{n}</p>
                ))}
              </>
            )}
          </section>
        )}
        {pending === 'restore' && (
          <>
            <p>
              {names[profile]} · 将恢复 {options.map((k) => (k === 'dns' ? 'Wi-Fi DNS' : k + ' 代理')).join('、')}
              。完成后将重新检测。
            </p>
            {result?.preview
              ?.filter((v) => options.includes(v.split('|')[0]))
              .map((v) => (
                <p key={v}>{v.split('|')[1]}</p>
              ))}
            <label>
              <input type="checkbox" checked={agreed} onChange={(e) => agree(e.target.checked)} />
              我已核对当前网络与基准一致，所选项不受企业管理且允许修改
            </label>
          </>
        )}
        <footer>
          <button className="secondary" onClick={() => confirm.current?.close()}>
            取消
          </button>
          <button
            className="primary"
            disabled={
              (pending === 'switch' && (checking || !precheck)) || (pending === 'restore' && (!agreed || stale))
            }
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
