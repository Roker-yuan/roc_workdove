import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Globe, KeyRound, LockKeyhole, PanelLeftClose, PanelLeftOpen, Pin, Settings, ShieldCheck } from 'lucide-react';
import logo from '../src-tauri/icons/icon.png';
import './style.css';
import { VaultWorkspace, type VaultData } from './VaultWorkspace';
import './vault.css';
import { FloatingNotes, PinWorkspace, emptyPinBoard, type PinBoard } from './PinWorkspace';
import { ChromeConnection, SettingsPage, type SettingsStatus } from './SettingsPage';

type Tab = 'pins' | 'vault' | 'browser' | 'settings';
type Status = SettingsStatus & VaultData;

const desktop = '__TAURI_INTERNALS__' in window;
const windowLabel = desktop ? getCurrentWindow().label : 'main';
const empty: Status = {
  exists: false, unlocked: false, hotkeyAvailable: true, bridgeAvailable: true,
  appVersion: '', dataDirectory: '', backupFolder: '',
  settings: { autoPin: false, browserEnabled: false, appearance: 'default', lockMinutes: 10, clipboardSeconds: 30 }, entries: [], spaces: [], trash: [], trashVerified: false,
};
const sections = [
  { tab: 'pins', text: '置顶便笺', icon: Pin },
  { tab: 'vault', text: '账号保险库', icon: KeyRound },
  { tab: 'browser', text: '浏览器连接', icon: Globe },
] as const;
const mac = navigator.platform.toLowerCase().includes('mac');
const railPreferenceKey = 'workdove:rail-collapsed';

function useNativeEvent<T>(name: string, update: (value: T) => void) {
  const handler = useRef(update);
  useEffect(() => { handler.current = update; }, [update]);
  useEffect(() => {
    if (!desktop) return;
    const subscription = listen<T>(name, ({ payload }) => handler.current(payload));
    void subscription.catch(error => console.error('Unable to subscribe to desktop updates', error));
    return () => { void subscription.then(unlisten => unlisten(), () => {}); };
  }, [name]);
}

function message(error: unknown) {
  return typeof error === 'string' ? error : error instanceof Error ? error.message : '连接中断，请重试。';
}

function Banner({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <header className="page-heading"><div><h1>{title}</h1><p>{description}</p></div>{action}</header>;
}

function App() {
  const [tab, setTab] = useState<Tab>('pins');
  const [railCollapsed, setRailCollapsed] = useState(() => {
    try { return localStorage.getItem(railPreferenceKey) === 'true'; }
    catch { return false; }
  });
  const [status, setStatus] = useState(empty);
  const pinBoard = usePinBoard();
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [browserBusy, setBrowserBusy] = useState(false);
  const lookAndFeel = mac ? 'Option' : 'Alt';

  useNativeEvent<Status>('vault-changed', setStatus);
  useNativeEvent('open-pin-vault', () => setTab('vault'));
  useEffect(() => {
    if (!desktop) return;
    void invoke<Status>('state').then(setStatus).catch(error => setNotice(message(error)));
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 5200);
    return () => clearTimeout(timer);
  }, [notice]);

  async function perform<T>(name: string, args?: Record<string, unknown>, update?: (value: T) => void) {
    if (!desktop) return;
    try { const value = await invoke<T>(name, args); update?.(value); }
    catch (error) { setNotice(message(error)); }
  }

  async function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get('master') ?? '');
    const confirmation = String(fields.get('confirmation') ?? '');
    setSaving(true);
    form.reset();
    await perform<Status>('unlock', { password, confirmation }, setStatus);
    setSaving(false);
  }

  function toggleRail() {
    const collapsed = !railCollapsed;
    setRailCollapsed(collapsed);
    try { localStorage.setItem(railPreferenceKey, String(collapsed)); }
    catch { /* Keep the preference for this window when storage is unavailable. */ }
  }

  const browserEnabled = status.settings.browserEnabled;
  const chrome = <ChromeConnection enabled={browserEnabled} available={status.bridgeAvailable} busy={browserBusy}
    change={async () => {
      setBrowserBusy(true);
      await perform<Status>('browser', { enabled: !browserEnabled }, setStatus);
      setBrowserBusy(false);
    }} openFolder={() => perform('extension_folder')}/>;
  const railToggleLabel = railCollapsed ? '展开菜单栏' : '收起菜单栏';

  function setAutoPin(enabled: boolean) {
    void perform<Status>('auto_pin', { enabled }, setStatus);
  }

  return <div className="workspace" data-rail-collapsed={railCollapsed} data-appearance={status.settings.appearance}>
    <aside className="rail">
      <div className="rail-header">
        <div className="brand"><img src={logo} alt=""/><span className="rail-label">WorkDove</span></div>
        <button className="rail-toggle" type="button" aria-label={railToggleLabel} title={railToggleLabel}
          aria-expanded={!railCollapsed} aria-controls="workspace-navigation" onClick={toggleRail}>
          {railCollapsed ? <PanelLeftOpen size={17}/> : <PanelLeftClose size={17}/>}
        </button>
      </div>
      <nav id="workspace-navigation" aria-label="工作区">{sections.map(section =>
        <button key={section.tab} className="nav-item" aria-label={section.text}
          title={railCollapsed ? section.text : undefined} aria-current={section.tab === tab ? 'page' : undefined}
          onClick={() => { setTab(section.tab); setNotice(''); }}>
          <section.icon size={17} strokeWidth={1.8}/><span className="rail-label">{section.text}</span>
        </button>
      )}
        <button className="nav-item rail-settings" aria-label="设置" title={railCollapsed ? '设置' : undefined}
          aria-current={tab === 'settings' ? 'page' : undefined} onClick={() => { setTab('settings'); setNotice(''); }}>
          <Settings size={17} strokeWidth={1.8}/><span className="rail-label">设置</span>
        </button>
      </nav>
    </aside>
    <main className={tab === 'pins' ? "main pin-main" : tab === 'vault' && status.unlocked ? "main vault-main" : "main"}>
      {notice && <p className="notice" role="status">{notice}</p>}
      {tab === 'pins' && <PinWorkspace board={pinBoard} autoPin={status.settings.autoPin}
        toggleAutoPin={setAutoPin} openVault={() => setTab('vault')}
        shortcut={status.hotkeyAvailable ? <span className="pin-shortcut" aria-label={lookAndFeel + ' Shift V'}>
          <kbd>{lookAndFeel}</kbd><kbd>Shift</kbd><kbd>V</kbd>
        </span> : <small className="muted">快捷键已被占用</small>}/>}
      {tab === 'vault' && (status.unlocked
        ? <VaultWorkspace status={status} clipboardSeconds={status.settings.clipboardSeconds} update={setStatus} lock={() => perform('lock_vault')}/>
        : <>
        <Banner title="账号保险库" description="网站账号加密存储在本机。解锁后可查看、编辑或在 Chrome 填充。"
          action={<span className="badge"><LockKeyhole size={13}/>已锁定</span>}/>
        <form className="card narrow" onSubmit={unlock}>
          <div className="tile"><ShieldCheck size={21}/></div>
          <h2>{status.exists ? '解锁保险库' : '创建保险库'}</h2>
          <p className="muted">{status.exists ? '输入主密码以访问保存的账号。' : '设置至少 6 个字符的主密码。请妥善保管，丢失后无法找回。'}</p>
          <label>主密码<input name="master" required maxLength={1024} type="password" autoComplete="off"/></label>
          {!status.exists && <label>确认主密码<input name="confirmation" required maxLength={1024} type="password" autoComplete="off"/></label>}
          <button className="primary" disabled={saving}>{status.exists ? '解锁' : '创建并解锁'}</button>
        </form>
      </>)}
      {tab === 'browser' && <>
        <Banner title="浏览器连接" description="用 Chrome 扩展从本机保险库填充当前网站的登录字段。"
          action={<span className={'badge ' + (browserEnabled ? 'success' : '')}><span className="dot"/>
            {!status.bridgeAvailable ? '连接不可用' : browserEnabled ? '已启用' : '未启用'}</span>}/>
        {chrome}
      </>}
      {tab === 'settings' && <SettingsPage status={status} update={setStatus} notify={setNotice} chrome={chrome}
        shortcut={lookAndFeel + ' + Shift + V'} lock={() => perform('lock_vault')} goToVault={() => setTab('vault')}/>}
    </main>
  </div>;
}

function usePinBoard() {
  const [board, setBoard] = useState(emptyPinBoard);
  useNativeEvent<PinBoard>('pin-board-changed', setBoard);
  useEffect(() => {
    if (desktop) void invoke<PinBoard>('pin_board').then(setBoard).catch(error => console.error('Unable to load pin board', error));
  }, []);
  return board;
}

function FloatingWindow() {
  const board = usePinBoard();
  const [lastPin, setLastPin] = useState(0);
  useNativeEvent('show-active-pins', () => setLastPin(value => value + 1));
  return <FloatingNotes board={board} lastPin={lastPin}/>;
}

createRoot(document.getElementById('root')!).render(windowLabel === 'pins' ? <FloatingWindow/> : <App/>);
