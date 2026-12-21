import { maskContacts } from './ocrPrivacy';
import { ShotStudio, ShotSearch } from './ShotStudio';
import { FloatManager } from './FloatManager';
import { listNavigation } from './listNavigation';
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
  Search,
  Palette,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Modal, mac } from './Workspace';
import { displayCaptureShortcut, type CapturePreferences } from './ScreenshotWorkspace';
import './studio.css';
export type Shot = {
  favorite?: boolean;
  id: string;
  thumbnail: string;
  width: number;
  height: number;
  created: number;
};
const modes = [
  ['region', '区域截图', Scan, '单击识别窗口 · 拖动框选 · 方向键微调'],
  ['window', '窗口截图', AppWindow, '选择一个或多个窗口'],
  ['full', '整屏截图', Maximize, '截取鼠标所在屏幕'],
  ['scroll', '滚动长图', GalleryVerticalEnd, '框选后向下滚动，再按截图快捷键结束'],
  ['ocr', '提取文字', ScanText, '框选文字后在本机识别'],
  ['clipboard', '剪贴板', Clipboard, '直接编辑剪贴板中的图片'],
] as const;
export function CaptureGallery({
  writeNote,
  prefs,
  preferences,
  notify,
}: {
  writeNote: (text: string) => void;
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
  const [rotation, rotate] = useState(0);
  const [percent, resize] = useState(100);
  const [outputError, report] = useState('');
  const [source, sourceShot] = useState<Shot>();
  async function transform(pin: boolean) {
    if (!source || busy) return;
    lock(true);
    report('');
    try {
      await invoke('transform_shot', { id: source.id, turns: rotation, percent, pin });
      view('');
      notify(pin ? '已钉到桌面' : '已复制处理后的图片');
    } catch (e) {
      report(String(e));
    } finally {
      lock(false);
    }
  }
  const [composition, arrange] = useState<Shot[]>();
  const [searching, searchShots] = useState(false);
  const [manager, manage] = useState(false);
  const [starred, filter] = useState(false);
  const [batch, mark] = useState<string[] | null>(null);
  const [undo, offer] = useState<[string, number, number]>();
  const [retry, reload] = useState(0);
  const [previewFailed, unavailable] = useState(false);
  const visible = starred ? list.filter((item) => item.favorite) : list;
  const shot = visible.find((item) => item.id === id) || visible[0];
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => offer(undefined), undo[2]);
    return () => clearTimeout(timer);
  }, [undo]);
  async function editHistory(action: string, ids: string[]) {
    if (busy || !ids.length) return;
    lock(true);
    fail('');
    try {
      const token = await invoke<[string, number, number] | null>('edit_history', { action, ids });
      if (action === 'delete') {
        ids.forEach((key) => cache.current.delete(key));
        offer(token ?? undefined);
      }
      if (action === 'undo') offer(token ?? undefined);
      const next = await invoke<Shot[]>('shot_history');
      set(next);
      if (shot && next.some((row) => row.id === shot.id)) select(shot.id);
      else select('');
      mark(null);
    } catch (e) {
      fail(String(e));
    } finally {
      lock(false);
    }
  }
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
            mark(null);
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
    unavailable(false);
    if (!shot) return;
    const timer = window.setTimeout(() => {
      void invoke<string>('shot_history_action', { action: 'gallery', id: shot.id })
        .then((v) => {
          if (live) load(v);
        })
        .catch(() => {
          if (live) unavailable(true);
        });
    }, 75);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [shot?.id, retry]);
  const expanded = !!preview;
  useEffect(() => {
    if (!expanded || !source || (source.width <= 1440 && source.height <= 2200)) return;
    let live = true;
    void invoke<string>('shot_history_action', { action: 'preview', id: source.id })
      .then((url) => {
        if (live) view(url);
      })
      .catch(() => {
        if (live) report('原图加载失败，当前显示缩略预览。');
      });
    return () => {
      live = false;
    };
  }, [expanded, source]);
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
        if (action === 'favorite' && key) {
          select(key);
          set(await invoke<Shot[]>('shot_history'));
        }
        if (action === 'copy') notify('已复制截图');
        if (action === 'ocr-current' && key) {
          if (value?.trim()) {
            cache.current.set(key, value);
            ocr(value);
          } else fail('未识别到文字，试试裁剪后再次识别。');
        }
        if (action === 'clear') {
          cache.current.clear();
          offer(undefined);
          mark(null);
          filter(false);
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
          显示 / 隐藏
        </button>
        <button className="icon" disabled={busy} onClick={() => manage(true)}>
          管理贴图
        </button>
        <button className="secondary" onClick={preferences}>
          <Settings2 size={15} />
          截图偏好
        </button>
      </header>
      <div className="studio-modes" onMouseLeave={() => hover(0)}>
        {modes.map(([id, label, Icon, tip], i) => (
          <button
            key={id}
            title={tip}
            data-current={focus === i}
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
        ) : previewFailed ? (
          <button className="icon" onClick={() => reload((n) => n + 1)}>
            预览加载失败 · 点击重试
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
                  rotate(0);
                  resize(100);
                  report('');
                  sourceShot(shot);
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
              <button className="icon" disabled={busy} title="截图美化" onClick={() => arrange([shot])}>
                <Palette size={16} />
                美化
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
              <button
                title="移除记录"
                className="icon"
                disabled={busy}
                onClick={() => editHistory('delete', [shot.id])}
              >
                <Trash2 size={16} />
              </button>
            </footer>
          )}
        </div>
        <aside>
          <header className="v-row">
            <b>最近截图</b>
            <small>{list.length} / 12</small>
            <button
              className="icon v-end"
              title="搜索截图文字"
              aria-label="搜索截图文字"
              disabled={busy || !list.length}
              onClick={() => searchShots(true)}
            >
              <Search size={15} />
            </button>
            <button className="icon" disabled={busy || !list.length} onClick={() => ask(true)}>
              清空
            </button>
          </header>
          {list.length > 0 && (
            <div className="history-filters v-row">
              {batch ? (
                <>
                  <button
                    className="icon"
                    disabled={busy || batch.length < 2}
                    onClick={() => arrange(batch.flatMap((id) => list.filter((s) => s.id === id)))}
                  >
                    拼图
                  </button>
                  <button className="icon" onClick={() => mark(null)}>
                    取消
                  </button>
                  <button
                    className="icon"
                    disabled={busy || !batch.length}
                    onClick={() => editHistory(starred ? 'unfavorite' : 'favorite', batch)}
                  >
                    {starred ? '取消收藏' : '收藏'}
                  </button>
                  <button
                    className="icon"
                    disabled={busy || !batch.length}
                    onClick={() => editHistory('delete', batch)}
                  >
                    删除 {batch.length}
                  </button>
                </>
              ) : (
                <>
                  <button className="icon" aria-pressed={!starred} onClick={() => filter(false)}>
                    全部
                  </button>
                  <button className="icon" aria-pressed={starred} onClick={() => filter(true)}>
                    收藏
                  </button>
                  <button className="icon v-end" disabled={!visible.length || busy} onClick={() => mark([])}>
                    多选
                  </button>
                </>
              )}
            </div>
          )}
          <div aria-label="最近截图，使用上下方向键浏览，回车选择" className="studio-strip" onKeyDown={listNavigation}>
            {visible.map((s, i) => (
              <button
                key={s.id}
                disabled={busy}
                className="v-row"
                aria-pressed={batch ? batch.includes(s.id) : s === shot}
                onClick={() =>
                  batch ? mark(batch.includes(s.id) ? batch.filter((v) => v !== s.id) : [...batch, s.id]) : select(s.id)
                }
              >
                <img src={s.thumbnail} alt="" />
                <span>
                  {new Date(s.created * 1000).toLocaleTimeString('zh-CN', { hour12: false })}
                  <small>
                    {s.width} × {s.height}
                  </small>
                </span>
                {batch ? (
                  batch.includes(s.id) && <Check className="v-end" size={16} />
                ) : s.favorite ? (
                  <Star size={14} fill="#eaae32" className="v-end" />
                ) : (
                  i === 0 && <small className="v-end">最新</small>
                )}
              </button>
            ))}
            {!visible.length && (
              <div className="v-empty">
                <Image size={22} />
                {starred ? '还没有收藏' : '暂无记录'}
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
      {composition && <ShotStudio items={composition} notify={notify} close={() => arrange(undefined)} />}
      {searching && (
        <ShotSearch
          items={list}
          cache={cache.current}
          close={() => searchShots(false)}
          select={(id) => {
            filter(false);
            mark(null);
            select(id);
            searchShots(false);
          }}
        />
      )}
      {manager && <FloatManager close={() => manage(false)} />}
      {undo && (
        <div className="history-undo v-row" role="status">
          {undo[1] > 1 ? '已连续删除，可逐步撤销' : '已删除截图'}
          <button disabled={busy} className="icon" onClick={() => editHistory('undo', [undo[0]])}>
            撤销
          </button>
        </div>
      )}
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
      {preview && source && (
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
          {outputError && <p role="alert">{outputError}</p>}
          <div className="v-row transform-controls">
            <button className="icon" title="顺时针旋转" onClick={() => rotate((rotation + 1) % 4)}>
              <RotateCw size={16} />
              {rotation * 90}°
            </button>
            <label>
              输出比例{' '}
              <select value={percent} onChange={(e) => resize(+e.target.value)}>
                {[25, 50, 75, 100, 125, 150, 200].map((n) => (
                  <option key={n} value={n}>
                    {n}%
                  </option>
                ))}
              </select>
            </label>
            <small>
              {[source.width, source.height]
                .map((_, i) =>
                  Math.max(1, Math.round(([source.width, source.height][(rotation + i) % 2] * percent) / 100)),
                )
                .join(' × ')}{' '}
              px
            </small>
            <button disabled={busy} className="secondary v-end" onClick={() => void transform(true)}>
              钉图
            </button>
            <button disabled={busy} className="primary" onClick={() => void transform(false)}>
              复制图片
            </button>
          </div>
          <div className="studio-zoom">
            <div
              style={{
                position: 'relative',
                width: zoom * 100 + '%',
                aspectRatio: rotation % 2 ? source.height / source.width : source.width / source.height,
              }}
            >
              <img
                style={{
                  position: 'absolute',
                  top: '50%',
                  left: '50%',
                  width: rotation % 2 ? (source.width / source.height) * 100 + '%' : '100%',
                  transform: 'translate(-50%, -50%) rotate(' + rotation * 90 + 'deg)',
                }}
                src={preview}
                alt="截图原图"
              />
            </div>
          </div>
        </Modal>
      )}
      {text && (
        <Modal title="文字识别" close={() => ocr('')}>
          <div className="v-compose">
            {maskContacts(text) !== text && (
              <button
                className="secondary compact"
                title="替换识别文本中的手机号和邮箱，原图不变。请核对结果。"
                onClick={() => ocr(maskContacts(text))}
              >
                隐藏文字中的手机号和邮箱
              </button>
            )}
            <textarea value={text} onChange={(e) => ocr(e.target.value || ' ')} />
            <button
              className="secondary"
              disabled={!text.trim() || text.length > 50000}
              title="最多 50,000 字符"
              onClick={() => writeNote(text.trim())}
            >
              <Pencil size={15} />
              转为随手记
            </button>{' '}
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
