import { listNavigation } from './listNavigation';
import { PermissionPage, type Consent } from './Permissions';
import type { CapturePreferences } from './ScreenshotWorkspace';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Archive,
  ExternalLink,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  Info,
  LockKeyhole,
  Palette,
  Pin,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import logo from '../src-tauri/icons/icon.png';
import './settings.css';

import { displayCaptureShortcut } from './ScreenshotWorkspace';
import { sections, mac, type UI, type Tab } from './Workspace';
import { SlidersHorizontal, Keyboard, Scan, HeartPulse, NotebookPen } from 'lucide-react';
const themes = [
  { value: 'obsidian', label: '曜石黑', description: '石墨与雾蓝' },
  { value: 'paper', label: '极简白', description: '瓷白与靛蓝' },
  { value: 'gold_noir', label: '黑金典藏', description: '暖金与炭黑' },
  { value: 'deep_ocean', label: '深海蓝', description: '深蓝与冷光' },
  { value: 'forest', label: '松林绿', description: '松绿与柔光' },
  { value: 'rose_dusk', label: '暮玫瑰', description: '暗紫与玫瑰粉' },
  { value: 'silver_mist', label: '银雾浅', description: '浅银灰与雾光' },
] as const;

export type Appearance = (typeof themes)[number]['value'];
export type SettingsStatus = {
  exists: boolean;
  unlocked: boolean;
  bridgeAvailable: boolean;
  hotkeyAvailable: boolean;
  appVersion: string;
  dataDirectory: string;
  backupFolder: string;
  backgroundImage: { id: string; name: string } | null;
  settings: {
    capture?: CapturePreferences;
    autoPin: boolean;
    browserEnabled: boolean;
    appearance: Appearance;
    lockMinutes: number;
    clipboardSeconds: number;
  };
};

function Card({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="card settings-card">
      <header>
        {icon}
        <h2>{title}</h2>
      </header>
      {children}
    </section>
  );
}

export function ChromeConnection({
  enabled,
  available,
  busy,
  change,
  openFolder,
}: {
  enabled: boolean;
  available: boolean;
  busy: boolean;
  change: () => void;
  openFolder: () => void;
}) {
  return (
    <Card icon={<Globe size={20} />} title="连接 Google Chrome">
      <div className="settings-row">
        <span>
          <strong>本机填充服务</strong>
          <small>保险库解锁后，Chrome 扩展可以填充匹配网站的登录字段。</small>
        </span>
        <span className={'badge ' + (available && enabled ? 'success' : '')}>
          <span className="dot" />
          {!available ? '连接不可用' : enabled ? '已启用' : '未启用'}
        </span>
      </div>
      <ol className="connection-steps">
        <li>启用 Chrome 连接。</li>
        <li>
          打开 <code>chrome://extensions</code> 并开启「开发者模式」。
        </li>
        <li>
          点「加载已解压的扩展程序」，选择 <code>ChromeExtension</code> 文件夹。
        </li>
        <li>解锁保险库，在已保存的 HTTPS 网站上聚焦登录框并选择账号。</li>
      </ol>
      <div className="actions settings-actions">
        <button
          className={enabled ? 'secondary' : 'primary'}
          disabled={busy || (!available && !enabled)}
          onClick={change}
        >
          {enabled ? '停用 Chrome 连接' : '启用 Chrome 连接'}
        </button>
        <button className="secondary" onClick={openFolder}>
          <ExternalLink size={15} />
          打开扩展文件夹
        </button>
      </div>
    </Card>
  );
}

export function SettingsPage<T extends SettingsStatus>({
  openPermission,
  start,
  ui,
  changeUI,
  skin,
  capture,
  status,
  update,
  notify,
  chrome,
  shortcut,
  lock,
  goToVault,
  backgroundUrl,
  updates,
}: {
  openPermission: (c: Consent) => void;
  start: string;
  ui: UI;
  changeUI: (part: Partial<UI>) => void;
  skin: Appearance;
  capture: ReactNode;
  status: T;
  update: (status: T) => void;
  notify: (message: string) => void;
  chrome: ReactNode;
  backgroundUrl?: string;
  shortcut: string;
  lock: () => void;
  goToVault: () => void;
  updates: ReactNode;
}) {
  const [search, query] = useState('');
  const [section, setSection] = useState(start);
  const [busy, setBusy] = useState(false);
  const [restore, setRestore] = useState(false);
  const [restoreError, setRestoreError] = useState('');
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (restore) modal.current?.showModal();
  }, [restore]);
  const settings = status.settings;
  const tabs = [
    ['general', '外观与主题', Palette],
    ['common', '通用', SlidersHorizontal],
    ['shortcuts', '快捷键', Keyboard],
    ['pin', '便签', Pin],
    ['notes', '随手记', NotebookPen],
    ['capture', '截图', Scan],
    ...(mac ? ([['permissions', '系统权限', LockKeyhole]] as const) : []),
    ['security', '保险库安全', ShieldCheck],
    ...(mac ? ([['network', '网络急救箱', HeartPulse]] as const) : []),
    ['browser', '浏览器连接', Globe],
    ['data', '数据管理', Archive],
    ['about', '关于', Info],
  ] as const;

  const keywords: Record<string, string> = {
    general: '主题背景颜色系统水波星光极光流云动效壁纸深浅',
    common: '布局启动隐私工作台快捷入口',
    capture: '标注历史快捷键保存图片钉图滚轮',
    network: '诊断保留VPN',
    notes: '字号',
    permissions: '隐私屏幕录制辅助功能自动化通知授权Tunnelblick',
    security: '锁定复制密码',
    shortcuts: '快捷方式热键快速启动全局面板',
    browser: 'Chrome扩展自动填充',
    data: '备份恢复',
    pin: '剪贴板置顶',
    about: '更新版本',
  };
  const matches = tabs.filter(([id, label]) =>
    (label + keywords[id]).toLowerCase().includes(search.trim().toLowerCase()),
  );

  function openSection(next: string) {
    setSection(next);
    const needle = search.trim().toLowerCase();
    if (!needle) return;
    requestAnimationFrame(() => {
      const rows = Array.from(document.querySelectorAll<HTMLElement>('.settings-content :is(.settings-row,.capture-preferences-row,.settings-swatch,.settings-card h2)'));
      const target = rows.find(row=>row.textContent?.toLowerCase().includes(needle))
        ?? rows.find(row=>/壁纸|水波|星光|动效/.test(needle) && row.textContent?.includes('背景动效'));
      target?.scrollIntoView({block:'center'});
      if (target) {
        target.classList.add('setting-found');
        window.setTimeout(()=>target.classList.remove('setting-found'),2200);
      }
    });
  }
  async function perform<TValue>(command: string, args: Record<string, unknown> = {}, done?: (value: TValue) => void) {
    if (busy) return;
    setBusy(true);
    try {
      const value = await invoke<TValue>(command, args);
      done?.(value);
    } catch (error) {
      const message = typeof error === 'string' ? error : '操作失败，请重试。';
      if (command === 'restore_backup') setRestoreError(message);
      else notify(message);
    } finally {
      setBusy(false);
    }
  }

  function preference(type: 'appearance' | 'lock_minutes' | 'clipboard_seconds', value: Appearance | number) {
    void perform<T>('set_preference', { preference: { type, value } }, update);
  }

  function restoreBackup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setRestoreError('');
    const password = new FormData(form).get('password');
    form.reset();
    void perform<T | null>('restore_backup', { password }, (next) => {
      if (!next) return;
      update(next);
      setRestore(false);
      goToVault();
      notify('已恢复备份，请解锁保险库。');
    });
  }

  return (
    <section className="settings-page">
      <header className="settings-heading">
        <h1>设置</h1>
        <nav className="settings-tabs" onKeyDown={listNavigation} aria-label="设置分类">
          <input
            className="six-setting-search"
            type="search"
            placeholder="搜索设置"
            aria-label="搜索设置"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter' && matches.length) openSection(matches[0][0]);
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                e.currentTarget.parentElement?.querySelector('button')?.focus();
              }
            }}
            value={search}
            onChange={(e) => query(e.target.value)}
          />
          {!matches.length && (
            <p role="status" className="muted">
              没有匹配的设置
            </p>
          )}
          {matches.map(([id, label, Icon]) => (
            <button key={id} aria-pressed={section === id} onClick={() => openSection(id)}>
              <Icon size={15} />
              {label}
            </button>
          ))}
        </nav>
      </header>
      <div className="settings-content" key={section} role="region" aria-label="设置内容" tabIndex={0}>
        <div className="settings-content-inner">
          {section === 'general' && (
            <>
              <Card icon={<Palette size={20} />} title="外观与主题">
                <label className="settings-row">
                  跟随系统深浅模式
                  <input
                    className="switch"
                    type="checkbox"
                    checked={ui.follow}
                    onChange={(e) => changeUI({ follow: e.target.checked, accent: '' })}
                  />
                </label>
                <div className="settings-backgrounds" role="group" aria-label="主题风格">
                  {themes.map(({ value, label, description }) => (
                    <button
                      key={value}
                      className="settings-swatch"
                      aria-label={label}
                      aria-pressed={skin === value}
                      disabled={busy}
                      onClick={() => changeUI({ skin: value, follow: false, accent: '' })}
                    >
                      <span className="settings-theme-preview" data-appearance={value} aria-hidden="true" />
                      <strong>{label}</strong>
                      <small>{description}</small>
                    </button>
                  ))}
                </div>
                <div className="settings-row">
                  强调色
                  <div className="v-row">
                    {[
                      '',
                      ...(['paper', 'silver_mist'].includes(skin)
                        ? ['#2459bf', '#7340ba', '#007660', '#a3451c', '#ab315d']
                        : ['#86b4ff', '#bc9cff', '#5dd8b2', '#ffbb80', '#ff91bc']),
                    ].map((color) => (
                      <button
                        key={color}
                        aria-label={color || '默认颜色'}
                        className="v-accent"
                        style={{ background: color || 'var(--workspace-base)' }}
                        aria-pressed={ui.accent === color}
                        onClick={() => changeUI({ accent: color })}
                      >
                        {!color && '↺'}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="settings-row">
                  半透明侧栏与卡片
                  <input
                    type="checkbox"
                    className="switch"
                    checked={ui.glass}
                    onChange={(e) => changeUI({ glass: e.target.checked })}
                  />
                </label>
              </Card>
              <Card icon={<ImageIcon size={20} />} title="自定义应用背景">
                <label className="settings-row">
                  背景动效
                  <select value={ui.motion} onChange={(e) => changeUI({ motion: e.target.value as UI['motion'] })}>
                    <option value="waves">微澜水波</option>
                    <option value="stars">点点星光</option>
                    <option value="aurora">极光</option>
                    <option value="clouds">流云</option>
                    <option value="off">关闭</option>
                  </select>
                </label>
                {ui.motion!=='off' && <label className="settings-row">动效强度 · {ui.intensity}%
                  <input type="range" min="0" max="100" value={ui.intensity} onChange={e=>changeUI({intensity:+e.target.value})}/>
                </label>}
                <div className="settings-row settings-image-row">
                  <span>
                    <strong>{status.backgroundImage?.name ?? '背景图'}</strong>
                    <small>支持 JPG、PNG、WebP，最大 10 MB。</small>
                  </span>
                  <div className="actions">
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() =>
                        void perform<T | null>('choose_workspace_background', {}, (next) => {
                          if (next) {
                            update(next);
                            notify('背景图已更新。');
                          }
                        })
                      }
                    >
                      <Upload size={15} />
                      {status.backgroundImage ? '更换背景' : '上传背景'}
                    </button>
                    {status.backgroundImage && (
                      <button
                        className="secondary"
                        disabled={busy}
                        onClick={() =>
                          void perform<T>('clear_workspace_background', {}, (next) => {
                            update(next);
                            notify('已清除背景图。');
                          })
                        }
                      >
                        <X size={15} />
                        清除
                      </button>
                    )}
                  </div>
                </div>
                {backgroundUrl && (
                  <>
                    {(['blur', 'shade'] as const).map((k) => (
                      <label className="settings-row" key={k}>
                        {k === 'blur' ? '模糊半径' : '蒙层浓度'} · {ui[k]}
                        {k === 'blur' ? 'px' : '%'}
                        <input
                          type="range"
                          min={0}
                          max={k === 'blur' ? 40 : 100}
                          value={ui[k]}
                          onChange={(e) => changeUI({ [k]: +e.target.value })}
                        />
                      </label>
                    ))}
                  </>
                )}
                {backgroundUrl && (
                  <figure className="settings-image-preview">
                    <img src={backgroundUrl} alt="当前背景图预览" />
                    <figcaption>背景铺满主界面，并根据主题调整蒙层，方便阅读文字。</figcaption>
                  </figure>
                )}
              </Card>
            </>
          )}
          {section === 'common' && (
            <Card icon={<SlidersHorizontal />} title="通用">
              <label className="settings-row">
                工作台称呼
                <input
                  value={ui.name}
                  maxLength={16}
                  placeholder="你的名字"
                  onChange={(e) => changeUI({ name: e.target.value })}
                />
              </label>
              <label className="settings-row">
                启动时打开
                <select value={ui.start} onChange={(e) => changeUI({ start: e.target.value as Tab })}>
                  {sections.map((s) => (
                    <option key={s.tab} value={s.tab}>
                      {s.text}
                    </option>
                  ))}
                </select>
              </label>
              <label className="settings-row">
                隐私模式 · 在工作台和命令搜索隐藏笔记与便签
                <input
                  className="switch"
                  type="checkbox"
                  checked={!!ui.hideItems}
                  onChange={(e) => changeUI({ hideItems: e.target.checked })}
                />
              </label>
              <label className="settings-row">
                工作台优先显示置顶便签
                <input
                  className="switch"
                  type="checkbox"
                  checked={!!ui.reverseLists}
                  onChange={(e) => changeUI({ reverseLists: e.target.checked })}
                />
              </label>
              {['newpin', 'capture', 'vault', mac ? 'network' : 'notes'].map((fallback, i) => (
                <label className="settings-row" key={i}>
                  快捷入口 {i + 1}
                  <select
                    value={ui.shortcuts?.[i] || fallback}
                    onChange={(e) => {
                      const shortcuts = ui.shortcuts?.slice() || [];
                      shortcuts[i] = e.target.value;
                      changeUI({ shortcuts });
                    }}
                  >
                    {[
                      ['newpin', '新建便签'],
                      ['pins', '便签列表'],
                      ['capture', '桌面截图'],
                      ['screenshots', '截图工作区'],
                      ['newnote', '新建随手记'],
                      ['palette', '快速命令'],
                      ['vault', '账号保险库'],
                      mac ? ['network', '网络诊断'] : ['notes', '随手记'],
                    ].map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              <label className="settings-row">
                紧凑布局
                <input
                  className="switch"
                  type="checkbox"
                  checked={ui.compact}
                  onChange={(e) => changeUI({ compact: e.target.checked })}
                />
              </label>
            </Card>
          )}
          {section === 'notes' && (
            <Card icon={<NotebookPen />} title="随手记">
              <label className="settings-row">
                正文字号 · {ui.size} px
                <input
                  type="range"
                  min="12"
                  max="24"
                  value={ui.size}
                  onChange={(e) => changeUI({ size: +e.target.value })}
                />
              </label>
            </Card>
          )}
          {section === 'network' && (
            <Card icon={<HeartPulse />} title="网络急救箱">
              <label className="settings-row">
                <span>
                  诊断记录保留上限<small>下次诊断时生效，超出部分从最早的记录开始删除。</small>
                </span>
                <select value={ui.history} onChange={(e) => changeUI({ history: +e.target.value })}>
                  {[5, 10, 20, 50].map((n) => (
                    <option key={n} value={n}>
                      {n} 组
                    </option>
                  ))}
                </select>
              </label>
            </Card>
          )}
          {section === 'shortcuts' && (
            <Card icon={<Keyboard />} title="快捷键">
              <div className="settings-row">
                <span>全局快速启动<small>{settings.capture?.conflicts?.includes('7') ? '快捷键已被占用，请更换组合。' : '在其他应用中唤起，按 Esc 收起。'}</small></span>
                <kbd>{displayCaptureShortcut(settings.capture?.bindings?.[7] ?? (mac ? 'Alt+Space':'Ctrl+Shift+Space'),mac) || '已停用'}</kbd>
              </div>
              {[
                ['快速命令', 'K'],
                ['新建随手记', 'N'],
                ['按侧栏顺序切换页面', '1 – ' + sections.length],
                ['搜索当前列表', 'F'],
                ['提交新便签', '↵'],
                ['置顶剪贴板', 'Shift V'],
              ].map(([name, key]) => (
                <div className="settings-row" key={name}>
                  {name}
                  <kbd>{key === 'Shift V' ? shortcut : (mac ? '⌘ ' : 'Ctrl ') + key}</kbd>
                </div>
              ))}
              <button className="secondary" onClick={() => setSection('capture')}>
                管理全局快捷键
              </button>
            </Card>
          )}
          {section === 'capture' && capture}
          {mac && section === 'permissions' && <PermissionPage section={setSection} open={openPermission} />}
          {section === 'pin' && (
            <>
              <Card icon={<Pin size={20} />} title="置顶便笺">
                <label className="settings-row">
                  <span>
                    <strong>复制后自动置顶</strong>
                    <small>新复制的文本会显示在便笺中。</small>
                  </span>
                  <input
                    className="switch"
                    type="checkbox"
                    checked={settings.autoPin}
                    disabled={busy}
                    onChange={(event) => void perform<T>('auto_pin', { enabled: event.target.checked }, update)}
                  />
                </label>
                <div className="settings-row">
                  <span>
                    <strong>置顶快捷键</strong>
                    <small>复制资料后按快捷键，即可置顶剪贴板文本。</small>
                  </span>
                  <span>{status.hotkeyAvailable ? <kbd>{shortcut}</kbd> : '快捷键已被占用'}</span>
                </div>
              </Card>
            </>
          )}
          {section === 'security' && (
            <>
              <Card icon={<ShieldCheck size={20} />} title="保险库安全">
                <label className="settings-row">
                  <span>
                    <strong>自动锁定</strong>
                    <small>保险库闲置达到所选时长后锁定。</small>
                  </span>
                  <select
                    value={settings.lockMinutes}
                    disabled={busy}
                    onChange={(event) => preference('lock_minutes', Number(event.target.value))}
                  >
                    {[1, 5, 10, 15, 30].map((value) => (
                      <option key={value} value={value}>
                        {value} 分钟
                      </option>
                    ))}
                  </select>
                </label>
                <label className="settings-row">
                  <span>
                    <strong>登录信息剪贴板清理</strong>
                    <small>到时清理由 ROC Dove 写入、仍留在剪贴板上的登录信息。</small>
                  </span>
                  <select
                    value={settings.clipboardSeconds}
                    disabled={busy}
                    onChange={(event) => preference('clipboard_seconds', Number(event.target.value))}
                  >
                    {[15, 30, 60].map((value) => (
                      <option key={value} value={value}>
                        {value} 秒
                      </option>
                    ))}
                  </select>
                </label>
                {status.unlocked && (
                  <div className="settings-actions">
                    <button className="secondary" onClick={lock}>
                      <LockKeyhole size={15} />
                      立即锁定
                    </button>
                  </div>
                )}
              </Card>
            </>
          )}
          {section === 'browser' && chrome}
          {section === 'data' && (
            <>
              <Card icon={<FolderOpen size={20} />} title="备份目录">
                <p className="settings-path">{status.backupFolder || '正在读取目录…'}</p>
                <div className="actions settings-actions">
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      void perform<T | null>('choose_backup_directory', {}, (next) => {
                        if (next) {
                          update(next);
                          notify('备份目录已更新。');
                        }
                      })
                    }
                  >
                    <FolderOpen size={15} />
                    更换目录
                  </button>
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() => void perform('open_settings_folder', { folder: 'backup' })}
                  >
                    打开备份目录
                  </button>
                </div>
              </Card>
              <Card icon={<Archive size={20} />} title="加密备份">
                <div className="settings-row">
                  <span>
                    <strong>创建备份</strong>
                    <small>将当前保险库以加密文件保存到备份目录。</small>
                  </span>
                  <button
                    className="primary"
                    disabled={busy || !status.exists}
                    onClick={() =>
                      void perform<string>('create_backup', {}, (path) => {
                        notify('已创建加密备份 ' + path.split(/[\\/]/).at(-1));
                      })
                    }
                  >
                    立即备份
                  </button>
                </div>
                <div className="settings-row">
                  <span>
                    <strong>从备份恢复</strong>
                    <small>
                      {status.exists ? '可在尚未创建保险库的设备上恢复。' : '选择备份文件，输入备份时使用的主密码。'}
                    </small>
                  </span>
                  <button
                    className="secondary"
                    disabled={busy || status.exists}
                    onClick={() => {
                      setRestoreError('');
                      setRestore(true);
                    }}
                  >
                    恢复备份
                  </button>
                </div>
              </Card>
              <Card icon={<FolderOpen size={20} />} title="本机数据">
                <p className="settings-path">{status.dataDirectory || '正在读取目录…'}</p>
                <div className="settings-actions">
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() => void perform('open_settings_folder', { folder: 'data' })}
                  >
                    打开数据目录
                  </button>
                </div>
              </Card>
            </>
          )}
          {section === 'about' && (
            <Card icon={<Info size={20} />} title="关于 ROC Dove">
              <div className="settings-app">
                <img src={logo} alt="" />
                <div>
                  <strong>ROC Dove</strong>
                  <p>屏幕置顶便笺与本机账号保险库</p>
                </div>
              </div>
              <div className="settings-row">
                <strong>当前版本</strong>
                <span>{status.appVersion ? 'v' + status.appVersion : '—'}</span>
              </div>
              {updates}
            </Card>
          )}
        </div>
      </div>
      {restore && (
        <dialog
          ref={modal}
          className="settings-dialog"
          onCancel={(event) => {
            if (busy) event.preventDefault();
            else setRestore(false);
          }}
        >
          <form onSubmit={restoreBackup}>
            <h2>恢复加密备份</h2>
            <label>
              备份主密码
              <input autoFocus type="password" name="password" autoComplete="off" required maxLength={1024} />
            </label>
            {restoreError && (
              <p className="error" role="alert">
                {restoreError}
              </p>
            )}
            <div className="actions">
              <button type="button" className="secondary" disabled={busy} onClick={() => setRestore(false)}>
                取消
              </button>
              <button className="primary" disabled={busy}>
                选择备份文件
              </button>
            </div>
          </form>
        </dialog>
      )}
    </section>
  );
}
