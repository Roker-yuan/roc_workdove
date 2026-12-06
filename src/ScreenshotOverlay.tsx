import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { AppWindow, Clipboard, Copy, Focus, X } from 'lucide-react';
import { ScreenshotEditor, type ScreenshotAction } from './ScreenshotEditor';
import { WindowPicker, type ScreenshotWindow, type ScreenPreview } from './ScreenshotSources';
import { displayCaptureShortcut, type ScreenshotPreview } from './ScreenshotWorkspace';

type Position = { x: number; y: number };
type Rect = { left: number; top: number; right: number; bottom: number };
type Anchor = { start: Position; corner?: string; rect?: Rect };
type OverlayState = ScreenPreview & { shortcut: string; copyFeedback: boolean };
const corners = ['nw', 'ne', 'sw', 'se'];
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(min, max), Math.max(min, value));
const rectangle = (a: Position, b: Position): Rect => ({
  left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), right: Math.max(a.x, b.x), bottom: Math.max(a.y, b.y),
});
const boxStyle = (rect: Rect): CSSProperties => ({
  left: rect.left, top: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top,
});
const errorText = (reason: unknown) => typeof reason === 'string' ? reason : '截图操作失败，请重试。';

function RecognizedText({ value, close }: { value: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [notice, setNotice] = useState('');
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="screenshot-ocr" onCancel={close} aria-labelledby="recognized-heading">
    <h2 id="recognized-heading">文字识别</h2>
    <textarea aria-label="识别结果" readOnly value={value}/>
    <div className="actions">
      <button className="primary" onClick={() => void invoke('copy_screenshot_text', { text: value })
        .then(() => setNotice('文字已复制')).catch(() => setNotice('复制失败'))}><Copy size={15}/>复制文字</button>
      <button className="secondary" onClick={close}>关闭</button>
      <span role="status">{notice}</span>
    </div>
  </dialog>;
}

export function ScreenshotOverlay({ mac }: { mac: boolean }) {
  const [screen, setScreen] = useState<OverlayState>();
  const [draft, setDraft] = useState<Rect>();
  const [selected, setSelected] = useState<{ rect: Rect; capture: boolean; preview: ScreenshotPreview; id: number }>();
  const [windows, setWindows] = useState<ScreenshotWindow[]>();
  const [recognized, setRecognized] = useState<string>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [scrolling, setScrolling] = useState(false);
  const anchor = useRef<Anchor>(undefined);
  const identity = useRef(0);
  const busyRef = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const close = () => void invoke('close_desktop_screenshot').catch(reason => setNotice(errorText(reason)));

  function center(preview: ScreenshotPreview) {
    const scale = Math.min(1, (innerWidth - 56) / preview.width, (innerHeight - 152) / preview.height);
    const width = preview.width * scale;
    const height = preview.height * scale;
    setSelected({
      preview, id: ++identity.current, capture: false,
      rect: { left: (innerWidth - width) / 2, right: (innerWidth + width) / 2,
        top: (innerHeight - height - 40) / 2, bottom: (innerHeight + height - 40) / 2 },
    });
  }

  useEffect(() => {
    let active = true;
    const ready = listen<ScreenshotPreview>('screenshot-ready', ({ payload }) => {
      setScrolling(false);
      setNotice('');
      center(payload);
    });
    const failure = listen<string>('screenshot-error', ({ payload }) => { setScrolling(false); setNotice(payload); });
    void Promise.all([ready, failure]).then(() => invoke<OverlayState>('screenshot_overlay_state'))
      .then(value => { if (active) setScreen(value); })
      .catch(reason => { if (active) setNotice(errorText(reason)); });
    function keydown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]') && !busyRef.current) close();
    }
    window.addEventListener('keydown', keydown);
    return () => {
      active = false;
      window.removeEventListener('keydown', keydown);
      for (const subscription of [ready, failure]) void subscription.then(off => off(), () => {});
    };
  }, []);

  async function perform(operation: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setNotice('');
    try { await operation(); }
    catch (reason) { setNotice(errorText(reason)); }
    finally { busyRef.current = false; setBusy(false); }
  }

  const position = (event: PointerEvent): Position => ({
    x: clamp(event.clientX, 0, innerWidth), y: clamp(event.clientY, 0, innerHeight),
  });
  const selection = (rect: Rect) => ({
    monitor: screen?.monitor, left: rect.left / innerWidth, right: rect.right / innerWidth,
    top: rect.top / innerHeight, bottom: rect.bottom / innerHeight,
  });
  function rectAt(event: PointerEvent, gesture: Anchor) {
    const point = position(event);
    if (!gesture.rect || !gesture.corner) return rectangle(gesture.start, point);
    const { left, top, right, bottom } = gesture.rect;
    const west = gesture.corner.includes('w');
    const north = gesture.corner.includes('n');
    const x = clamp(point.x + (west ? left : right) - gesture.start.x, 0, innerWidth);
    const y = clamp(point.y + (north ? top : bottom) - gesture.start.y, 0, innerHeight);
    return { left: west ? Math.min(x, right - 4) : left, right: west ? right : Math.max(x, left + 4),
      top: north ? Math.min(y, bottom - 4) : top, bottom: north ? bottom : Math.max(y, top + 4) };
  }

  function start(event: PointerEvent, corner?: string) {
    if (!screen || !root.current || event.button !== 0 || busyRef.current || scrolling) return;
    event.stopPropagation();
    const at = position(event);
    anchor.current = { start: at, corner, rect: corner ? selected?.rect : undefined };
    root.current.setPointerCapture(event.pointerId);
    setDraft(corner && selected ? selected.rect : rectangle(at, at));
    setNotice('');
  }

  function finish(event: PointerEvent) {
    const gesture = anchor.current;
    if (!gesture) return;
    anchor.current = undefined;
    setDraft(undefined);
    const rect = rectAt(event, gesture);
    if (rect.right - rect.left < 4 || rect.bottom - rect.top < 4) return;
    void perform(async () => {
      const preview = await invoke<ScreenshotPreview>('crop_screenshot_region', { selection: selection(rect) });
      setSelected({ rect, capture: true, preview, id: ++identity.current });
    });
  }

  function runAction(operation: ScreenshotAction) {
    return perform(async () => {
      if (operation === 'scroll' && selected?.capture) {
        setScrolling(true);
        try { await invoke('begin_scroll_screenshot', { selection: selection(selected.rect) }); }
        catch (reason) { setScrolling(false); throw reason; }
      } else if (operation === 'ocr') {
        const value = await invoke<string>('recognize_screenshot');
        if (value.trim()) setRecognized(value); else setNotice('这张截图里没有识别到文字。');
      } else if (operation === 'pin') {
        await invoke('pin_screenshot');
        close();
      } else if (operation === 'copy' || operation === 'save') {
        if (!await invoke<boolean>('output_screenshot', { save: operation === 'save' })) return;
        if (operation === 'copy' && screen?.copyFeedback) {
          setNotice('截图已复制');
          await new Promise(resolve => window.setTimeout(resolve, 550));
        }
        close();
      }
    });
  }

  const rect = draft ?? selected?.rect;
  const size = selected && !draft ? selected.preview : rect && screen ? {
    width: Math.round((rect.right - rect.left) / innerWidth * screen.preview.width),
    height: Math.round((rect.bottom - rect.top) / innerHeight * screen.preview.height),
  } : undefined;
  const toolbar = rect && {
    left: clamp(rect.left, 10, innerWidth - 630),
    top: rect.bottom + 90 < innerHeight ? rect.bottom + 12 : clamp(rect.top - 72, 10, innerHeight - 88),
  };
  return <div className="capture-overlay" ref={root} aria-label="桌面截图"
    onPointerMove={event => { if (anchor.current) setDraft(rectAt(event, anchor.current)); }}
    onPointerUp={finish} onLostPointerCapture={() => { anchor.current = undefined; setDraft(undefined); }}>
    {screen && <img className="capture-desktop" src={screen.preview.url} alt="" draggable={false}/>}
    <div className="capture-selector" onPointerDown={event => start(event)}/>
    {!rect && <div className="capture-dim"/>}
    {rect && <div className="capture-frame" style={boxStyle(rect)} aria-hidden="true">
      {size && <span className={"capture-dimensions" + (rect.top < 35 ? ' capture-dimensions-inside' : '')}>{size.width} × {size.height} 像素</span>}
    </div>}
    {selected && <div hidden={Boolean(draft || scrolling)}>
      <ScreenshotEditor key={selected.id} style={boxStyle(selected.rect)} toolbar={toolbar ?? {}} action={runAction}
        close={close} scroll={selected.capture} blocked={busy}/>
      {selected.capture && corners.map(corner => <div key={corner} className={`capture-handle capture-handle-${corner}`}
        style={{ left: corner.includes('w') ? selected.rect.left : selected.rect.right,
          top: corner.includes('n') ? selected.rect.top : selected.rect.bottom }} onPointerDown={event => start(event, corner)}/>)}
    </div>}
    {!rect && <div className="capture-start">
      <Focus size={21}/><span>{screen ? '拖动框选截图区域' : '正在读取屏幕…'}</span>
      <button disabled={!screen || busy} title="窗口截图" aria-label="窗口截图" onClick={() => void perform(async () =>
        setWindows(await invoke<ScreenshotWindow[]>('list_screenshot_windows')))}><AppWindow size={18}/></button>
      <button disabled={!screen || busy} title="读取剪贴板图片" aria-label="读取剪贴板图片" onClick={() => void perform(async () =>
        center(await invoke<ScreenshotPreview>('read_screenshot_clipboard', { append: false })))}><Clipboard size={18}/></button>
      <button title="退出截图 (Esc)" aria-label="退出截图" onClick={close}><X size={18}/></button>
    </div>}
    {(notice || scrolling) && <p className="capture-overlay-notice" role="status">
      {scrolling && screen ? `向下滚动，按 ${displayCaptureShortcut(screen.shortcut, mac)} 结束。` : notice}</p>}
    {windows && <WindowPicker windows={windows} onCapture={result => { center(result); setWindows(undefined); }}
      onClose={() => setWindows(undefined)}/>}
    {recognized && <RecognizedText value={recognized} close={() => setRecognized(undefined)}/>}
  </div>;
}
