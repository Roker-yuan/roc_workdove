import { PermissionDialog, type Consent } from './Permissions';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  PanelLeft,
  Search,
  Sun,
  Moon,
  ChevronRight,
  ChevronLeft,
  LockKeyhole,
  Command,
  type LucideIcon,
} from 'lucide-react';
import logo from '../src-tauri/icons/icon.png';
import './style.css';
import { VaultWorkspace, type VaultData } from './VaultWorkspace';
import { VaultAccess } from './VaultAccess';
import './vault.css';
import { FloatingNotes, PinWorkspace, emptyPinBoard, type PinBoard } from './PinWorkspace';
import { displayCaptureShortcut, ScreenshotWorkspace, defaultCapturePreferences } from './ScreenshotWorkspace';
import { ScreenshotOverlay } from './ScreenshotOverlay';
import { ChromeConnection, SettingsPage, type SettingsStatus } from './SettingsPage';
import { AppUpdateDialog, AppUpdates, useAppUpdates } from './AppUpdates';
import { QuickNotes } from './QuickNotes';
import { NetworkRecovery } from './NetworkRecovery';
import './themes.css';
import './desktop.css';
import {
  Home,
  Palette,
  Modal,
  mac,
  sections,
  initialUI,
  useRecent,
  type Tab,
  type UI,
  type NetworkSummary,
} from './Workspace';
import { CaptureGallery } from './CaptureGallery';

type Status = SettingsStatus & VaultData;

const desktop = '__TAURI_INTERNALS__' in window;
const windowLabel = desktop ? getCurrentWindow().label : 'main';
const empty: Status = {
  exists: false,
  unlocked: false,
  hotkeyAvailable: true,
  bridgeAvailable: true,
  appVersion: '',
  dataDirectory: '',
  backupFolder: '',
  backgroundImage: null,
  settings: { autoPin: false, browserEnabled: false, appearance: 'gold_noir', lockMinutes: 10, clipboardSeconds: 30 },
  entries: [],
  spaces: [],
  trash: [],
  trashVerified: false,
};
const railPreferenceKey = 'workdove:rail-collapsed';

function useNativeEvent<T>(name: string, update: (value: T) => void) {
  const handler = useRef(update);
  useEffect(() => {
    handler.current = update;
  }, [update]);
  useEffect(() => {
    if (!desktop) return;
    const subscription = listen<T>(name, ({ payload }) => handler.current(payload));
    void subscription.catch((error) => console.error('Unable to subscribe to desktop updates', error));
    return () => {
      void subscription.then(
        (unlisten) => unlisten(),
        () => {},
      );
    };
  }, [name]);
}

function message(error: unknown) {
  return typeof error === 'string' ? error : error instanceof Error ? error.message : '连接中断，请重试。';
}

function App() {
  const [ui, setUI] = useState(initialUI);
  const [tab, setTab] = useState<Tab>(ui.start);
  const back = useRef<Tab[]>([]),
    forward = useRef<Tab[]>([]);
  const [palette, setPalette] = useState(false);
  const [newPin, setNewPin] = useState(false);
  const [request, setRequest] = useState('');
  const [summary, setSummary] = useState<NetworkSummary>();
  const [light, setLight] = useState(() => matchMedia('(prefers-color-scheme: light)').matches);
  const [prefTab, setPrefTab] = useState('general');
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: light)');
    const change = () => setLight(mq.matches);
    mq.addEventListener('change', change);
    return () => mq.removeEventListener('change', change);
  }, []);
  function changeUI(part: Partial<UI>) {
    const next = { ...ui, ...part };
    if (part.skin || part.accent !== undefined) {
      const lightMode = ['paper', 'silver_mist'].includes(part.skin || skin);
      if (lightMode) {
        next.lightSkin = part.skin || skin;
        next.lightAccent = next.accent;
      } else {
        next.darkSkin = part.skin || skin;
        next.darkAccent = next.accent;
      }
    }
    setUI(next);
    try {
      localStorage.setItem('roc:ui5', JSON.stringify(next));
    } catch {
      setNotice('无法保存界面设置。');
    }
  }
  function go(next: Tab, travel = false) {
    if (!travel && next !== tab) {
      back.current.push(tab);
      forward.current = [];
    }
    if (next === 'notes') setNotesVisited(true);
    else setRequest('');
    if (next === 'settings') setPrefTab('general');
    setTab(next);
    setNotice('');
  }
  function travel(stack: Tab[], other: Tab[]) {
    const next = stack.pop();
    if (next) {
      other.push(tab);
      go(next, true);
    }
  }
  function action(a: string) {
    if (a === 'palette') {
      setPalette(true);
      return;
    }
    if (a === 'newpin') {
      setNewPin(true);
      return;
    }
    if (a === 'capture') {
      void perform('capture_from_workspace', { mode: 'region' });
      return;
    }
    if (a.startsWith('copy:')) {
      void perform('copy_pin', { id: a.slice(5) }, () => setNotice('已复制便签'));
      return;
    }
    if (a === 'newnote' || a.startsWith('note:')) {
      setRequest(a);
      go('notes');
      return;
    }
    go(a as Tab);
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.target instanceof HTMLElement && e.target.closest('.capture-key')) return;
      if (
        e.isComposing ||
        !(e.metaKey || e.ctrlKey) ||
        e.shiftKey ||
        e.altKey ||
        document.querySelector('dialog[open]')
      )
        return;
      if (e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette(true);
      }
      if (e.key.toLowerCase() === 'n') {
        e.preventDefault();
        action('newnote');
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  const [notesVisited, setNotesVisited] = useState(ui.start === 'notes');
  const [railCollapsed, setRailCollapsed] = useState(() => {
    try {
      return localStorage.getItem(railPreferenceKey) === 'true';
    } catch {
      return false;
    }
  });
  const [status, setStatus] = useState(empty);
  useEffect(() => {
    document.querySelector('.desktop5 .main')?.scrollTo(0, 0);
  }, [tab]);
  const updates = useAppUpdates(desktop && windowLabel === 'main');
  const pinBoard = usePinBoard();
  const backgroundId = status.backgroundImage?.id;
  const [background, setBackground] = useState<{ id: string; url: string }>();
  const backgroundUrl = background && background.id === backgroundId ? background.url : undefined;
  const [notice, setNotice] = useState('');
  const [browserBusy, setBrowserBusy] = useState(false);
  const pinShortcut = displayCaptureShortcut(status.settings.capture?.bindings?.[0] ?? 'Alt+Shift+V', mac);

  useNativeEvent<Status>('vault-changed', setStatus);
  useNativeEvent<string>('note-save-error', setNotice);
  const [consent, setConsent] = useState<Consent | null>(null);
  useNativeEvent<string>('permission-needed', (mode) =>
    setConsent(mode === 'automation' ? { kind: 'automation' } : { kind: 'screen', mode }),
  );
  useNativeEvent<string>('shot-skipped', setNotice);
  useNativeEvent('screenshot-copied', () => setNotice('截图已复制'));
  useNativeEvent('open-pin-vault', () => go('vault'));
  useEffect(() => {
    if (!desktop) return;
    void invoke<Status>('state')
      .then(setStatus)
      .catch((error) => setNotice(message(error)));
  }, []);
  useEffect(() => {
    if (!backgroundId) {
      setBackground(undefined);
      return;
    }
    let active = true;
    void invoke<string | null>('get_workspace_background', { id: backgroundId })
      .then((url) => {
        if (active && url) setBackground({ id: backgroundId, url });
      })
      .catch((error) => {
        if (active) setNotice(message(error));
      });
    return () => {
      active = false;
    };
  }, [backgroundId]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 5200);
    return () => clearTimeout(timer);
  }, [notice]);

  async function perform<T>(name: string, args?: Record<string, unknown>, update?: (value: T) => void) {
    if (!desktop) return;
    try {
      const value = await invoke<T>(name, args);
      update?.(value);
    } catch (error) {
      setNotice(message(error));
    }
  }

  async function unlock(password: string, confirmation: string) {
    setStatus(await invoke<Status>('unlock', { password, confirmation }));
  }

  function toggleRail() {
    const collapsed = !railCollapsed;
    setRailCollapsed(collapsed);
    try {
      localStorage.setItem(railPreferenceKey, String(collapsed));
    } catch {
      /* Keep the preference for this window when storage is unavailable. */
    }
  }

  const browserEnabled = status.settings.browserEnabled;
  const chrome = (
    <ChromeConnection
      enabled={browserEnabled}
      available={status.bridgeAvailable}
      busy={browserBusy}
      change={async () => {
        setBrowserBusy(true);
        await perform<Status>('browser', { enabled: !browserEnabled }, setStatus);
        setBrowserBusy(false);
      }}
      openFolder={() => perform('extension_folder')}
    />
  );
  const railToggleLabel = railCollapsed ? '展开菜单栏' : '收起菜单栏';

  function setAutoPin(enabled: boolean) {
    void perform<Status>('auto_pin', { enabled }, setStatus);
  }

  const recent = useRecent(tab === 'home' || palette, status.unlocked);
  const data = { board: pinBoard, go, action, status, notes: recent, summary, ui };
  const skin = ui.follow
    ? light
      ? ui.lightSkin || 'paper'
      : ui.darkSkin || 'obsidian'
    : (ui.skin ?? (status.settings.appearance === 'gold_noir' ? 'obsidian' : status.settings.appearance));
  const isLight = skin === 'paper' || skin === 'silver_mist';
  const accent = ui.follow ? (isLight ? ui.lightAccent : ui.darkAccent) : ui.accent;
  const label = sections.find((s) => s.tab === tab)?.text;
  const category = tab === 'settings' ? '偏好设置' : tab === 'vault' || tab === 'network' ? '实用工具' : '工作空间';
  const nav = (entry: { tab: Tab; text: string; icon: LucideIcon }) => (
    <button
      key={entry.tab}
      className={'nav-item ' + (entry.tab === 'settings' ? 'rail-settings' : '')}
      title={entry.text}
      aria-label={entry.text}
      aria-current={tab === entry.tab ? 'page' : undefined}
      onClick={() => go(entry.tab)}
    >
      <entry.icon size={18} strokeWidth={1.75} />
      <span className="rail-label">{entry.text}</span>
      {entry.tab === 'network' && summary && (
        <i className={'dot v-end ' + (summary.title.includes('待') ? '' : summary.bad ? 'gold' : 'green')} />
      )}
    </button>
  );
  const displayName = ui.name.trim() || '本地工作区';
  return (
    <div
      className="workspace desktop5"
      data-rail-collapsed={railCollapsed}
      data-appearance={skin}
      data-glass={ui.glass}
      data-density={ui.compact ? 'tight' : 'normal'}
      data-mac={mac}
      style={
        {
          '--v-blur': ui.blur + 'px',
          '--v-shade': ui.shade + '%',
          '--v-body': ui.size + 'px',
          ...(accent ? { '--blue': accent, '--accent-on': isLight ? 'white' : '#12171e' } : {}),
        } as React.CSSProperties
      }
      data-custom-background={backgroundUrl ? '' : undefined}
    >
      <div className="workspace-backdrop" aria-hidden="true">
        {backgroundUrl && <img src={backgroundUrl} alt="" />}
      </div>
      <aside className="rail">
        <div className="v-rail-head" data-tauri-drag-region>
          <button className="icon" title={railToggleLabel} aria-label={railToggleLabel} onClick={toggleRail}>
            <PanelLeft size={16} />
          </button>
        </div>
        <div className="brand" data-tauri-drag-region>
          <img src={logo} alt="" />
          <span className="rail-label">ROC Dove</span>
        </div>
        <nav aria-label="工作区">
          <div className="v-group rail-label">工作空间</div>
          {sections.slice(0, 4).map(nav)}
          <div className="v-group rail-label">实用工具</div>
          {sections.slice(4).map(nav)}
        </nav>
        <button className="v-profile v-row" title="快速命令" onClick={() => setPalette(true)}>
          <span className="v-avatar">{ui.name.trim().slice(0, 2) || 'RD'}</span>
          <span className="rail-label">
            {displayName}
            <small>v{status.appVersion || '0.6.3'}</small>
          </span>
          <Command className="rail-label v-end" size={14} />
        </button>
      </aside>
      <div className="v-window">
        <header className="v-top v-row" data-tauri-drag-region>
          <button
            className="icon"
            title="后退"
            disabled={!back.current.length}
            onClick={() => travel(back.current, forward.current)}
          >
            <ChevronLeft size={17} />
          </button>
          <button
            className="icon"
            title="前进"
            disabled={!forward.current.length}
            onClick={() => travel(forward.current, back.current)}
          >
            <ChevronRight size={17} />
          </button>
          <span className="v-breadcrumb" data-tauri-drag-region>
            {category}
            <ChevronRight size={13} />
            {label}
          </span>
          <button className="v-search v-row v-end" onClick={() => setPalette(true)}>
            <Search size={15} />
            搜索或输入命令<kbd className="v-end">{mac ? '⌘' : 'Ctrl'} K</kbd>
          </button>
          <button
            className="icon"
            title="切换深浅模式"
            onClick={() =>
              changeUI({
                skin: isLight ? ui.darkSkin || 'obsidian' : ui.lightSkin || 'paper',
                follow: false,
                accent: (isLight ? ui.darkAccent : ui.lightAccent) || '',
              })
            }
          >
            {isLight ? <Moon size={17} /> : <Sun size={17} />}
          </button>
          <button
            className="icon"
            title={status.unlocked ? '锁定保险库' : '打开保险库'}
            onClick={() => (status.unlocked ? void perform('lock_vault') : go('vault'))}
          >
            <LockKeyhole size={17} />
          </button>
        </header>
        <main
          key="workspace"
          className={
            'main ' +
            (tab === 'vault'
              ? status.unlocked
                ? 'vault-main'
                : 'vault-access-main'
              : tab === 'notes'
                ? status.unlocked
                  ? 'quick-notes-main'
                  : 'vault-access-main'
                : tab === 'pins'
                  ? 'pin-main'
                  : tab + '-main')
          }
        >
          {tab === 'home' && <Home {...data} />}
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
          {tab === 'pins' && (
            <PinWorkspace
              board={pinBoard}
              autoPin={status.settings.autoPin}
              create={() => setNewPin(true)}
              toggleAutoPin={setAutoPin}
              openVault={() => go('vault')}
              shortcut={
                status.hotkeyAvailable ? (
                  <span className="pin-shortcut">
                    <kbd>{pinShortcut || '已停用'}</kbd>
                  </span>
                ) : (
                  <small className="muted">快捷键已被占用</small>
                )
              }
            />
          )}
          {tab === 'screenshots' && (
            <CaptureGallery
              prefs={status.settings.capture ?? defaultCapturePreferences}
              notify={setNotice}
              preferences={() => {
                go('settings');
                setPrefTab('capture');
              }}
            />
          )}
          {tab === 'vault' &&
            (status.unlocked ? (
              <VaultWorkspace
                status={status}
                clipboardSeconds={status.settings.clipboardSeconds}
                update={setStatus}
                lock={() => perform('lock_vault')}
              />
            ) : (
              <VaultAccess exists={status.exists} unlock={unlock} />
            ))}
          {notesVisited && status.unlocked && (
            <QuickNotes
              request={request}
              handled={() => setRequest('')}
              active={tab === 'notes'}
              lock={() => void perform('lock_vault')}
            />
          )}
          {tab === 'notes' && !status.unlocked && (
            <VaultAccess exists={status.exists} unlock={unlock} purpose="notes" />
          )}
          {mac && <NetworkRecovery onSummary={setSummary} limit={ui.history} active={tab === 'network'} />}
          {tab === 'settings' && (
            <SettingsPage
              openPermission={setConsent}
              start={prefTab}
              ui={ui}
              changeUI={changeUI}
              skin={skin}
              capture={
                <ScreenshotWorkspace
                  settings={status.settings.capture ?? defaultCapturePreferences}
                  mac={mac}
                  update={(capture) =>
                    setStatus((prev) => ({
                      ...prev,
                      hotkeyAvailable: !capture.conflicts?.includes('0'),
                      settings: { ...prev.settings, capture },
                    }))
                  }
                />
              }
              status={status}
              update={setStatus}
              notify={setNotice}
              chrome={chrome}
              backgroundUrl={backgroundUrl}
              shortcut={pinShortcut || '已停用'}
              lock={() => perform('lock_vault')}
              goToVault={() => go('vault')}
              updates={<AppUpdates updates={updates} />}
            />
          )}
        </main>
      </div>
      {consent && (
        <PermissionDialog notify={setNotice} key={consent.kind} request={consent} close={() => setConsent(null)} />
      )}
      {palette && <Palette {...data} close={() => setPalette(false)} />}
      {newPin && (
        <Modal title="新建便签" close={() => setNewPin(false)}>
          <form
            className="v-compose"
            onSubmit={(e) => {
              e.preventDefault();
              const text = String(new FormData(e.currentTarget).get('text') || '');
              if (text.trim())
                void perform('create_pin', { text }, () => {
                  setNewPin(false);
                  setNotice('已置顶便签');
                });
            }}
          >
            <textarea name="text" placeholder="输入要临时置顶的内容…" autoFocus required maxLength={50000} />
            <div className="v-row">
              <small>本次运行有效，收藏后可加密保存。</small>
              <button className="primary v-end">置顶便签</button>
            </div>
          </form>
        </Modal>
      )}
      {updates.confirming && (
        <AppUpdateDialog
          currentVersion={status.appVersion}
          update={updates.confirming}
          dismiss={() => updates.setConfirming(undefined)}
        />
      )}
    </div>
  );
}

function usePinBoard() {
  const [board, setBoard] = useState(emptyPinBoard);
  useNativeEvent<PinBoard>('pin-board-changed', setBoard);
  useEffect(() => {
    if (desktop)
      void invoke<PinBoard>('pin_board')
        .then(setBoard)
        .catch((error) => console.error('Unable to load pin board', error));
  }, []);
  return board;
}

function FloatingWindow() {
  const board = usePinBoard();
  const [lastPin, setLastPin] = useState(0);
  useNativeEvent('show-active-pins', () => setLastPin((value) => value + 1));
  return <FloatingNotes board={board} lastPin={lastPin} />;
}

createRoot(document.getElementById('root')!).render(
  windowLabel === 'screenshot-overlay' ? (
    <ScreenshotOverlay mac={mac} />
  ) : windowLabel === 'pins' ? (
    <FloatingWindow />
  ) : (
    <App />
  ),
);
