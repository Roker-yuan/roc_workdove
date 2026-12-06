import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Globe, KeyRound, PanelLeftClose, PanelLeftOpen, Pin, Scan, Settings } from 'lucide-react';
import logo from '../src-tauri/icons/icon.png';
import './style.css';
import { VaultWorkspace, type VaultData } from './VaultWorkspace';
import { VaultAccess } from './VaultAccess';
import './vault.css';
import { FloatingNotes, PinWorkspace, emptyPinBoard, type PinBoard } from './PinWorkspace';
import { ScreenshotWorkspace, defaultCapturePreferences } from './ScreenshotWorkspace';
import { ScreenshotOverlay } from './ScreenshotOverlay';
import { ScreenshotFloat } from './ScreenshotFloat';
import { ChromeConnection, SettingsPage, type SettingsStatus } from './SettingsPage';
import './themes.css';

type Tab = 'pins' | 'screenshots' | 'vault' | 'browser' | 'settings';
type Status = SettingsStatus & VaultData;

const desktop = '__TAURI_INTERNALS__' in window;
const windowLabel = desktop ? getCurrentWindow().label : 'main';
const empty: Status = {
  exists: false, unlocked: false, hotkeyAvailable: true, bridgeAvailable: true,
  appVersion: '', dataDirectory: '', backupFolder: '', backgroundImage: null,
  settings: { autoPin: false, browserEnabled: false, appearance: 'gold_noir', lockMinutes: 10, clipboardSeconds: 30 }, entries: [], spaces: [], trash: [], trashVerified: false,
};
const sections = [
  { tab: 'pins', text: '置顶便笺', icon: Pin },
  { tab: 'screenshots', text: '截图', icon: Scan },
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
  const backgroundId = status.backgroundImage?.id;
  const [background, setBackground] = useState<{ id: string; url: string }>();
  const backgroundUrl = background && background.id === backgroundId ? background.url : undefined;
  const [notice, setNotice] = useState('');
  const [browserBusy, setBrowserBusy] = useState(false);
  const lookAndFeel = mac ? 'Option' : 'Alt';

  useNativeEvent<Status>('vault-changed', setStatus);
  useNativeEvent('screenshot-copied', () => setNotice('截图已复制'));
  useNativeEvent('open-pin-vault', () => setTab('vault'));
  useEffect(() => {
    if (!desktop) return;
    void invoke<Status>('state').then(setStatus).catch(error => setNotice(message(error)));
  }, []);
  useEffect(() => {
    if (!backgroundId) {
      setBackground(undefined);
      return;
    }
    let active = true;
    void invoke<string | null>('get_workspace_background', { id: backgroundId }).then(url => {
      if (active && url) setBackground({ id: backgroundId, url });
    }).catch(error => { if (active) setNotice(message(error)); });
    return () => { active = false; };
  }, [backgroundId]);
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

  async function unlock(password: string, confirmation: string) {
    setStatus(await invoke<Status>('unlock', { password, confirmation }));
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

  return <div className="workspace" data-rail-collapsed={railCollapsed} data-appearance={status.settings.appearance}
    data-custom-background={backgroundUrl ? '' : undefined}>
    <div className="workspace-backdrop" aria-hidden="true">{backgroundUrl && <img src={backgroundUrl} alt=""/>}</div>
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
    <main className={tab === 'pins' ? "main pin-main" : tab === 'vault' ? (status.unlocked ? "main vault-main" : "main vault-access-main") : tab === 'settings' ? "main settings-main" : tab === 'screenshots' ? "main screenshot-main" : "main"}>
      {notice && <p className="notice" role="status">{notice}</p>}
      {tab === 'pins' && <PinWorkspace board={pinBoard} autoPin={status.settings.autoPin}
        toggleAutoPin={setAutoPin} openVault={() => setTab('vault')}
        shortcut={status.hotkeyAvailable ? <span className="pin-shortcut" aria-label={lookAndFeel + ' Shift V'}>
          <kbd>{lookAndFeel}</kbd><kbd>Shift</kbd><kbd>V</kbd>
        </span> : <small className="muted">快捷键已被占用</small>}/>}
      {tab === 'screenshots' && <ScreenshotWorkspace settings={status.settings.capture ?? defaultCapturePreferences} mac={mac}
        update={capture => setStatus(previous => ({ ...previous, settings: { ...previous.settings, capture } }))}/>}
      {tab === 'vault' && (status.unlocked
        ? <VaultWorkspace status={status} clipboardSeconds={status.settings.clipboardSeconds} update={setStatus} lock={() => perform('lock_vault')}/>
        : <VaultAccess exists={status.exists} unlock={unlock}/>)}
      {tab === 'browser' && <>
        <Banner title="浏览器连接" description="用 Chrome 扩展从本机保险库填充当前网站的登录字段。"
          action={<span className={'badge ' + (browserEnabled ? 'success' : '')}><span className="dot"/>
            {!status.bridgeAvailable ? '连接不可用' : browserEnabled ? '已启用' : '未启用'}</span>}/>
        {chrome}
      </>}
      {tab === 'settings' && <SettingsPage status={status} update={setStatus} notify={setNotice} chrome={chrome} backgroundUrl={backgroundUrl}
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

createRoot(document.getElementById('root')!).render(
  windowLabel === 'screenshot-overlay' ? <ScreenshotOverlay mac={mac}/> : windowLabel === 'pins' ? <FloatingWindow/> : windowLabel.startsWith('screenshot-float-') ? <ScreenshotFloat/> : <App/>,
);
