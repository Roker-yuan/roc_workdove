import {ToolOrder} from './ToolOrder';
import { useEffect, useState, type KeyboardEvent } from 'react';
import { listen } from '@tauri-apps/api/event';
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
  bindings?: string[];
  conflicts?: string[];
  afterCapture?: string;
  retainDays?: number;
  thumbnail?: boolean;
  sensitivity?: number;
  hiddenMenu?: string[];
};
export const bindingNames = [
  '置顶剪贴板文本',
  '智能窗口截图',
  '滚动长图',
  '提取文字',
  '剪贴板图片钉图',
  '隐藏 / 显示所有贴图',
  '重复上次选区',
  '全局快速启动',
];
export const defaultBindings = ['V', 'A', 'W', 'T', 'P', 'H', 'R'].map((k) => 'Alt+Shift+' + k);
export const defaultCapturePreferences: CapturePreferences = {
  shortcut: 'Alt+Shift+S',
  format: 'png',
  prefix: 'ROC Dove',
  folder: null,
  sound: false,
  copyFeedback: true,
};

function shortcutFromEvent(event: KeyboardEvent<HTMLInputElement>) {
  const key =
    event.code === 'Space'
      ? 'Space'
      : /^Key[A-Z]$|^Digit[0-9]$/.test(event.code)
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
  return (modifiers.length >= 2 || (key === 'Space' && event.altKey)) && key ? [...modifiers, key].join('+') : '';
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
  shortcutsOnly,
}: {
  shortcutsOnly: boolean;
  settings: CapturePreferences;
  update: (settings: CapturePreferences) => void;
  mac: boolean;
}) {
  const [editing, record] = useState(-1);
  const [prefix, setPrefix] = useState(settings.prefix);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [savedKey, setSavedKey] = useState('');
  useEffect(() => {
    if (!notice && !savedKey) return;
    const timer = window.setTimeout(
      () => {
        setNotice('');
        setSavedKey('');
      },
      notice ? 6000 : 3000,
    );
    return () => clearTimeout(timer);
  }, [notice, savedKey]);
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window) || (!recording && editing === -1)) return;
    const sub = listen('shortcut-conflict', () => setNotice('该组合已绑定，请先解除原快捷键或换一组。'));
    void invoke('shortcut_recording', { enabled: true }).catch(() => {});
    return () => {
      void invoke('shortcut_recording', { enabled: false }).catch(() => {});
      void sub.then(
        (off) => off(),
        () => {},
      );
    };
  }, [recording, editing]);
  useEffect(() => setPrefix(settings.prefix), [settings.prefix]);

  async function run(action: () => Promise<CapturePreferences | null>) {
    if (busy) return;
    setBusy(true);
    setSavedKey('');
    setNotice('');
    try {
      const value = await action();
      if (value) {
        update(value);
        const restored = settings.conflicts?.find((key) => !value.conflicts?.includes(key));
        if (restored) {
          const name = restored === 'region' ? '区域截图' : bindingNames[Number(restored)];
          const enabled = restored === 'region' || value.bindings?.[Number(restored)];
          setSavedKey(name + (enabled ? '快捷键已生效' : '快捷键已停用'));
        }
      }
    } catch (reason) {
      setNotice(typeof reason === 'string' ? reason : '无法保存截图偏好。');
    } finally {
      setBusy(false);
    }
  }

  function change(type: string, value?: string | boolean | number | string[] | [number, string]) {
    return run(() => invoke('set_screenshot_preference', { preference: { type, value } }));
  }

  const conflict = settings.conflicts?.[0];
  const region = conflict === 'region';
  const binding = region ? settings.shortcut : settings.bindings?.[Number(conflict)];
  return (
    <section className="capture-preferences" aria-label={shortcutsOnly ? '全局快捷键' : '截图偏好设置'}>
      {!shortcutsOnly && (
        <header className="capture-preferences-header">
          <span className="capture-preferences-icon">
            <Focus size={23} />
          </span>
          <div>
            <h1>截图偏好设置</h1>
            <p>在「快捷键」中设置截图、贴图与文字识别的按键组合。</p>
          </div>
        </header>
      )}
      {shortcutsOnly ? (
        <section className="capture-preferences-card" aria-labelledby="capture-trigger">
          {conflict && binding && (
            <div className="key-warning v-row" role="status">
              <span>
                {region ? '区域截图' : bindingNames[Number(conflict)]} · {displayCaptureShortcut(binding, mac)} 已被占用
              </span>
              <button
                className="secondary compact"
                disabled={busy}
                onClick={() =>
                  void (region ? change('shortcut', binding) : change('binding', [Number(conflict), binding]))
                }
              >
                重新注册
              </button>
              <button
                className="primary compact"
                disabled={busy}
                onClick={() => document.querySelector<HTMLInputElement>('[data-binding="' + conflict + '"]')?.focus()}
              >
                更换组合
              </button>
            </div>
          )}
          <h2 id="capture-trigger">
            <Keyboard size={19} />
            全局快捷键
          </h2>
          <div className="capture-preferences-row">
            <div>
              <label htmlFor="capture-shortcut">
                区域截图{settings.conflicts?.includes('region') ? ' · 已占用' : ''}
              </label>
              <small>滚动截图时，再按一次结束采集。</small>
            </div>
            <input
              id="capture-shortcut"
              data-binding="region"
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
          {bindingNames.map((name, i) => {
            const binding = settings.bindings?.[i] ?? defaultBindings[i] ?? (mac ? 'Alt+Space' : 'Ctrl+Shift+Space');
            return (
              <label className="capture-preferences-row" key={name}>
                <span>
                  {name}
                  {settings.conflicts?.includes(String(i)) && <small role="alert">快捷键已占用</small>}
                </span>
                <input
                  className="capture-key"
                  data-binding={i}
                  data-disabled-key={!binding || undefined}
                  disabled={busy}
                  readOnly
                  value={editing === i ? '请按下快捷键…' : binding ? displayCaptureShortcut(binding, mac) : '已停用'}
                  onFocus={() => record(i)}
                  onBlur={() => record(-1)}
                  onKeyDown={(e) => {
                    if (e.key === 'Tab') return;
                    e.preventDefault();
                    if (e.key === 'Escape') {
                      e.currentTarget.blur();
                      return;
                    }
                    const value = shortcutFromEvent(e);
                    if (value || e.key === 'Backspace') {
                      e.currentTarget.blur();
                      void change('binding', [i, value]);
                    } else if (!['Shift', 'Control', 'Meta', 'Alt'].includes(e.key))
                      setNotice('可用 Option / Alt + 空格，或两个修饰键加字母、数字、空格或功能键。');
                  }}
                />
              </label>
            );
          })}
          <small>点击右侧录入组合键，Esc 取消。除区域截图外，可按退格键停用。</small>
        </section>
      ) : (
        <>
          <section className="capture-preferences-card">
            <h2>截图与贴图</h2>
            <ToolOrder/>
            <details className="float-menu-prefs">
              <summary>自定义贴图右键菜单</summary>
              {[
                ['save', '保存'],
                ['ocr', '识别文字'],
                ['rotate', '旋转'],
                ['actual', '原始大小'],
                ['alpha', '透明度'],
                ['through', '鼠标穿透'],
              ].map(([key, label]) => {
                const hidden = settings.hiddenMenu ?? [];
                return (
                  <label key={key}>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={!hidden.includes(key)}
                      onChange={(e) =>
                        void change(
                          'hidden_menu',
                          e.target.checked ? hidden.filter((k) => k !== key) : [...hidden, key],
                        )
                      }
                    />
                    {label}
                  </label>
                );
              })}
            </details>
            <label className="capture-preferences-row">
              框选后
              <select
                disabled={busy}
                value={settings.afterCapture || 'edit'}
                onChange={(e) => void change('after_capture', e.target.value)}
              >
                <option value="edit">进入标注</option>
                <option value="pin">立即钉图</option>
                <option value="copy">复制并退出</option>
                <option value="save">保存并退出</option>
              </select>
            </label>
            <label className="capture-preferences-row">
              <span>
                滚轮缩放灵敏度<small>双击切换原始尺寸，按住 {mac ? 'Option' : 'Alt'} 滚动调整透明度。</small>
              </span>
              <select
                disabled={busy}
                value={settings.sensitivity ?? 100}
                onChange={(e) => void change('sensitivity', Number(e.target.value))}
              >
                <option value={55}>精细</option>
                <option value={100}>标准</option>
                <option value={165}>快速</option>
              </select>
            </label>
            {mac && (
              <label className="capture-preferences-row">
                复制或保存后短暂显示可拖动的缩略图
                <input
                  type="checkbox"
                  checked={settings.thumbnail !== false}
                  disabled={busy}
                  onChange={(e) => void change('thumbnail', e.target.checked)}
                />
              </label>
            )}
            <label className="capture-preferences-row">
              <span>
                历史保留时间
                <small>默认仅存内存。选择天数后，历史以未加密图片保存在本机。切回本次运行将移除磁盘历史。</small>
              </span>
              <select
                disabled={busy || settings.historyEnabled === false}
                value={settings.retainDays || 0}
                onChange={(e) => void change('retain_days', Number(e.target.value))}
              >
                <option value={0}>本次运行</option>
                {[1, 7, 30].map((n) => (
                  <option key={n} value={n}>
                    {n} 天
                  </option>
                ))}
              </select>
            </label>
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
                保留截图历史<small>关闭会清空内存和本机历史，单独保存的图片不受影响。</small>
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
        </>
      )}
      {(notice || savedKey) && (
        <output className="vault-notice" role={notice ? 'alert' : 'status'}>
          {notice || savedKey}
        </output>
      )}
    </section>
  );
}
