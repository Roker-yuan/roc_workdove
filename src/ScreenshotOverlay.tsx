import {maskContacts} from './ocrPrivacy';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { ZoomIn, ZoomOut, Maximize, AppWindow, Clipboard, Copy, Focus, X } from 'lucide-react';
import { ScreenshotEditor, type ScreenshotAction } from './ScreenshotEditor';
import { WindowPicker, type ScreenshotWindow, type ScreenPreview } from './ScreenshotSources';
import { displayCaptureShortcut, type ScreenshotPreview } from './ScreenshotWorkspace';

type Position = { x: number; y: number };
type Rect = { left: number; top: number; right: number; bottom: number };
type Anchor = { start: Position; handle?: string; rect?: Rect };
type SelectedArea = { rect: Rect; capture: boolean; preview: ScreenshotPreview; id: number; revision: number };
type OverlayState = ScreenPreview & { shortcut: string; mode?: string; previous?: Rect; after?: string };
const corners = ['nw', 'ne', 'sw', 'se'];
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(min, max), Math.max(min, value));
const rectangle = (a: Position, b: Position): Rect => ({
  left: Math.min(a.x, b.x),
  top: Math.min(a.y, b.y),
  right: Math.max(a.x, b.x),
  bottom: Math.max(a.y, b.y),
});
const boxStyle = (rect: Rect) => ({
  left: rect.left,
  top: rect.top,
  width: rect.right - rect.left,
  height: rect.bottom - rect.top,
});
const errorText = (reason: unknown) => (typeof reason === 'string' ? reason : '截图操作失败，请重试。');

function RecognizedText({ value:original, close }: { value: string; close: () => void }) {
  const [value,setValue]=useState(original);
  const dialog = useRef<HTMLDialogElement>(null);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="screenshot-ocr" onCancel={close} aria-labelledby="recognized-heading">
      <h2 id="recognized-heading">文字识别</h2>
      {maskContacts(original)!==original&&<button className="secondary" onClick={()=>setValue(value===original?maskContacts(original):original)}>{value===original?'隐藏文字中的手机号和邮箱':'还原文字'}</button>}
      <textarea aria-label="识别结果" readOnly value={value} />
      <div className="actions">
        <button className="secondary" onClick={()=>void invoke('note_from_ocr',{text:value}).then(()=>invoke('close_desktop_screenshot')).catch(e=>setNotice(errorText(e)))}>转为随手记</button>
        <button
          className="primary"
          onClick={() =>
            void invoke('copy_screenshot_text', { text: value })
              .then(() => setNotice('文字已复制'))
              .catch(() => setNotice('复制失败'))
          }
        >
          <Copy size={15} />
          复制文字
        </button>
        <button className="secondary" onClick={close}>
          关闭
        </button>
        <span role="status">{notice}</span>
      </div>
    </dialog>
  );
}

export function ScreenshotOverlay({ mac }: { mac: boolean }) {
  const [cursor, setCursor] = useState<Position>();
  const [screen, setScreen] = useState<OverlayState>();
  const [draft, setDraft] = useState<Rect>();
  const [selected, setSelected] = useState<SelectedArea>();
  const [windows, setWindows] = useState<ScreenshotWindow[]>();
  const [recognized, setRecognized] = useState<string>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [scrolling, setScrolling] = useState(false);
  const [candidates, detect] = useState<Rect[]>([]);
  const retry = useRef<Rect | null>(null);
  const [retryVisible, offerRetry] = useState(false);
  const anchor = useRef<Anchor>(undefined);
  const arrowMove = useRef<{ rect: Rect; timer: number }>(undefined);
  const identity = useRef(0);
  const launched = useRef(false);
  const busyRef = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLImageElement>(null);
  const close = () => void invoke('close_desktop_screenshot').catch((reason) => setNotice(errorText(reason)));

  const [magnification, zoom] = useState(1);
  function adjust(value: number) {
    if (!selected || selected.capture) return;
    const next = clamp(value, 1, Math.min(32, Math.max(4, (selected.preview.height / innerHeight) * 2)));
    const r = selected.rect,
      ratio = next / magnification;
    const width = (r.right - r.left) * ratio,
      height = (r.bottom - r.top) * ratio;
    const x = innerWidth / 2,
      y = (innerHeight - 40) / 2;
    const left = next === 1 ? x - width / 2 : x + (r.left - x) * ratio;
    const top = next === 1 ? y - height / 2 : y + (r.top - y) * ratio;
    zoom(next);
    setSelected({ ...selected, rect: { left, top, right: left + width, bottom: top + height } });
  }
  function center(preview: ScreenshotPreview) {
    zoom(1);
    const scale = Math.min(1, (innerWidth - 56) / preview.width, (innerHeight - 152) / preview.height);
    const width = preview.width * scale;
    const height = preview.height * scale;
    setSelected({
      preview,
      id: ++identity.current,
      revision: identity.current,
      capture: false,
      rect: {
        left: (innerWidth - width) / 2,
        right: (innerWidth + width) / 2,
        top: (innerHeight - height - 40) / 2,
        bottom: (innerHeight + height - 40) / 2,
      },
    });
  }

  useEffect(() => {
    let active = true;
    const ready = listen<ScreenshotPreview>('screenshot-ready', ({ payload }) => {
      setScrolling(false);
      offerRetry(!!retry.current);
      setNotice(
        payload.frames > 1
          ? '已拼接 ' + payload.frames + ' 帧 · ' + payload.width + ' × ' + payload.height + ' 像素'
          : '未检测到足够的滚动，已保留第一帧。',
      );
      center(payload);
    });
    const failure = listen<string>('screenshot-error', ({ payload }) => {
      setScrolling(false);
      setNotice(payload);
      offerRetry(!!retry.current);
    });
    void Promise.all([ready, failure])
      .then(() => invoke<OverlayState>('screenshot_overlay_state'))
      .then((value) => {
        if (active) {
          setScreen(value);
          if (value.mode === 'edit') center(value.preview);
        }
      })
      .catch((reason) => {
        if (active) {
          setNotice(errorText(reason));
          void invoke('show_screenshot_overlay').catch(close);
        }
      });
    function keydown(event: KeyboardEvent) {
      if (document.querySelector('dialog[open]') || event.isComposing) return;
      if (event.key === 'Escape' && !event.defaultPrevented && !event.repeat && !busyRef.current) {
        event.preventDefault();
        close();
      }
    }
    window.addEventListener('keydown', keydown);
    return () => {
      active = false;
      if (arrowMove.current) window.clearTimeout(arrowMove.current.timer);
      window.removeEventListener('keydown', keydown);
      for (const subscription of [ready, failure])
        void subscription.then(
          (off) => off(),
          () => {},
        );
    };
  }, []);

  useEffect(() => {
    if (!screen || !backdrop.current) return;
    let active = true;
    void backdrop.current
      .decode()
      .catch((reason) => {
        if (active) setNotice(errorText(reason));
      })
      .then(async () => {
        if (active) {
          await invoke('show_screenshot_overlay');
          if (!active) return;
          if (screen.mode === 'repeat') {
            const r = screen.previous;
            if (r)
              void commitSelection({
                left: r.left * innerWidth,
                top: r.top * innerHeight,
                right: r.right * innerWidth,
                bottom: r.bottom * innerHeight,
              });
            else setNotice('当前显示器没有上次选区，请重新框选。');
          }
          if (screen.mode === 'smart' || screen.mode === 'region' || !screen.mode) {
            void invoke<number[][]>('smart_windows', { monitor: screen.monitor })
              .then((rows) => {
                if (active && Array.isArray(rows))
                  detect(
                    rows.map(([l, t, r, b]) => ({
                      left: l * innerWidth,
                      top: t * innerHeight,
                      right: r * innerWidth,
                      bottom: b * innerHeight,
                    })),
                  );
              })
              .catch(() => {});
          }
          if (screen.mode === 'full') void commitSelection({ left: 0, right: innerWidth, top: 0, bottom: innerHeight });
          if (screen.mode === 'window')
            void perform(async () => setWindows(await invoke<ScreenshotWindow[]>('list_screenshot_windows')));
          if (screen.mode === 'clipboard')
            void perform(async () =>
              center(await invoke<ScreenshotPreview>('read_screenshot_clipboard', { append: false })),
            );
        }
      })
      .catch((reason) => {
        if (active) {
          setNotice(errorText(reason));
          close();
        }
      });
    return () => {
      active = false;
    };
  }, [screen]);

  async function perform(operation: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setNotice('');
    try {
      await operation();
    } catch (reason) {
      setNotice(errorText(reason));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const position = (event: PointerEvent): Position => ({
    x: clamp(event.clientX, 0, innerWidth),
    y: clamp(event.clientY, 0, innerHeight),
  });
  const selection = (rect: Rect) => ({
    monitor: screen?.monitor,
    left: rect.left / innerWidth,
    right: rect.right / innerWidth,
    top: rect.top / innerHeight,
    bottom: rect.bottom / innerHeight,
  });

  function translated(rect: Rect, dx: number, dy: number): Rect {
    const x = clamp(dx, -rect.left, innerWidth - rect.right);
    const y = clamp(dy, -rect.top, innerHeight - rect.bottom);
    return { left: rect.left + x, top: rect.top + y, right: rect.right + x, bottom: rect.bottom + y };
  }

  function commitSelection(rect: Rect, previous?: SelectedArea) {
    return perform(async () => {
      try {
        const preview = await invoke<ScreenshotPreview>('crop_screenshot_region', { selection: selection(rect) });
        const revision = ++identity.current;
        const next = { rect, capture: true, preview, id: previous?.id ?? revision, revision };
        if (
          !previous &&
          !launched.current &&
          screen?.mode !== 'ocr' &&
          screen?.mode !== 'scroll' &&
          ['pin', 'copy', 'save'].includes(screen?.after || '')
        ) {
          launched.current = true;
          try {
            if (screen?.after === 'pin') {
              await invoke('pin_screenshot');
              close();
              return;
            }
            if (await invoke<boolean>('output_screenshot', { save: screen?.after === 'save' })) {
              close();
              return;
            }
          } catch (error) {
            setSelected(next);
            throw error;
          }
        }
        setSelected(next);
        if (!previous && !launched.current) {
          launched.current = true;
          if (screen?.mode === 'ocr') {
            const text = await invoke<string>('recognize_screenshot');
            if (text.trim()) setRecognized(text);
            else setNotice('未识别到文字。');
          } else if (screen?.mode === 'scroll') {
            retry.current = rect;
            setDraft(undefined);
            setScrolling(true);
            try {
              await invoke('begin_scroll_screenshot', { selection: selection(rect) });
            } catch (error) {
              setScrolling(false);
              throw error;
            }
          }
        }
      } finally {
        setDraft(undefined);
      }
    });
  }

  useEffect(() => {
    if (!selected?.capture || !screen || scrolling) return;
    function keydown(event: KeyboardEvent) {
      if (
        !event.key.startsWith('Arrow') ||
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.metaKey ||
        event.ctrlKey ||
        busyRef.current ||
        anchor.current ||
        document.querySelector('dialog[open]') ||
        (event.target instanceof Element && event.target.closest('input, textarea, select'))
      )
        return;
      event.preventDefault();
      const amount = event.shiftKey ? 10 : 1;
      const dx =
        ((Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')) * amount * innerWidth) /
        screen!.preview.width;
      const dy =
        ((Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')) * amount * innerHeight) /
        screen!.preview.height;
      const current = arrowMove.current?.rect ?? selected!.rect;
      const next = translated(current, dx, dy);
      if (next.left === current.left && next.top === current.top) return;
      if (arrowMove.current) window.clearTimeout(arrowMove.current.timer);
      setDraft(next);
      arrowMove.current = {
        rect: next,
        timer: window.setTimeout(() => {
          arrowMove.current = undefined;
          void commitSelection(next, selected);
        }, 90),
      };
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [selected, screen, scrolling]);

  function rectAt(event: PointerEvent, gesture: Anchor) {
    const point = position(event);
    if (!gesture.rect || !gesture.handle) return rectangle(gesture.start, point);
    if (gesture.handle === 'move')
      return translated(gesture.rect, point.x - gesture.start.x, point.y - gesture.start.y);
    const { left, top, right, bottom } = gesture.rect;
    const west = gesture.handle.includes('w');
    const north = gesture.handle.includes('n');
    const x = clamp(point.x + (west ? left : right) - gesture.start.x, 0, innerWidth);
    const y = clamp(point.y + (north ? top : bottom) - gesture.start.y, 0, innerHeight);
    return {
      left: west ? Math.min(x, right - 4) : left,
      right: west ? right : Math.max(x, left + 4),
      top: north ? Math.min(y, bottom - 4) : top,
      bottom: north ? bottom : Math.max(y, top + 4),
    };
  }

  function start(event: PointerEvent, handle?: string) {
    if (!screen || !root.current || event.button !== 0 || busyRef.current || arrowMove.current || scrolling) return;
    event.stopPropagation();
    const at = position(event);
    anchor.current = { start: at, handle, rect: handle ? selected?.rect : undefined };
    root.current.setPointerCapture(event.pointerId);
    setDraft(handle && selected ? selected.rect : rectangle(at, at));
    setNotice('');
  }

  function finish(event: PointerEvent) {
    const gesture = anchor.current;
    if (!gesture) return;
    anchor.current = undefined;
    const rect = rectAt(event, gesture);
    const start = gesture.rect;
    if (!gesture.handle && !selected && rect.right - rect.left < 4 && rect.bottom - rect.top < 4) {
      const hit = windowAt(gesture.start);
      if (hit) {
        void commitSelection(hit);
        return;
      }
    }
    if (
      rect.right - rect.left < 4 ||
      rect.bottom - rect.top < 4 ||
      (start &&
        rect.left === start.left &&
        rect.top === start.top &&
        rect.right === start.right &&
        rect.bottom === start.bottom)
    ) {
      setDraft(undefined);
      return;
    }
    void commitSelection(rect, gesture.handle ? selected : undefined);
  }

  function runAction(operation: ScreenshotAction, editedPng?: ArrayBuffer) {
    return perform(async () => {
      if (operation === 'scroll' && selected?.capture) {
        retry.current = selected.rect;
        setScrolling(true);
        try {
          await invoke('begin_scroll_screenshot', { selection: selection(selected.rect) });
        } catch (reason) {
          setScrolling(false);
          throw reason;
        }
      } else if (operation === 'ocr') {
        const value = await invoke<string>('recognize_screenshot');
        if (value.trim()) setRecognized(value);
        else setNotice('这张截图里没有识别到文字。');
      } else if (operation === 'pin') {
        await invoke('pin_screenshot');
        close();
      } else if (operation === 'copy' || operation === 'save') {
        if (editedPng) await invoke('copy_edited_screenshot', editedPng);
        else if (!(await invoke<boolean>('output_screenshot', { save: operation === 'save' }))) return;
        close();
      }
    });
  }

  const standalone = screen?.mode === 'edit' || screen?.mode === 'clipboard';
  function windowAt(at: Position) {
    return candidates.find((r) => r.left <= at.x && r.right >= at.x && r.top <= at.y && r.bottom >= at.y);
  }
  const auto = cursor && !selected && !draft && !windows ? windowAt(cursor) : undefined;
  const rect = draft ?? selected?.rect;
  const size =
    selected && !draft
      ? selected.preview
      : rect && screen
        ? {
            width: Math.round(((rect.right - rect.left) / innerWidth) * screen.preview.width),
            height: Math.round(((rect.bottom - rect.top) / innerHeight) * screen.preview.height),
          }
        : undefined;
  return (
    <div
      className="capture-overlay"
      ref={root}
      aria-label="桌面截图"
      onWheel={(e) => {
        if (!selected || selected.capture || document.querySelector('dialog[open]') || busy) return;
        if (e.ctrlKey || e.metaKey) {
          adjust(magnification * (e.deltaY > 0 ? 0.85 : 1.15));
          return;
        }
        if (magnification <= 1) return;
        const r = selected.rect,
          width = r.right - r.left,
          height = r.bottom - r.top;
        const left = width > innerWidth - 32 ? clamp(r.left - e.deltaX, innerWidth - width - 16, 16) : r.left;
        const top = height > innerHeight - 152 ? clamp(r.top - e.deltaY, innerHeight - height - 100, 52) : r.top;
        setSelected({ ...selected, rect: { left, top, right: left + width, bottom: top + height } });
      }}
      onPointerMove={(event) => {
        if (!standalone && (!selected || anchor.current)) setCursor(position(event));
        if (anchor.current) setDraft(rectAt(event, anchor.current));
      }}
      onPointerUp={finish}
      onLostPointerCapture={() => {
        if (anchor.current) {
          anchor.current = undefined;
          setDraft(undefined);
        }
      }}
    >
      {screen && (
        <img
          hidden={standalone}
          className="capture-desktop"
          ref={backdrop}
          src={screen.preview.url}
          alt=""
          draggable={false}
        />
      )}
      {!standalone && <div className="capture-selector" onPointerDown={(event) => start(event)} />}
      {standalone && (
        <div className="six-studio">{screen?.mode === 'edit' ? '继续标注 · 输出新副本' : '剪贴板图片'}　 Esc 退出</div>
      )}
      {cursor && screen && !standalone && !windows && !recognized && (!selected || draft) && (!auto || !!draft) && (
        <Lens pos={cursor} source={backdrop.current} />
      )}
      {!rect && !auto && <div className="capture-dim" />}
      {auto && (
        <div className="capture-frame smart-outline" style={boxStyle(auto)}>
          <span>
            {Math.round(((auto.right - auto.left) / innerWidth) * (screen?.preview.width || 0))} ×{' '}
            {Math.round(((auto.bottom - auto.top) / innerHeight) * (screen?.preview.height || 0))}
          </span>
        </div>
      )}
      {retryVisible && retry.current && !scrolling && (
        <button
          className="retry-long"
          disabled={busy}
          onClick={() =>
            void perform(async () => {
              if (!retry.current) return;
              setScrolling(true);
              try {
                await invoke('begin_scroll_screenshot', { selection: selection(retry.current) });
              } catch (e) {
                setScrolling(false);
                throw e;
              }
            })
          }
        >
          重新采集长图
        </button>
      )}
      {rect && (
        <div className="capture-frame" style={boxStyle(rect)}>
          {size && (
            <span
              className={'capture-dimensions' + (rect.top < 35 ? ' capture-dimensions-inside' : '')}
              data-movable={selected?.capture && !draft ? '' : undefined}
              title={selected?.capture ? '拖动移动选区 · 方向键微调' : undefined}
              onPointerDown={selected?.capture ? (event) => start(event, 'move') : undefined}
            >
              {size.width} × {size.height} 像素
            </span>
          )}
        </div>
      )}
      {selected && !selected.capture && !draft && (
        <div className="six-zoom">
          <button title="缩小" onClick={() => adjust(magnification / 1.5)}>
            <ZoomOut size={15} />
          </button>
          <button title="适应屏幕" onClick={() => adjust(1)}>
            {Math.round(magnification * 100)}%
          </button>
          <button title="放大 · 滚轮平移" onClick={() => adjust(magnification * 1.5)}>
            <ZoomIn size={15} />
          </button>
        </div>
      )}
      {selected && (
        <div hidden={Boolean(draft || scrolling)}>
          <ScreenshotEditor
            key={selected.id}
            style={boxStyle(selected.rect)}
            revision={selected.revision}
            action={runAction}
            close={close}
            scroll={selected.capture}
            blocked={busy || Boolean(draft)}
          />
          {selected.capture && (
            <div className="capture-move-frame" style={boxStyle(selected.rect)} aria-hidden="true">
              {['top', 'right', 'bottom', 'left'].map((edge) => (
                <div
                  key={edge}
                  className={`capture-move-edge capture-move-${edge}`}
                  onPointerDown={(event) => start(event, 'move')}
                />
              ))}
            </div>
          )}
          {selected.capture &&
            corners.map((corner) => (
              <div
                key={corner}
                className={`capture-handle capture-handle-${corner}`}
                style={{
                  left: corner.includes('w') ? selected.rect.left : selected.rect.right,
                  top: corner.includes('n') ? selected.rect.top : selected.rect.bottom,
                }}
                onPointerDown={(event) => start(event, corner)}
              />
            ))}
        </div>
      )}
      {!rect && (
        <div className="capture-start">
          <Focus size={21} />
          <span>
            {!screen
              ? '正在读取屏幕…'
              : standalone
                ? '读取剪贴板图片'
                : screen.mode === 'scroll'
                  ? '框选滚动区域 · 再按截图快捷键结束'
                  : screen.mode === 'ocr'
                    ? '框选需要识别的文字'
                    : auto
                      ? '单击窗口 · 拖动框选'
                      : '拖动框选 · Esc 退出'}
          </span>
          {!standalone && (
            <button
              title="整屏截图"
              disabled={!screen || busy}
              onClick={() => void commitSelection({ left: 0, top: 0, right: innerWidth, bottom: innerHeight })}
            >
              <Maximize size={17} />
              整屏
            </button>
          )}
          {!standalone && (
            <button
              disabled={!screen || busy}
              title="窗口截图"
              aria-label="窗口截图"
              onClick={() =>
                void perform(async () => setWindows(await invoke<ScreenshotWindow[]>('list_screenshot_windows')))
              }
            >
              <AppWindow size={18} />
            </button>
          )}
          <button
            disabled={!screen || busy}
            title="读取剪贴板图片"
            aria-label="读取剪贴板图片"
            onClick={() =>
              void perform(async () =>
                center(await invoke<ScreenshotPreview>('read_screenshot_clipboard', { append: false })),
              )
            }
          >
            <Clipboard size={18} />
          </button>
          <button title="退出截图 (Esc)" aria-label="退出截图" onClick={close}>
            <X size={18} />
          </button>
        </div>
      )}
      {(notice || scrolling) && (
        <p className="capture-overlay-notice" role="status">
          {scrolling && screen ? `向下滚动，按 ${displayCaptureShortcut(screen.shortcut, mac)} 结束。` : notice}
        </p>
      )}
      {windows && (
        <WindowPicker
          windows={windows}
          onCapture={(result) => {
            center(result);
            setWindows(undefined);
            if (screen?.after === 'pin') void runAction('pin');
            if (screen?.after === 'copy' || screen?.after === 'save') void runAction(screen.after);
          }}
          onClose={() => setWindows(undefined)}
        />
      )}
      {recognized && <RecognizedText value={recognized} close={() => setRecognized(undefined)} />}
    </div>
  );
}

function Lens({ pos, source }: { pos: Position; source: HTMLImageElement | null }) {
  const el = useRef<HTMLCanvasElement>(null);
  const x = Math.floor((pos.x * (source?.naturalWidth || 1)) / innerWidth),
    y = Math.floor((pos.y * (source?.naturalHeight || 1)) / innerHeight);
  useEffect(() => {
    const ctx = el.current?.getContext('2d');
    if (!ctx || !source?.naturalWidth) return;
    ctx.clearRect(0, 0, 19, 13);
    ctx.drawImage(source, x - 9, y - 6, 19, 13, 0, 0, 19, 13);
  }, [source, x, y]);
  return (
    <div
      className="six-lens"
      style={{
        left: pos.x + (pos.x > innerWidth - 174 ? -161 : 22),
        top: pos.y + (pos.y > innerHeight - 165 ? -148 : 23),
      }}
    >
      <canvas ref={el} width={19} height={13} />
      <span>
        {x} , {y} px
      </span>
    </div>
  );
}
