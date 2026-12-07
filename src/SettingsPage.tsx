import type { CapturePreferences } from './ScreenshotWorkspace';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Archive, ExternalLink, FolderOpen, Globe, Image as ImageIcon, Info, LockKeyhole, Palette, Pin, ShieldCheck, Upload, X } from 'lucide-react';
import logo from '../src-tauri/icons/icon.png';
import { AppUpdates } from './AppUpdates';
import './settings.css';

const themes = [
  { value: 'gold_noir', label: '金曜黑', description: '暖金与炭黑' },
  { value: 'deep_ocean', label: '深海蓝', description: '深蓝与冷光' },
  { value: 'forest', label: '森林绿', description: '松绿与柔光' },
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

type Section = 'general' | 'browser' | 'data' | 'about';

function Card({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return <section className="card settings-card">
    <header>{icon}<h2>{title}</h2></header>
    {children}
  </section>;
}

export function ChromeConnection({ enabled, available, busy, change, openFolder }: {
  enabled: boolean; available: boolean; busy: boolean; change: () => void; openFolder: () => void;
}) {
  return <Card icon={<Globe size={20}/>} title="连接 Google Chrome">
    <div className="settings-row">
      <span><strong>本机填充服务</strong><small>保险库解锁后，Chrome 扩展可以填充匹配网站的登录字段。</small></span>
      <span className={'badge ' + (available && enabled ? 'success' : '')}><span className="dot"/>
        {!available ? '连接不可用' : enabled ? '已启用' : '未启用'}</span>
    </div>
    <ol className="connection-steps">
      <li>启用 Chrome 连接。</li>
      <li>打开 <code>chrome://extensions</code> 并开启「开发者模式」。</li>
      <li>点「加载已解压的扩展程序」，选择 <code>ChromeExtension</code> 文件夹。</li>
      <li>解锁保险库，在已保存的 HTTPS 网站上聚焦登录框并选择账号。</li>
    </ol>
    <div className="actions settings-actions">
      <button className={enabled ? 'secondary' : 'primary'} disabled={busy || (!available && !enabled)} onClick={change}>
        {enabled ? '停用 Chrome 连接' : '启用 Chrome 连接'}
      </button>
      <button className="secondary" onClick={openFolder}><ExternalLink size={15}/>打开扩展文件夹</button>
    </div>
  </Card>;
}

export function SettingsPage<T extends SettingsStatus>({ status, update, notify, chrome, shortcut, lock, goToVault, backgroundUrl }: {
  status: T; update: (status: T) => void; notify: (message: string) => void;
  chrome: ReactNode; backgroundUrl?: string; shortcut: string; lock: () => void; goToVault: () => void;
}) {
  const [section, setSection] = useState<Section>('general');
  const [busy, setBusy] = useState(false);
  const [restore, setRestore] = useState(false);
  const [restoreError, setRestoreError] = useState('');
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (restore) modal.current?.showModal();
  }, [restore]);
  const settings = status.settings;
  const tabs = [
    ['general', '通用'], ['browser', '浏览器连接'], ['data', '数据管理'], ['about', '关于'],
  ] as const;

  async function perform<TValue>(command: string, args: Record<string, unknown> = {}, done?: (value: TValue) => void) {
    if (busy) return;
    setBusy(true);
    try { const value = await invoke<TValue>(command, args); done?.(value); }
    catch (error) {
      const message = typeof error === 'string' ? error : '操作失败，请重试。';
      if (command === 'restore_backup') setRestoreError(message); else notify(message);
    }
    finally { setBusy(false); }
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
    void perform<T | null>('restore_backup', { password }, next => {
      if (!next) return;
      update(next);
      setRestore(false);
      goToVault();
      notify('已恢复备份，请解锁保险库。');
    });
  }

  return <section className="settings-page">
    <header className="settings-heading">
      <h1>设置</h1>
      <nav className="settings-tabs" aria-label="设置分类">
        {tabs.map(([id, label]) => <button key={id} aria-pressed={section === id}
          onClick={() => setSection(id)}>{label}</button>)}
      </nav>
    </header>
    <div className="settings-content" key={section} role="region" aria-label="设置内容" tabIndex={0}>
      <div className="settings-content-inner">
        {section === 'general' && <>
          <Card icon={<Palette size={20}/>} title="外观主题">
            <div className="settings-backgrounds" role="group" aria-label="主题风格">
              {themes.map(({ value, label, description }) => <button key={value} className="settings-swatch"
                aria-label={label} aria-pressed={settings.appearance === value} disabled={busy} onClick={() => preference('appearance', value)}>
                <span className="settings-theme-preview" data-appearance={value} aria-hidden="true"/>
                <strong>{label}</strong><small>{description}</small>
              </button>)}
            </div>
          </Card>
          <Card icon={<ImageIcon size={20}/>} title="自定义应用背景">
            <div className="settings-row settings-image-row">
              <span><strong>{status.backgroundImage?.name ?? '背景图'}</strong><small>支持 JPG、PNG、WebP，最大 10 MB。</small></span>
              <div className="actions">
                <button className="secondary" disabled={busy} onClick={() => void perform<T | null>('choose_workspace_background', {}, next => {
                  if (next) { update(next); notify('背景图已更新。'); }
                })}><Upload size={15}/>{status.backgroundImage ? '更换背景' : '上传背景'}</button>
                {status.backgroundImage && <button className="secondary" disabled={busy}
                  onClick={() => void perform<T>('clear_workspace_background', {}, next => { update(next); notify('已清除背景图。'); })}>
                  <X size={15}/>清除
                </button>}
              </div>
            </div>
            {backgroundUrl && <figure className="settings-image-preview">
              <img src={backgroundUrl} alt="当前背景图预览"/>
              <figcaption>背景铺满主界面，并根据主题调整蒙层，方便阅读文字。</figcaption>
            </figure>}
          </Card>
          <Card icon={<Pin size={20}/>} title="置顶便笺">
            <label className="settings-row"><span><strong>复制后自动置顶</strong><small>新复制的文本会显示在便笺中。</small></span>
              <input className="switch" type="checkbox" checked={settings.autoPin} disabled={busy}
                onChange={event => void perform<T>('auto_pin', { enabled: event.target.checked }, update)}/>
            </label>
            <div className="settings-row"><span><strong>置顶快捷键</strong><small>复制资料后按快捷键，即可置顶剪贴板文本。</small></span>
              <span>{status.hotkeyAvailable ? <kbd>{shortcut}</kbd> : '快捷键已被占用'}</span>
            </div>
          </Card>
          <Card icon={<ShieldCheck size={20}/>} title="保险库安全">
            <label className="settings-row"><span><strong>自动锁定</strong><small>保险库闲置达到所选时长后锁定。</small></span>
              <select value={settings.lockMinutes} disabled={busy} onChange={event => preference('lock_minutes', Number(event.target.value))}>
                {[1, 5, 10, 15, 30].map(value => <option key={value} value={value}>{value} 分钟</option>)}
              </select>
            </label>
            <label className="settings-row"><span><strong>登录信息剪贴板清理</strong><small>到时清理由 ROC Dove 写入、仍留在剪贴板上的登录信息。</small></span>
              <select value={settings.clipboardSeconds} disabled={busy} onChange={event => preference('clipboard_seconds', Number(event.target.value))}>
                {[15, 30, 60].map(value => <option key={value} value={value}>{value} 秒</option>)}
              </select>
            </label>
            {status.unlocked && <div className="settings-actions"><button className="secondary" onClick={lock}><LockKeyhole size={15}/>立即锁定</button></div>}
          </Card>
        </>}
        {section === 'browser' && chrome}
        {section === 'data' && <>
          <Card icon={<FolderOpen size={20}/>} title="备份目录">
            <p className="settings-path">{status.backupFolder || '正在读取目录…'}</p>
            <div className="actions settings-actions">
              <button className="secondary" disabled={busy} onClick={() => void perform<T | null>('choose_backup_directory', {}, next => {
                if (next) { update(next); notify('备份目录已更新。'); }
              })}><FolderOpen size={15}/>更换目录</button>
              <button className="secondary" disabled={busy} onClick={() => void perform('open_settings_folder', { folder: 'backup' })}>打开备份目录</button>
            </div>
          </Card>
          <Card icon={<Archive size={20}/>} title="加密备份">
            <div className="settings-row"><span><strong>创建备份</strong><small>将当前保险库以加密文件保存到备份目录。</small></span>
              <button className="primary" disabled={busy || !status.exists} onClick={() => void perform<string>('create_backup', {}, path => {
                notify('已创建加密备份 ' + path.split(/[\\/]/).at(-1));
              })}>立即备份</button>
            </div>
            <div className="settings-row"><span><strong>从备份恢复</strong><small>{status.exists ? '可在尚未创建保险库的设备上恢复。' : '选择备份文件，输入备份时使用的主密码。'}</small></span>
              <button className="secondary" disabled={busy || status.exists} onClick={() => { setRestoreError(''); setRestore(true); }}>恢复备份</button>
            </div>
          </Card>
          <Card icon={<FolderOpen size={20}/>} title="本机数据">
            <p className="settings-path">{status.dataDirectory || '正在读取目录…'}</p>
            <div className="settings-actions"><button className="secondary" disabled={busy} onClick={() => void perform('open_settings_folder', { folder: 'data' })}>打开数据目录</button></div>
          </Card>
        </>}
        {section === 'about' && <Card icon={<Info size={20}/>} title="关于 ROC Dove">
          <div className="settings-app"><img src={logo} alt=""/><div><strong>ROC Dove</strong><p>屏幕置顶便笺与本机账号保险库</p></div></div>
          <div className="settings-row"><strong>当前版本</strong><span>{status.appVersion ? 'v' + status.appVersion : '—'}</span></div>
          <AppUpdates currentVersion={status.appVersion}/>
        </Card>}
      </div>
    </div>
    {restore && <dialog ref={modal} className="settings-dialog" onCancel={event => { if (busy) event.preventDefault(); else setRestore(false); }}>
      <form onSubmit={restoreBackup}>
        <h2>恢复加密备份</h2>
        <label>备份主密码<input autoFocus type="password" name="password" autoComplete="off" required maxLength={1024}/></label>
        {restoreError && <p className="error" role="alert">{restoreError}</p>}
        <div className="actions">
          <button type="button" className="secondary" disabled={busy} onClick={() => setRestore(false)}>取消</button>
          <button className="primary" disabled={busy}>选择备份文件</button>
        </div>
      </form>
    </dialog>}
  </section>;
}
