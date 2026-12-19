import { useEffect, useState, type KeyboardEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { FolderOpen, Focus, Keyboard, Save, Volume2 } from 'lucide-react';
import './screenshots.css';

export type ScreenshotPreview = { width: number; height: number; frames: number; url: string };
export type CapturePreferences = {
  shortcut: string;
  format: 'png' | 'jpg';
  prefix: string;
  folder: string | null;
  sound: boolean;
  copyFeedback: boolean;
  historyEnabled?: boolean;
};
export const defaultCapturePreferences: CapturePreferences = {
  shortcut: 'Alt+Shift+S',
  format: 'png',
  prefix: 'ROC Dove',
  folder: null,
  sound: false,
  copyFeedback: true,
};

function shortcutFromEvent(event: KeyboardEvent<HTMLInputElement>) {
  const key = /^Key[A-Z]$|^Digit[0-9]$/.test(event.code)
    ? event.code.slice(-1)
    : /^F([1-9]|1[0-9]|20)$/.test(event.code)
      ? event.code
      : '';
  const modifiers = [
    event.ctrlKey && 'Ctrl',
    event.altKey && 'Alt',
    event.shiftKey && 'Shift',
    event.metaKey && 'Super',
  ].filter(Boolean);
  return modifiers.length >= 2 && key ? [...modifiers, key].join('+') : '';
}

export function displayCaptureShortcut(shortcut: string, mac: boolean) {
  return shortcut
    .split('+')
    .map((key) => (key === 'Super' ? (mac ? 'Command' : 'Win') : key === 'Alt' && mac ? 'Option' : key))
    .join(' + ');
}

export function ScreenshotWorkspace({
  settings,
  update,
  mac,
}: {
  settings: CapturePreferences;
  update: (settings: CapturePreferences) => void;
  mac: boolean;
}) {
  const [prefix, setPrefix] = useState(settings.prefix);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => setPrefix(settings.prefix), [settings.prefix]);

  async function run(action: () => Promise<CapturePreferences | null>) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      const value = await action();
      if (value) update(value);
    } catch (reason) {
      setNotice(typeof reason === 'string' ? reason : '无法保存截图偏好。');
    } finally {
      setBusy(false);
    }
  }

  function change(type: string, value?: string | boolean) {
    return run(() => invoke('set_screenshot_preference', { preference: { type, value } }));
  }

  return (
    <section className="capture-preferences" aria-label="截图偏好设置">
      <header className="capture-preferences-header">
        <span className="capture-preferences-icon">
          <Focus size={23} />
        </span>
        <div>
          <h1>截图偏好设置</h1>
          <p>从菜单栏或全局快捷键打开桌面截图。</p>
        </div>
      </header>
      <section className="capture-preferences-card" aria-labelledby="capture-trigger">
        <h2 id="capture-trigger">
          <Keyboard size={19} />
          唤起截图
        </h2>
        <div className="capture-preferences-row">
          <div>
            <label htmlFor="capture-shortcut">全局快捷键</label>
            <small>滚动截图时，再按一次结束采集。</small>
          </div>
          <input
            id="capture-shortcut"
            className="capture-key"
            readOnly
            disabled={busy}
            value={recording ? '请按下快捷键…' : displayCaptureShortcut(settings.shortcut, mac)}
            onFocus={() => setRecording(true)}
            onBlur={() => setRecording(false)}
            onKeyDown={(event) => {
              if (event.key === 'Tab') return;
              event.preventDefault();
              if (event.key === 'Escape') {
                event.currentTarget.blur();
                return;
              }
              const combination = shortcutFromEvent(event);
              if (combination) {
                event.currentTarget.blur();
                void change('shortcut', combination);
              } else if (!['Shift', 'Control', 'Meta', 'Alt'].includes(event.key))
                setNotice('请组合至少两个修饰键，再按字母、数字或功能键。');
            }}
          />
        </div>
      </section>
      <section className="capture-preferences-card" aria-labelledby="capture-output">
        <h2 id="capture-output">
          <Save size={19} />
          文件保存
        </h2>
        <div className="capture-preferences-row">
          <span id="capture-format">图片格式</span>
          <div className="capture-segmented" role="group" aria-labelledby="capture-format">
            {(['png', 'jpg'] as const).map((format) => (
              <button
                key={format}
                className="secondary compact"
                aria-pressed={settings.format === format}
                disabled={busy}
                onClick={() => void change('format', format)}
              >
                {format.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
        <form
          className="capture-preferences-row"
          onSubmit={(event) => {
            event.preventDefault();
            void change('prefix', prefix);
          }}
        >
          <div>
            <label htmlFor="capture-prefix">文件名前缀</label>
            <small>保存时自动附加时间戳。</small>
          </div>
          <div className="actions">
            <input
              id="capture-prefix"
              value={prefix}
              onChange={(event) => setPrefix(event.target.value)}
              maxLength={50}
            />
            <button className="secondary compact" disabled={busy || prefix === settings.prefix}>
              应用
            </button>
          </div>
        </form>
        <div className="capture-preferences-row">
          <div>
            <strong>保存位置</strong>
            <small title={settings.folder ?? undefined}>{settings.folder ?? '保存时询问'}</small>
          </div>
          <div className="actions">
            <button
              className="secondary compact"
              disabled={busy}
              onClick={() => void run(() => invoke('choose_screenshot_folder'))}
            >
              <FolderOpen size={16} />
              选取文件夹
            </button>
            {settings.folder && (
              <button className="secondary compact" disabled={busy} onClick={() => void change('clear_folder')}>
                重置
              </button>
            )}
          </div>
        </div>
      </section>
      <section className="capture-preferences-card" aria-labelledby="capture-feedback">
        <h2 id="capture-feedback">
          <Volume2 size={19} />
          操作反馈
        </h2>
        <label className="capture-preferences-row">
          <span>
            保留本次运行的截图历史<small>关闭后立即清空历史，磁盘文件不受影响。</small>
          </span>
          <input
            type="checkbox"
            disabled={busy}
            checked={settings.historyEnabled !== false}
            onChange={(e) => void change('history_enabled', e.target.checked)}
          />
        </label>
        <label className="capture-preferences-row">
          复制和保存提示音
          <input
            type="checkbox"
            disabled={busy}
            checked={settings.sound}
            onChange={(event) => void change('sound', event.target.checked)}
          />
        </label>
        <label className="capture-preferences-row">
          在 ROC Dove 主窗口提示复制成功
          <input
            type="checkbox"
            disabled={busy}
            checked={settings.copyFeedback}
            onChange={(event) => void change('copy_feedback', event.target.checked)}
          />
        </label>
      </section>
      {notice && (
        <p className="capture-preferences-error" role="alert">
          {notice}
        </p>
      )}
    </section>
  );
}
