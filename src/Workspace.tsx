import { aliases, calculate, recordUse, usage } from './quickActions';
import { useMemo, useState, useEffect, useRef, type ReactNode } from 'react';
import {
  Activity,
  Calculator,
  Eye,
  EyeOff,
  CalendarDays,
  ScanText,
  AppWindow,
  GalleryVerticalEnd,
  Clipboard,
  Maximize,
  ArrowUpRight,
  ChevronRight,
  Command,
  Copy,
  FileText,
  HeartPulse,
  KeyRound,
  LayoutGrid,
  LockKeyhole,
  NotebookPen,
  Pin,
  Plus,
  Scan,
  Search,
  Settings2,
  Wifi,
  X,
  type LucideIcon,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import type { PinBoard } from './PinWorkspace';
import type { SettingsStatus, Appearance } from './SettingsPage';
import { displayCaptureShortcut, defaultCapturePreferences } from './ScreenshotWorkspace';
import logo from '../src-tauri/icons/icon.png';
import { Horizon } from './Horizon';

export const mac = navigator.platform.toLowerCase().includes('mac');
export const sections = [
  { tab: 'home', text: '工作台', icon: LayoutGrid },
  { tab: 'pins', text: '便签', icon: Pin },
  { tab: 'notes', text: '随手记', icon: NotebookPen },
  { tab: 'screenshots', text: '截图', icon: Scan },
  { tab: 'vault', text: '账号保险库', icon: KeyRound },
  ...(mac ? ([{ tab: 'network', text: '网络急救箱', icon: HeartPulse }] as const) : []),
  { tab: 'settings', text: '设置', icon: Settings2 },
] as const;
export type Tab = (typeof sections)[number]['tab'];
export type UI = {
  skin?: Appearance;
  follow: boolean;
  accent: string;
  glass: boolean;
  blur: number;
  shade: number;
  motion: 'waves' | 'stars' | 'aurora' | 'clouds' | 'off';
  intensity: number;
  name: string;
  start: Tab;
  size: number;
  history: number;
  compact: boolean;
  hideItems?: boolean;
  reverseLists?: boolean;
  shortcuts?: string[];
  darkSkin?: Appearance;
  lightSkin?: Appearance;
  darkAccent?: string;
  lightAccent?: string;
};
export const defaults: UI = {
  follow: false,
  accent: '',
  glass: true,
  blur: 0,
  shade: 75,
  motion: 'waves',
  intensity: 80,
  name: '',
  start: 'home',
  size: 15,
  history: 20,
  compact: false,
};
export function initialUI(): UI {
  try {
    const ui = { ...defaults, ...JSON.parse(localStorage.getItem('roc:ui5') || '{}') };
    if (!sections.some((s) => s.tab === ui.start)) ui.start = 'home';
    return ui;
  } catch {
    return defaults;
  }
}
export type NoteInfo = { id: string; title: string; updated: number; sensitive: boolean };
export type NetworkSummary = { title: string; info: string; points: (number | null)[]; bad: boolean };
type WorkspaceProps = {
  togglePrivacy: () => void;
  status: SettingsStatus;
  board: PinBoard;
  go: (tab: Tab) => void;
  action: (type: string) => void;
  notes: NoteInfo[];
  summary?: NetworkSummary;
  ui: UI;
};
export function useRecent(active: boolean, unlocked: boolean) {
  const [list, set] = useState<NoteInfo[]>([]);
  useEffect(() => {
    if (!unlocked) {
      set([]);
      return;
    }
    if (!active) {
      set([]);
      return;
    }
    let alive = true;
    void invoke<NoteInfo[]>('list_quick_notes', { titlesOnly: true })
      .then((notes) => {
        if (alive)
          set(
            notes
              .filter((n) => !n.sensitive)
              .map(({ id, title, updated, sensitive }) => ({ id, title, updated, sensitive }))
              .sort((a, b) => b.updated - a.updated),
          );
      })
      .catch(() => {
        if (alive) set([]);
      });
    return () => {
      alive = false;
    };
  }, [active, unlocked]);
  return unlocked ? list : [];
}
export function Modal({
  title,
  close,
  children,
  extra = '',
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  extra?: string;
}) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    el.current?.showModal();
  }, []);
  return (
    <dialog
      ref={el}
      className={'v-modal ' + extra}
      aria-label={title || '快速命令'}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === el.current) close();
      }}
    >
      <div>
        {title && (
          <header className="v-row">
            <h2>{title}</h2>
            <button className="icon v-end" onClick={close} aria-label="关闭">
              <X size={18} />
            </button>
          </header>
        )}
        {children}
      </div>
    </dialog>
  );
}
export function Tile({ icon: Icon, color = 'blue' }: { icon: LucideIcon; color?: string }) {
  return (
    <span className={'v-tile ' + color}>
      <Icon size={19} />
    </span>
  );
}
export function Spark({ points }: { points: (number | null)[] }) {
  const peak = Math.max(10, ...points.map((x) => x || 0)) * 1.12;
  const pos = (x: number, i: number) => [3 + (i * 354) / Math.max(1, points.length - 1), 95 - (90 * x) / peak];
  const path = points.map((x, i) => (x === null ? '' : (points[i - 1] == null ? 'M' : 'L') + pos(x, i))).join(' ');
  return (
    <svg viewBox="0 0 360 100" preserveAspectRatio="none" className="v-spark" aria-label="延迟趋势">
      {[10, 50, 90].map((y) => (
        <path key={y} d={'M0 ' + y + 'H360'} stroke="var(--line)" strokeDasharray="4 4" />
      ))}
      <path
        d={path}
        stroke="currentColor"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
        fill="none"
        strokeLinejoin="round"
      />
      {points.map((v, i) =>
        v === null ? (
          <circle key={i} cx={pos(0, i)[0]} cy="95" r="2" fill="var(--warning-ink)" />
        ) : points[i - 1] == null || i === points.length - 1 ? (
          <circle key={i} cx={pos(v, i)[0]} cy={pos(v, i)[1]} r="3" fill="currentColor" />
        ) : null,
      )}
    </svg>
  );
}
export function stats(points: (number | null)[]) {
  const valid = points.filter((x): x is number => x !== null);
  const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
  const jitter = valid.slice(1).reduce((sum, n, i) => sum + Math.abs(n - valid[i]), 0) / (valid.length - 1);
  return [
    valid.length ? mean.toFixed(1) : '—',
    valid.length > 1 ? jitter.toFixed(1) : '—',
    points.length ? (100 - (100 * valid.length) / points.length).toFixed(1) : '—',
  ];
}
const date = (stamp: number) =>
  new Date(stamp * 1000).toLocaleString('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
export function Home({ togglePrivacy, status, board, go, action, notes, summary, ui }: WorkspaceProps) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(id);
  }, []);
  const h = now.getHours();
  const quick: [string, string, LucideIcon, string, string][] = [
    ['新建便签', '写下临时文本', Pin, 'blue', 'newpin'],
    [
      '桌面截图',
      displayCaptureShortcut(status.settings.capture?.shortcut || defaultCapturePreferences.shortcut, mac),
      Scan,
      'purple',
      'capture',
    ],
    ['账号保险库', status.unlocked ? '已解锁' : status.exists ? '已锁定' : '尚未创建', KeyRound, 'gold', 'vault'],
    mac
      ? ['网络诊断', '检查连接状态', Activity, 'green', 'network']
      : ['随手记', '打开编辑器', NotebookPen, 'green', 'notes'],
  ];
  const choices = [
    ...quick,
    ['新建随手记', '写下想法', NotebookPen, 'purple', 'newnote'],
    ['截图工作区', '继续标注', Scan, 'green', 'screenshots'],
    ['快速命令', '搜索与操作', Command, 'blue', 'palette'],
    ['便签列表', '查看全部', Pin, 'gold', 'pins'],
  ] as typeof quick;
  const shortcuts = quick.map((fallback, i) => choices.find((item) => item[4] === ui.shortcuts?.[i]) || fallback);
  const active = board.notes.filter((n) => board.activeIds?.includes(n.id));
  const [mean, , loss] = stats(summary?.points || []);
  return (
    <div className="v-home">
      <section className="v-hero">
        <Horizon />
        <div className="home-date v-row">
          <CalendarDays size={14} />
          {now.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })}
        </div>
        <h1>
          {h < 6 ? '夜深了' : h < 12 ? '上午好' : h < 18 ? '下午好' : '晚上好'}
          {ui.name.trim() ? '，' + ui.name.trim() : ''}
        </h1>
        <div className="v-row">
          <button className="primary" onClick={() => action('newnote')}>
            <Plus size={16} />
            新建随手记
          </button>
          <button
            className="secondary"
            aria-pressed={!!ui.hideItems}
            onClick={togglePrivacy}
            title="同时控制工作台和搜索中的内容预览"
          >
            {ui.hideItems ? <Eye size={15} /> : <EyeOff size={15} />}
            {ui.hideItems ? '显示内容' : '隐藏内容'}
          </button>
        </div>
      </section>
      <div className="v-quick">
        {shortcuts.map(([title, sub, Icon, color, a], slot) => (
          <button key={slot} className="card v-row" onClick={() => action(a)}>
            <Tile icon={Icon} color={color} />
            <span>
              {title}
              <small>{sub}</small>
            </span>
            <ChevronRight className="v-end" size={14} />
          </button>
        ))}
      </div>
      <div className="v-lists" data-reverse={ui.reverseLists}>
        {(['notes', 'pins'] as const).map((tab, i) => (
          <section key={tab} className="card v-list" data-list={tab}>
            <header className="v-row">
              {i ? <Pin size={17} /> : <NotebookPen size={17} />}
              <h2>{i ? '置顶便签' : '最近随手记'}</h2>
              <button className="icon v-end" onClick={() => go(tab)}>
                查看全部
                <ChevronRight size={13} />
              </button>
            </header>
            <div className="home-entries">
              {ui.hideItems ? (
                <button className="v-empty" onClick={() => go(tab)}>
                  <LockKeyhole />
                  已隐藏内容 · 打开查看
                </button>
              ) : i === 0 ? (
                notes.length ? (
                  notes.slice(0, 4).map((n) => (
                    <button key={n.id} className="v-row v-item" onClick={() => action('note:' + n.id)}>
                      <FileText size={17} />
                      <span>
                        {n.title || '未命名随手记'}
                        <small>{date(n.updated)}</small>
                      </span>
                      <ChevronRight size={15} className="v-end" />
                    </button>
                  ))
                ) : (
                  <button className="v-empty" onClick={() => action(status.unlocked ? 'newnote' : 'notes')}>
                    {status.unlocked ? <NotebookPen /> : <LockKeyhole />}
                    {status.unlocked
                      ? '新建一条随手记'
                      : status.exists
                        ? '解锁后查看最近随手记'
                        : '创建保险库，开始记录'}
                  </button>
                )
              ) : active.length ? (
                active.slice(0, 4).map((p) => (
                  <button key={p.id} className="v-row v-item" title="复制原文" onClick={() => action('copy:' + p.id)}>
                    <Pin size={13} />
                    <span>
                      {p.text.trim().split('\n')[0]}
                      <small>{date(p.pinned_at)}</small>
                    </span>
                    <Copy size={15} className="v-end" />
                  </button>
                ))
              ) : (
                <button className="v-empty" onClick={() => action('newpin')}>
                  <Pin />
                  写一张置顶便签
                </button>
              )}
            </div>
          </section>
        ))}
      </div>
      {mac && (
        <section className="card v-row v-summary">
          <Tile icon={Wifi} color={summary?.bad ? 'gold' : 'green'} />
          <div>
            <b>{summary?.title || '网络急救箱'}</b>
            <small>{summary?.info || '查看代理、DNS 和 VPN 隧道状态'}</small>
          </div>
          {summary?.points.length ? (
            <>
              <div>
                <small>平均延迟</small>
                {mean} ms
              </div>
              <Spark points={summary.points} />
              <div>
                <small>丢包率</small>
                {loss} %
              </div>
            </>
          ) : null}
          <button className="secondary v-end" onClick={() => go('network')}>
            <ArrowUpRight size={15} />
            查看网络详情
          </button>
        </section>
      )}
    </div>
  );
}
export function Palette({
  board,
  notes,
  action,
  close,
  status,
  ui,
  standalone,
}: Pick<WorkspaceProps, 'notes' | 'ui' | 'action'> & {
  close: () => void;
  standalone?: boolean;
  board: { notes: { id: string; text: string }[] };
  status: { unlocked: boolean; settings: { capture?: { shortcut: string } } };
}) {
  const [q, setQ] = useState(''),
    [cursor, setCursor] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const [kind, filter] = useState('全部');
  const [results, show] = useState<{ id: string; title: string; excerpt: string }[]>([]);
  const [fixed, pin] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('roc:commands') || '[]');
    } catch {
      return [];
    }
  });
  const quickPin = q.trim().match(/^bj\s+(.+)$/i)?.[1];
  const noteSearch = /^sj\s+/i.test(q.trimStart());
  const needle = (noteSearch ? q.trimStart().slice(2) : q).trim().toLowerCase();
  const [scores] = useState(usage);
  const [feedback, inform] = useState('');
  const [executing, execute] = useState(false);
  const [ip, setIp] = useState('');
  const [roman, romanize] = useState<typeof import('pinyin-pro').pinyin>();
  useEffect(() => {
    if (!roman && /^[a-z]+$/.test(needle))
      void import('pinyin-pro').then((m) => romanize(() => m.pinyin)).catch(() => {});
  }, [needle, roman]);
  const initials = useMemo(() => {
    if (!roman) return new Map<string, string>();
    const labels = [
      ...sections.map((s) => s.text),
      ...(!status.unlocked || ui.hideItems ? [] : [...notes.map((n) => n.title), ...board.notes.map((n) => n.text)]),
    ];
    return new Map(
      labels.map((label) => [
        label,
        roman(label.slice(0, 100), { pattern: 'first', toneType: 'none', separator: '' }).toLowerCase(),
      ]),
    );
  }, [roman, notes, board.notes, status.unlocked, ui.hideItems]);
  useEffect(() => {
    let live = true;
    inform('');
    setIp('');
    if (needle === 'ip')
      void invoke<string>('quick_utility', { kind: 'ip', text: '' })
        .then((value) => {
          if (live) setIp(value);
        })
        .catch(() => {
          if (live) inform('未找到当前 IPv4 地址');
        });
    return () => {
      live = false;
    };
  }, [needle]);
  const answer = calculate(needle);
  useEffect(() => {
    show([]);
    if (!status.unlocked || !needle || ui.hideItems || quickPin || answer || needle === 'ip') return;
    let live = true;
    const timer = setTimeout(() => {
      void invoke<typeof results>('list_quick_notes', { search: needle })
        .then((rows) => {
          if (live) show(rows.filter((n) => n.excerpt));
        })
        .catch(() => {});
    }, 100);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [needle, status.unlocked, ui.hideItems]);
  function toggle(a: string) {
    const next = fixed.includes(a) ? fixed.filter((v) => v !== a) : [a, ...fixed];
    pin(next);
    try {
      localStorage.setItem('roc:commands', JSON.stringify(next));
    } catch {}
  }
  const commands: [string, string, LucideIcon, string][] = [
    ['新建随手记', 'newnote', NotebookPen, mac ? '⌘ N' : 'Ctrl N'],
    ['新建便签', 'newpin', Pin, ''],
    [
      '开始区域截图',
      'capture',
      Scan,
      displayCaptureShortcut(status.settings.capture?.shortcut || defaultCapturePreferences.shortcut, mac),
    ],
    ['窗口截图', 'capture-window', AppWindow, ''],
    ['整屏截图', 'capture-full', Maximize, ''],
    ['滚动长图', 'capture-scroll', GalleryVerticalEnd, ''],
    ['提取文字 OCR', 'capture-ocr', ScanText, ''],
    ['编辑剪贴板图片', 'capture-clipboard', Clipboard, ''],
    ['剪贴板图片钉图', 'float-clipboard', Pin, ''],
    ['显示或隐藏所有贴图', 'float-toggle', Eye, ''],
    ...(mac ? [['切换 VPN', 'vpn-switch', HeartPulse, 'VPN'] as [string, string, LucideIcon, string]] : []),
    ...sections.map(
      (s, i) => [s.text, s.tab, s.icon, (mac ? '⌘ ' : 'Ctrl ') + (i + 1)] as [string, string, LucideIcon, string],
    ),
    ...(ui.hideItems || !status.unlocked ? [] : notes).map(
      (n) => [n.title || '未命名随手记', 'note:' + n.id, FileText, '随手记'] as [string, string, LucideIcon, string],
    ),
    ...(status.unlocked && !ui.hideItems ? results : [])
      .filter((n) => !notes.some((t) => t.id === n.id && t.title.toLowerCase().includes(needle)))
      .map(
        (n) =>
          [(n.title || '未命名') + ' · ' + n.excerpt, 'note:' + n.id, FileText, '正文'] as [
            string,
            string,
            LucideIcon,
            string,
          ],
      ),
    ...(ui.hideItems || !status.unlocked ? [] : board.notes).map(
      (n) => [n.text, 'copy:' + n.id, Copy, '复制便签'] as [string, string, LucideIcon, string],
    ),
  ];
  const rank = (id: string) =>
    (needle && aliases[id]?.includes(needle) ? 100 : 0) + (fixed.includes(id) ? 30 : 0) + (scores[id] || 0);
  const filtered = commands
    .filter(([label, id]) => {
      const group = id.startsWith('copy:') ? '便签' : id.startsWith('note:') ? '随手记' : '命令';
      if (noteSearch ? group !== '随手记' : kind !== '全部' && group !== kind) return false;
      return (
        label.toLowerCase().includes(needle) ||
        aliases[id]?.includes(needle) ||
        (needle.length > 1 && initials.get(label)?.includes(needle))
      );
    })
    .sort((a, b) => rank(b[1]) - rank(a[1]))
    .slice(0, 50);
  if (!noteSearch && (kind === '全部' || kind === '命令')) {
    if (quickPin) filtered.unshift(['置顶便签 · ' + quickPin, 'quick:pin', Pin, '回车创建']);
    if (answer) filtered.unshift([answer, 'quick:answer', Calculator, '复制结果']);
    if (ip && needle === 'ip') filtered.unshift([ip, 'quick:ip', Wifi, '复制本机 IPv4']);
  }
  function match(label: string) {
    const i = label.toLowerCase().indexOf(needle);
    if (i < 0 || !needle) return label.slice(0, 95);
    return (
      <>
        {i > 25 ? '…' : ''}
        {label.slice(Math.max(0, i - 25), i)}
        <mark>{label.slice(i, i + needle.length)}</mark>
        {label.slice(i + needle.length, i + needle.length + 62)}
      </>
    );
  }
  useEffect(() => {
    list.current?.children[cursor]?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);
  useEffect(() => {
    setCursor((previous) => Math.min(previous, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);
  function choose(a: string) {
    if (executing) return;
    if (a.startsWith('quick:')) {
      const text = a === 'quick:pin' ? quickPin : a === 'quick:ip' ? ip : answer;
      if (!text) return;
      execute(true);
      void invoke('quick_utility', { kind: a === 'quick:pin' ? 'pin' : 'copy', text })
        .then(close)
        .catch((e) => inform(typeof e === 'string' ? e : '操作失败，请重试'))
        .finally(() => execute(false));
      return;
    }
    recordUse(a);
    if (!standalone) close();
    action(a);
  }
  return (
    <Modal title="" close={close} extra="v-palette">
      <label className="v-row">
        <Search size={20} />
        <input
          autoFocus
          value={q}
          placeholder="搜索功能、便签、随手记，或输入算式…"
          onChange={(e) => {
            setQ(e.target.value);
            setCursor(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (standalone && (mac ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey) {
              const target = e.key.toLowerCase() === 'n' ? 'newnote' : sections[Number(e.key) - 1]?.tab;
              if (target) {
                e.preventDefault();
                choose(target);
                return;
              }
            }
            if (!filtered.length) return;
            if (e.key === 'Enter') choose(filtered[cursor]?.[1] || filtered[0][1]);
            if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
              e.preventDefault();
              setCursor((cursor + (e.key === 'ArrowDown' ? 1 : -1) + filtered.length) % filtered.length);
            }
          }}
        />
        {q && (
          <button
            type="button"
            className="icon"
            aria-label="清空搜索"
            onClick={(e) => {
              setQ('');
              setCursor(0);
              e.currentTarget.parentElement?.querySelector('input')?.focus();
            }}
          >
            <X size={15} />
          </button>
        )}
        <kbd>Esc</kbd>
      </label>
      <div className="v-row six-kinds">
        {['全部', '命令', '随手记', '便签'].map((v) => (
          <button
            key={v}
            className="icon"
            aria-pressed={kind === v}
            onClick={() => {
              filter(v);
              setCursor(0);
            }}
          >
            {v}
          </button>
        ))}
        {ui.hideItems ? <small>隐私模式</small> : standalone && !status.unlocked && <small>已锁定 · 仅显示命令</small>}
      </div>
      <div className="v-commands" ref={list}>
        {filtered.map(([label, a, Icon, key], j) => (
          <div key={a} className="v-row">
            <button className="v-row" aria-current={j === cursor} onClick={() => choose(a)}>
              <Icon size={17} />
              <span>{match(label)}</span>
              {key && <small className="v-end">{key}</small>}
            </button>
            {!a.includes(':') && (
              <button
                className="icon six-pin"
                title={fixed.includes(a) ? '取消置顶命令' : '置顶命令'}
                aria-pressed={fixed.includes(a)}
                onClick={() => toggle(a)}
              >
                <Pin size={14} />
              </button>
            )}
          </div>
        ))}
        {feedback && <p role="alert">{feedback}</p>}
        {!filtered.length && !feedback && (
          <p className="muted">没有匹配项。{ui.hideItems ? '当前已隐藏便签和随手记。' : '试试其他关键词。'}</p>
        )}
      </div>
      <footer className="v-row">
        <img src={logo} width="20" alt="" />
        <span role="status">{filtered.length === 50 ? '前 50 项' : filtered.length + ' 项'}</span>
        {!q && <small>jt 截图 · dt 钉图 · bj 内容 · sj 搜索</small>}
        <kbd className="v-end">↑ ↓</kbd>选择<kbd>↵</kbd>
        {filtered[cursor]?.[1]?.startsWith('quick:') ? '执行' : '打开'}
      </footer>
    </Modal>
  );
}
