import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  Pin,
  Star,
  Repeat2,
  Scan,
  ScanText,
  GalleryVerticalEnd,
  Settings2,
  Copy,
  Trash2,
  AppWindow,
  Maximize,
  Clipboard,
  Expand,
  Pencil,
  Clock3,
  Image,
  Check,
  MousePointer2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Modal, mac } from './Workspace';
import { displayCaptureShortcut, type CapturePreferences } from './ScreenshotWorkspace';
import './studio.css';
type Shot = { favorite?: boolean; id: string; thumbnail: string; width: number; height: number; created: number };
const modes = [
  ['region', '区域截图', Scan, '单击识别窗口 · 拖动框选 · 方向键微调'],
  ['window', '窗口截图', AppWindow, '选择一个或多个窗口'],
  ['full', '整屏截图', Maximize, '截取鼠标所在屏幕'],
  ['scroll', '滚动长图', GalleryVerticalEnd, '框选后向下滚动，再按截图快捷键结束'],
  ['ocr', '提取文字', ScanText, '框选文字后在本机识别'],
  ['clipboard', '剪贴板', Clipboard, '直接编辑剪贴板中的图片'],
] as const;
export function CaptureGallery({
  prefs,
  preferences,
  notify,
}: {
  prefs: CapturePreferences;
  preferences: () => void;
  notify: (s: string) => void;
}) {
  const [list, set] = useState<Shot[]>([]),
    [id, select] = useState(''),
    [busy, lock] = useState(false),
    [delay, wait] = useState(0),
    [remaining, tick] = useState(0);
  const [preview, view] = useState(''),
    [zoom, scale] = useState(1),
    [text, ocr] = useState(''),
    [clear, ask] = useState(false),
    [focus, hover] = useState(0);
  const [image, load] = useState(''),
    [error, fail] = useState('');
  const shot = list.find((item) => item.id === id) || list[0];
  const enabled = prefs.historyEnabled !== false;
  const used = list.reduce((n, s) => n + s.width * s.height * 4, 0) / 1048576;
  const timeout = useRef<number>(undefined);
  const cache = useRef(new Map<string, string>());
  function cancel() {
    clearInterval(timeout.current);
    timeout.current = undefined;
    tick(0);
    lock(false);
  }
  useEffect(() => {
    let live = true,
      seq = 0;
    function refresh() {
      const req = ++seq;
      void invoke<Shot[]>('shot_history')
        .then((items) => {
          if (live && req === seq) {
            set(items);
            fail('');
            cache.current.forEach((_, k) => {
              if (!items.some((s) => s.id === k)) cache.current.delete(k);
            });
          }
        })
        .catch(() => {
          if (live) fail('无法读取历史，请重新打开截图页。');
        });
    }
    refresh();
    const sub =
      '__TAURI_INTERNALS__' in window
        ? listen('shot-history-changed', () => {
            select('');
            refresh();
          })
        : undefined;
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && timeout.current) cancel();
    };
    window.addEventListener('keydown', esc);
    return () => {
      live = false;
      clearInterval(timeout.current);
      window.removeEventListener('keydown', esc);
      void sub?.then((stop) => stop());
    };
  }, []);
  useEffect(() => {
    let live = true;
    load('');
    if (shot)
      void invoke<string>('shot_history_action', { action: 'preview', id: shot.id })
        .then((v) => {
          if (live) load(v);
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [shot?.id]);
  async function run(action: string) {
    if (busy) return;
    lock(true);
    fail('');
    const key = shot?.id;
    async function perform() {
      try {
        if (action === 'paste' || action === 'toggle') {
          await invoke('float_tool', { action: action === 'paste' ? 'clipboard' : 'toggle' });
          return;
        }
        if (action === 'repeat' || action === 'smart' || action === 'edit' || modes.some((m) => m[0] === action)) {
          await invoke('capture_from_workspace', { mode: action, id: action === 'edit' ? key : null });
          return;
        }
        if (action === 'ocr-current' && key && cache.current.has(key)) {
          ocr(cache.current.get(key)!);
          return;
        }
        const value = await invoke<string>('shot_history_action', {
          action: action === 'ocr-current' ? 'ocr' : action,
          id: key,
        });
        if (action === 'favorite') set(await invoke<Shot[]>('shot_history'));
        if (action === 'copy') notify('已复制截图');
        if (action === 'ocr-current' && key) {
          if (value?.trim()) {
            cache.current.set(key, value);
            ocr(value);
          } else fail('未识别到文字，试试裁剪后再次识别。');
        }
        if (action === 'delete' || action === 'clear') {
          if (action === 'clear') cache.current.clear();
          else if (key) cache.current.delete(key);
          set(await invoke<Shot[]>('shot_history'));
          select('');
          load('');
        }
      } catch (e) {
        fail(String(e));
      } finally {
        lock(false);
      }
    }
    if (delay && modes.some((m) => m[0] === action) && action !== 'clipboard') {
      let n = delay;
      tick(n);
      timeout.current = window.setInterval(() => {
        tick(--n);
        if (!n) {
          clearInterval(timeout.current);
          timeout.current = undefined;
          void perform();
        }
      }, 1000);
    } else await perform();
  }
  const shortcut = displayCaptureShortcut(prefs.shortcut, mac);
  return (
    <section className="studio">
      <header className="v-row v-title">
        <h1>截图</h1>
        <kbd>{shortcut}</kbd>
        <button className="icon v-end" disabled={busy} onClick={() => run('repeat')} title="重复上次选区">
          <Repeat2 size={16} />
          重复
        </button>
        <button className="icon" disabled={busy} onClick={() => run('paste')} title="剪贴板图片直接钉图">
          <Pin size={16} />
          钉图
        </button>
        <button className="icon" disabled={busy} onClick={() => run('toggle')} title="隐藏或显示所有贴图">
          显隐
        </button>
        <button className="secondary" onClick={preferences}>
          <Settings2 size={15} />
          截图偏好
        </button>
      </header>
      <div className="studio-modes">
        {modes.map(([id, label, Icon, tip], i) => (
          <button
            key={id}
            title={tip}
            disabled={busy}
            onFocus={() => hover(i)}
            onMouseEnter={() => hover(i)}
            onClick={() => run(id)}
          >
            <Icon size={21} strokeWidth={1.7} />
            {label}
          </button>
        ))}
      </div>
      <div className="v-row studio-tip">
        {remaining ? (
          <button className="secondary" onClick={cancel}>
            {remaining} 秒后截图 · 取消 Esc
          </button>
        ) : (
          <span>{error || (busy ? '正在处理…' : modes[focus][3])}</span>
        )}
        <Clock3 size={14} className="v-end" />
        <select disabled={busy} aria-label="截图延时" value={delay} onChange={(e) => wait(Number(e.target.value))}>
          {[0, 3, 5, 10].map((n) => (
            <option key={n} value={n}>
              {n ? n + ' 秒后截图' : '立即截图'}
            </option>
          ))}
        </select>
      </div>
      <div className="studio-desk card">
        <div className="studio-work">
          <div className="studio-stage">
            {shot ? (
              <button
                title="放大预览"
                disabled={!image}
                onClick={() => {
                  scale(1);
                  view(image);
                }}
              >
                <img src={image || shot.thumbnail} alt="截图预览" />
                <Expand size={18} />
              </button>
            ) : (
              <div className="studio-empty">
                <div className="studio-illustration">
                  <div />
                  <MousePointer2 size={38} fill="currentColor" />
                </div>
                <h2>{enabled ? '从一次框选开始' : '截图历史已关闭'}</h2>
                <p>{enabled ? '复制、保存或贴图后，可在这里继续标注。' : '仍可正常截图，输出后不保留副本。'}</p>
                <button disabled={busy} className="primary" onClick={() => run('region')}>
                  <Scan size={16} />
                  开始截图
                </button>
              </div>
            )}
          </div>
          {shot && (
            <footer className="v-row">
              <small>
                {shot.width} × {shot.height} px
              </small>
              <button
                className="icon v-end"
                disabled={busy}
                title={shot.favorite ? '取消收藏' : '收藏截图'}
                onClick={() => run('favorite')}
              >
                <Star size={16} fill={shot.favorite ? '#eaae32' : 'none'} />
              </button>
              <button className="icon" disabled={busy} title="钉在桌面" onClick={() => run('pin')}>
                <Pin size={16} />
              </button>
              <button className="icon" disabled={busy} onClick={() => run('copy')}>
                <Copy size={16} />
                复制
              </button>
              <button className="icon" disabled={busy} onClick={() => run('ocr-current')}>
                <ScanText size={16} />
                识别
              </button>
              <button className="primary" disabled={busy} onClick={() => run('edit')}>
                <Pencil size={15} />
                继续标注
              </button>
              <button title="移除记录" className="icon" disabled={busy} onClick={() => run('delete')}>
                <Trash2 size={16} />
              </button>
            </footer>
          )}
        </div>
        <aside>
          <header className="v-row">
            <b>最近截图</b>
            <small>{list.length} / 12</small>
            <button className="icon v-end" disabled={busy || !list.length} onClick={() => ask(true)}>
              清空
            </button>
          </header>
          <div className="studio-strip">
            {list.map((s, i) => (
              <button
                key={s.id}
                disabled={busy}
                className="v-row"
                aria-pressed={s === shot}
                onClick={() => select(s.id)}
              >
                <img src={s.thumbnail} alt="" />
                <span>
                  {new Date(s.created * 1000).toLocaleTimeString('zh-CN', { hour12: false })}
                  <small>
                    {s.width} × {s.height}
                  </small>
                </span>
                {s.favorite ? (
                  <Star size={14} fill="#eaae32" className="v-end" />
                ) : (
                  i === 0 && <small className="v-end">最新</small>
                )}
              </button>
            ))}
            {!list.length && (
              <div className="v-empty">
                <Image size={22} />
                暂无记录
              </div>
            )}
          </div>
          <footer>
            <progress max={64} value={used} />
            <small>
              {prefs.retainDays ? prefs.retainDays + ' 天' : '本次运行'} · {used.toFixed(1)} / 64 MiB
            </small>
          </footer>
        </aside>
      </div>
      <div className="studio-keys">
        标注快捷键　<kbd>A</kbd> 箭头　<kbd>R</kbd> 矩形　<kbd>T</kbd> 文字　<kbd>X</kbd> 遮挡　<kbd>↵</kbd> 复制
      </div>
      {clear && (
        <Modal title="清空所有截图记录和收藏？" close={() => ask(false)}>
          <p>本机历史也会清除，单独保存的图片不受影响。</p>
          <button
            className="danger"
            onClick={() => {
              ask(false);
              void run('clear');
            }}
          >
            确认清空
          </button>
        </Modal>
      )}
      {preview && (
        <Modal title="原图预览" extra="v-image" close={() => view('')}>
          <div className="v-row">
            <button className="icon" onClick={() => scale(Math.max(1, zoom - 0.5))}>
              <ZoomOut />
            </button>
            {zoom * 100}%
            <button className="icon" onClick={() => scale(Math.min(8, zoom + 0.5))}>
              <ZoomIn />
            </button>
          </div>
          <div className="studio-zoom">
            <img style={{ width: zoom * 100 + '%' }} src={preview} alt="截图原图" />
          </div>
        </Modal>
      )}
      {text && (
        <Modal title="文字识别" close={() => ocr('')}>
          <div className="v-compose">
            <textarea value={text} onChange={(e) => ocr(e.target.value || ' ')} />
            <button
              className="primary"
              onClick={() =>
                navigator.clipboard
                  .writeText(text)
                  .then(() => {
                    ocr('');
                    notify('已复制文字');
                  })
                  .catch(() => fail('请选中文字手动复制'))
              }
            >
              <Check size={15} />
              复制文字
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
