import { PermissionDialog, type Consent } from './Permissions';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Plus,
  Keyboard,
  X,
  NotebookPen,
  Pin,
  Scan,
  LockKeyholeOpen,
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
import {
  bindingNames,
  displayCaptureShortcut,
  ScreenshotWorkspace,
  defaultCapturePreferences,
} from './ScreenshotWorkspace';
import { ScreenshotOverlay } from './ScreenshotOverlay';
import { ChromeConnection, SettingsPage, type SettingsStatus } from './SettingsPage';
import { AppUpdateDialog, AppUpdates, useAppUpdates } from './AppUpdates';
import { QuickNotes } from './QuickNotes';
import { NetworkRecovery } from './NetworkRecovery';
import './themes.css';
import './desktop.css';
import { AmbientBackground } from './AmbientBackground';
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
import './workspace-design.css';

type Status = SettingsStatus & VaultData & { pinEnabled?: boolean };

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
  const [creating, setCreating] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);
  const [pinDraft, setPinDraft] = useState('');
  const [pinError, setPinError] = useState('');
  const [newPin, setNewPin] = useState(false);
  const [request, setRequest] = useState('');
  const [summary, setSummary] = useState<NetworkSummary>();
  const [light, setLight] = useState(() => matchMedia('(prefers-color-scheme: light)').matches);
  const [switchRequest, openSwitch] = useState(0);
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
    if(a==='vpn-switch' && mac){go('network');openSwitch(n=>n+1);return;}
    if (a === 'palette') {
      setPalette(true);
      return;
    }
    if (a === 'newpin') {
      setPinError('');
      setNewPin(true);
      return;
    }
    if (a === 'float-toggle' || a === 'float-clipboard') {
      void perform('float_tool', { action: a.slice(6) });
      return;
    }
    if (a === 'capture' || a.startsWith('capture-')) {
      void perform('capture_from_workspace', { mode: a === 'capture' ? 'region' : a.slice(8) });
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
      const destination = /^[1-9]$/.test(e.key) ? sections[Number(e.key) - 1] : undefined;
      if (destination) {
        e.preventDefault();
        go(destination.tab);
        return;
      }
      if (e.key.toLowerCase() === 'f' && ['notes', 'pins', 'settings'].includes(tab)) {
        const field = Array.from(document.querySelectorAll<HTMLInputElement>('main input[type="search"]:enabled')).find(
          (input) => input.getClientRects().length,
        );
        if (field?.getClientRects().length) {
          e.preventDefault();
          field.focus();
          field.select();
        }
      }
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
  const [dismissedKeys, dismissKeys] = useState('');
  const conflicts = status.settings.capture?.conflicts ?? [];
  const conflictId = conflicts.join(',');
  const [notice, setNotice] = useState('');
  const [browserBusy, setBrowserBusy] = useState(false);
  const pinShortcut = displayCaptureShortcut(status.settings.capture?.bindings?.[0] ?? 'Alt+Shift+V', mac);

  useNativeEvent<Status>('vault-changed', (next) => {
    if (!next.unlocked) {
      setPinDraft('');
      setNewPin(false);
      setPalette(false);
      setRequest('');
    }
    setStatus(next);
  });
  useNativeEvent<string>('note-save-error', setNotice);
  const [consent, setConsent] = useState<Consent | null>(null);
  useNativeEvent<string>('permission-needed', (mode) =>
    setConsent(mode === 'automation' ? { kind: 'automation' } : { kind: 'screen', mode }),
  );
  useNativeEvent<string>('shot-skipped', setNotice);
  useNativeEvent('screenshot-copied', () => setNotice('截图已复制'));
  useNativeEvent<string>('ocr-note', (text) => {
    if (document.querySelector('dialog[open]')) {
      setNotice('请关闭当前对话框后重新转入随手记。');
      return;
    }
    setRequest('ocr:' + text);
    go('notes');
  });
  useNativeEvent<string>('launcher-action', (command) => {
    if (document.querySelector('dialog[open]')) {
      setNotice('请先完成或关闭当前对话框，再执行快速命令。');
      return;
    }
    action(command);
  });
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

  async function unlock(password: string, confirmation: string, mode: string, pin: string, repeat: string) {
    setStatus(await invoke<Status>('unlock', { password, confirmation, mode, pin, repeat }));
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
  const data = {
    togglePrivacy: () => changeUI({ hideItems: !ui.hideItems }),
    board: pinBoard,
    go,
    action,
    status,
    notes: recent,
    summary,
    ui,
  };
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
      title={entry.text + '  ' + (mac ? '⌘' : 'Ctrl+') + (sections.findIndex((s) => s.tab === entry.tab) + 1)}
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
          '--ambient-strength': ui.intensity / 100,
          '--v-shade': ui.shade + '%',
          '--v-body': ui.size + 'px',
          ...(accent ? { '--blue': accent, '--accent-on': isLight ? 'white' : '#12171e' } : {}),
        } as React.CSSProperties
      }
      data-custom-background={backgroundUrl ? '' : undefined}
    >
      <div className="workspace-backdrop" aria-hidden="true">
        {backgroundUrl && <img src={backgroundUrl} alt="" />}
        <AmbientBackground effect={ui.intensity === 0 ? 'off' : ui.motion} />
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
        <button
          className="primary create-anywhere"
          onClick={() => setCreating(true)}
          title="快速新建"
          aria-label="快速新建"
        >
          <Plus size={17} />
          <span className="rail-label">新建</span>
        </button>
        <nav aria-label="工作区">
          <div className="v-group rail-label">工作空间</div>
          {sections.slice(0, 4).map(nav)}
          <div className="v-group rail-label">实用工具</div>
          {sections.slice(4, -1).map(nav)}
        </nav>
        {nav(sections[sections.length - 1])}
        <button className="v-profile v-row" title="快速命令" onClick={() => setPalette(true)}>
          <span className="v-avatar">{ui.name.trim().slice(0, 2) || 'RD'}</span>
          <span className="rail-label">
            {displayName}
            <small>v{status.appVersion || '0.8.0'}</small>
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
            {status.unlocked ? <LockKeyholeOpen size={17} /> : <LockKeyhole size={17} />}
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
          {conflictId && conflictId !== dismissedKeys && tab !== 'settings' && !notice && (
            <div role="status" className="key-alert v-row">
              <Keyboard size={17} />
              <span>
                {conflicts[0] === 'region' ? '区域截图' : bindingNames[Number(conflicts[0])]}
                {conflicts.length > 1 ? '等 ' + conflicts.length + ' 个快捷键被占用' : '快捷键被占用'}
              </span>
              <button
                className="icon"
                onClick={() => {
                  go('settings');
                  setPrefTab('shortcuts');
                }}
              >
                去处理
              </button>
              <button className="icon" aria-label="关闭快捷键提醒" onClick={() => dismissKeys(conflictId)}>
                <X size={14} />
              </button>
            </div>
          )}
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
          {tab === 'pins' && (
            <PinWorkspace
              board={pinBoard}
              autoPin={status.settings.autoPin}
              create={() => action('newpin')}
              toggleAutoPin={setAutoPin}
              openVault={() => go('vault')}
              shortcut={
                !conflicts.includes('0') ? (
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
              writeNote={(text) => {
                setRequest('ocr:' + text);
                go('notes');
              }}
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
              <VaultAccess
                key={String(status.pinEnabled)}
                pinEnabled={!!status.pinEnabled}
                exists={status.exists}
                unlock={unlock}
              />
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
            <VaultAccess
              key={String(status.pinEnabled)}
              pinEnabled={!!status.pinEnabled}
              exists={status.exists}
              unlock={unlock}
              purpose="notes"
            />
          )}
          {mac && <NetworkRecovery switchRequest={switchRequest} onSummary={setSummary} limit={ui.history} active={tab === 'network'} />}
          {tab === 'settings' && (
            <SettingsPage
              openPermission={setConsent}
              start={prefTab}
              ui={ui}
              changeUI={changeUI}
              skin={skin}
              capture={(shortcutsOnly) => (
                <ScreenshotWorkspace
                  shortcutsOnly={shortcutsOnly}
                  settings={status.settings.capture ?? defaultCapturePreferences}
                  mac={mac}
                  update={(capture) =>
                    setStatus((prev) => ({
                      ...prev,
                      hotkeyAvailable: !!capture.bindings?.[0] && !capture.conflicts?.includes('0'),
                      settings: { ...prev.settings, capture },
                    }))
                  }
                />
              )}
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
      {creating && (
        <Modal title="快速新建" close={() => setCreating(false)} extra="create-dialog">
          {(
            [
              ['newnote', NotebookPen, '新建随手记', status.unlocked ? '打开编辑器，加密保存' : '解锁保险库后开始记录'],
              ['newpin', Pin, '新建便签', '写一段文字，置顶到桌面'],
              ['capture', Scan, '区域截图', '框选屏幕并继续标注'],
            ] as const
          ).map(([id, Icon, name, hint]) => (
            <button
              key={id}
              className="v-row create-option"
              onClick={() => {
                setCreating(false);
                action(id);
              }}
            >
              <Icon size={21} />
              <span>
                {name}
                <small>{hint}</small>
              </span>
              <ChevronRight size={16} className="v-end" />
            </button>
          ))}
        </Modal>
      )}
      {palette && <Palette {...data} close={() => setPalette(false)} />}
      {newPin && (
        <Modal title="新建便签" close={() => !pinBusy && setNewPin(false)}>
          <form
            className="v-compose"
            onSubmit={(e) => {
              e.preventDefault();
              const text = String(new FormData(e.currentTarget).get('text') || '');
              if (pinBusy) return;
              if (!text.trim()) return setPinError('请输入便签内容。');
              setPinError('');
              setPinBusy(true);
              void invoke('create_pin', { text })
                .then(() => {
                  setPinDraft('');
                  setNewPin(false);
                  setNotice('已置顶便签');
                })
                .catch((error) => setPinError(message(error)))
                .finally(() => setPinBusy(false));
            }}
          >
            {pinError && (
              <p className="vault-access-error" role="alert">
                {pinError}
              </p>
            )}
            <textarea
              name="text"
              value={pinDraft}
              onChange={(event) => setPinDraft(event.target.value)}
              readOnly={pinBusy}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              placeholder="输入要临时置顶的内容…"
              autoFocus
              required
              maxLength={50000}
            />
            <div className="v-row">
              <small>草稿在锁定或退出时清除。</small>
              {pinDraft && (
                <button className="icon" type="button" disabled={pinBusy} onClick={() => setPinDraft('')}>
                  清空草稿
                </button>
              )}
              <button className="primary v-end" disabled={pinBusy}>
                置顶便签 <kbd>{mac ? '⌘' : 'Ctrl'} ↵</kbd>
              </button>
            </div>
          </form>
        </Modal>
      )}
      {updates.confirming && (
        <AppUpdateDialog
          key={updates.confirming.version}
          updates={updates}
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
