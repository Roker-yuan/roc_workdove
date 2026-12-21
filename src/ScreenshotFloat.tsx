import {maskContacts} from './ocrPrivacy';
import './float.css';
import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { listen } from '@tauri-apps/api/event';
import { Copy, X, Pencil, MoreHorizontal } from 'lucide-react';

type Axis = [viewport: number, image: number, offset: number];
type Frame = [Axis, Axis];
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

export function ScreenshotFloat() {
  const host = useRef<HTMLElement>(null);
  const [image, setImage] = useState('');
  const [notice, setNotice] = useState('');
  const [frame, setFrame] = useState<Frame>();
  const [tools, show] = useState(false);
  const [text, read] = useState('');
  const [confirm, ask] = useState(false);
  const controls = useRef<(action: string) => void>(() => {});
  const tip = useRef([0, 0]);
  useEffect(() => {
    const root = host.current!;
    let sensitivity = 1;
    let rounded = false,
      top = true,
      locked = false,
      alpha = 1,
      original = 1,
      dragTimer = 0,
      lastDown = 0,
      resizing = 0,
      rotating = false;
    let lastAt = [0, 0];
    const tool = (action: string, value?: number) => invoke<string>('float_tool', { action, value, locked });
    let active = true,
      busy = false,
      raf = 0,
      hide = 0,
      clear = 0,
      scale = 1,
      target = 1;
    let view: Frame | undefined;
    let anchor = [0, 0];
    // Wheel events can carry client coordinates from *before* the last native move.
    // Keep one image point for the gesture and rebase it by the applied window delta.
    let burst: { screen: number[]; time: number; fraction?: number[] } | undefined;
    let settleAt = 0;
    let inFlightScale = 1;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    let drag: number[] | undefined;
    function tell(text: string) {
      setNotice(text);
      clearTimeout(clear);
      clear = window.setTimeout(() => setNotice(''), 950);
    }
    function reveal() {
      show(true);
      clearTimeout(hide);
      hide = window.setTimeout(() => show(false), 1450);
    }
    const copy = () =>
      void invoke('copy_floating_screenshot')
        .then(() => tell('已复制'))
        .catch(() => tell('复制失败'));
    const close = () =>
      void getCurrentWindow()
        .close()
        .catch(() => tell('关闭失败'));
    const center = () => [innerWidth / 2, innerHeight / 2];
    const reset = () => zoom(1, center());
    async function load(rotated = false) {
      const [url, [w, h], pixels, , speed] =
        await invoke<[string, number[], number, number, number]>('floating_screenshot');
      if (!active) return;
      sensitivity = (speed || 100) / 100;
      original = clamp((pixels || w) / (window.devicePixelRatio * w), 0.1, 32);
      view = [
        [innerWidth, w, 0],
        [innerHeight, h, 0],
      ];
      setFrame(view);
      setImage(url);
      if (rotated) {
        scale = 0;
        zoom(1, center());
      }
    }
    void load().catch(() => {
      setNotice('无法打开贴图');
      show(true);
    });
    let alphaFrame = 0;
    function opacity(value: number) {
      alpha = clamp(value, 0.2, 1);
      if (!alphaFrame)
        alphaFrame = requestAnimationFrame(() => {
          alphaFrame = 0;
          void tool('alpha', alpha).catch(() => tell('调整失败'));
          tell('透明度 ' + Math.round(alpha * 100) + '%');
        });
    }
    async function command(action: string) {
      show(false);
      try {
        if (action.startsWith('tile:')) {
          const next = Number(action.slice(5));
          if (locked || !Number.isFinite(next) || busy || rotating) return;
          clearTimeout(dragTimer);
          const frame = await invoke<[number[],number[]]>('zoom_floating_screenshot',{
            zoom:next, locked:true, cursor:[0,0], fraction:[0,0], wheel:false
          });
          resizing=Date.now();
          burst=undefined;
          view=frame.map(([size,length,offset])=>[size,length,offset]) as Frame;
          scale=target=next;
          setFrame(view);
          return;
        }
        switch (action) {
          case 'copy':
            return copy();
          case 'reset':
            return reset();
          case 'close':
            return close();
          case 'actual':
            return zoom(original, center());
          case 'save':
            if (await invoke('output_screenshot', { save: true })) tell('已保存');
            break;
          case 'ocr': {
            const value = await tool('ocr');
            if (value.trim()) read(value);
            else tell('未识别到文字');
            break;
          }
          case 'alpha':
            return opacity(alpha <= 0.25 ? 1 : Math.ceil(alpha * 4 - 1) / 4);
          case 'top':
            await tool('top', top ? 0 : 1);
            top = !top;
            tell(top ? '已置顶' : '取消置顶');
            break;
          case 'lock':
            await tool('position-lock', locked ? 0 : 1);
            locked = !locked;
            tell(locked ? '已锁定位置' : '已解锁');
            break;
          case 'menu':
            await tool('menu', top ? 1 : 0);
            break;
          case 'rotate':
            if (!busy && !rotating) {
              rotating = true;
              try {
                await tool(action);
                await load(true);
              } finally {
                rotating = false;
              }
            }
            break;
          case 'corners':
            await tool(action, rounded ? 0 : 1);
            rounded = !rounded;
            root.style.borderRadius = rounded ? '9px' : '0';
            break;
          case 'through':
            await tool(action);
            tell('菜单栏可恢复交互');
            break;
          case 'restored':
            tell('已恢复交互');
            break;
          case 'closeAll':
            ask(true);
            break;
          case 'destroy':
            await tool('closeAll');
            break;
          case 'edit':
          case 'hide':
            await tool(action);
            break;
        }
      } catch (e) {
        tell(String(e));
      }
    }
    controls.current = command;
    const events = listen<string>('float-command', (e) => void command(e.payload));
    let moveGeneration = 0;
    function scheduleSnap(generation: number) {
      clearTimeout(dragTimer);
      dragTimer = window.setTimeout(async () => {
        if (!active || busy || locked || raf || generation !== moveGeneration) return;
        const result = await tool('snap').catch(() => null);
        if (result === 'dragging' && active && !busy && generation === moveGeneration) scheduleSnap(generation);
      }, 140);
    }
    const moved = getCurrentWindow().onMoved(() => {
      ++moveGeneration;
      if (!busy && !locked && Date.now() - resizing > 130) scheduleSnap(moveGeneration);
    });
    // Coalesce trackpad deltas and keep at most one native resize in flight.
    function zoom(next: number, at: number[], screen?: number[]) {
      if (!view) return;
      const now = performance.now();
      ++moveGeneration;
      clearTimeout(dragTimer);
      const previous = target;
      target = clamp(next, 0.1, Math.max(8, original));
      // Spread coarse mouse notches over a few frames. High-resolution trackpad
      // input already supplies small steps and should not gain extra latency.
      if (screen && target !== previous) {
        settleAt = Math.abs(Math.log(target / previous)) > 0.09 &&
          !reducedMotion.matches ? now + 72 : 0;
      }
      if (screen && burst && now - burst.time < 240 &&
          Math.hypot(screen[0] - burst.screen[0], screen[1] - burst.screen[1]) < 4) {
        burst.time = now;
      } else {
        burst = screen ? { screen, time: now } : undefined;
        anchor = at;
      }
      tip.current = anchor;
      if (!busy && !raf) raf = requestAnimationFrame(renderZoom);
    }
    async function renderZoom() {
      raf = 0;
      if (!active || !view || (target === scale && (burst || !view.some(([size, length]) => size < length)))) return;
      busy = true;
      clearTimeout(dragTimer);
      const gesture = burst;
      const remaining = settleAt - performance.now();
      const zoom = gesture && remaining > 16 && scale > 0
        ? scale * Math.pow(target / scale, Math.max(0.38, 16 / remaining))
        : target;
      inFlightScale = zoom;
      const fraction = gesture?.fraction ?? (
        scale === 0
          ? [0.5, 0.5]
          : view.map(([size, length, offset], i) =>
              clamp((anchor[i] - offset - Math.max(0, (size - length) / 2)) / length, 0, 1),
            ));
      if (gesture) gesture.fraction = fraction;
      try {
        const result = await invoke<[number[], number[]]>('zoom_floating_screenshot', { zoom, cursor: anchor, fraction, locked, wheel: !!gesture });
        resizing = Date.now();
        if (!active) return;
        if (gesture && gesture === burst) {
          anchor = anchor.map((v, i) => v - (result[i][3] ?? 0));
          tip.current = anchor;
        }
        view = result.map(([size, length, offset]) => [size, length, offset]) as Frame;
        setFrame(view);
        scale = zoom;
        tell(Math.round(zoom * 100) + '%');
      } catch {
        target = scale;
        tell('缩放失败');
      } finally {
        busy = false;
        if (active && target !== scale) raf = requestAnimationFrame(renderZoom);
      }
    }
    // WebKit reports trackpad pinches as cumulative gestures instead of ctrl-wheel.
    let pinch: number | undefined;
    function gesture(e: Event) {
      e.preventDefault();
      if (e.type === 'gestureend') {
        pinch = undefined;
        return;
      }
      if (e.type === 'gesturestart') {
        pinch = target;
        return;
      }
      const event = e as MouseEvent & { scale: number };
      if (pinch === undefined || !Number.isFinite(event.scale)) return;
      show(false);
      zoom(
        pinch * event.scale,
        Number.isFinite(event.clientX) && Number.isFinite(event.clientY) ? [event.clientX, event.clientY] : center(),
      );
    }
    const gestures = ['gesturestart', 'gesturechange', 'gestureend'];
    function wheel(e: WheelEvent) {
      if ((e.target as Element).closest('aside')) return;
      e.preventDefault();
      if (pinch !== undefined || rotating) return;
      const delta = e.deltaY * (e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? 120 : 1);
      if (!delta) return;
      tip.current = [e.clientX, e.clientY];
      if (e.altKey) return opacity(alpha - clamp(delta * 0.001, -0.1, 0.1));
      show(false);
      const step = -clamp(delta * sensitivity * (e.ctrlKey ? 0.009 : 0.0025), -0.32, 0.32);
      // Reversing the wheel cancels pending steps even during a native resize.
      const applied = busy ? inFlightScale : scale;
      const base = applied > 0 && (target - applied) * step < 0 ? applied : target;
      zoom(base * Math.exp(step), [e.clientX, e.clientY], [e.screenX, e.screenY]);
    }
    function key(e: KeyboardEvent) {
      if (root.querySelector('aside')) {
        if (e.key === 'Escape') {
          read('');
          ask(false);
        }
        return;
      }
      if (e.key === '1') zoom(original, center());
      else if ((e.metaKey || e.ctrlKey) && ['s', 'e', 't'].includes(e.key.toLowerCase()))
        void command(({ s: 'save', e: 'edit', t: 'ocr' } as Record<string, string>)[e.key.toLowerCase()]);
      else if (e.key === 'Escape') close();
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') copy();
      else if (e.key === '0') reset();
      else if (['+', '=', '-'].includes(e.key)) zoom(target * (e.key === '-' ? 1 / 1.15 : 1.15), center());
      else return;
      e.preventDefault();
    }
    function down(e: PointerEvent) {
      if (e.button !== 0 || (e.target as Element).closest('button,nav,aside')) return;
      e.preventDefault();
      burst = undefined;
      const now = performance.now();
      if (lastDown && now - lastDown < 320 && Math.hypot(e.screenX - lastAt[0], e.screenY - lastAt[1]) < 5) {
        lastDown = 0;
        zoom(Math.abs(scale - original) < 0.01 ? 1 : original, [e.clientX, e.clientY]);
        return;
      }
      lastDown = now;
      lastAt = [e.screenX, e.screenY];
      if (view && !e.altKey && view.some(([size, length]) => length > size)) {
        root.setPointerCapture(e.pointerId);
        drag = [e.clientX - view[0][2], e.clientY - view[1][2]];
        show(false);
      } else if (!locked) {
        burst = undefined;
        target = busy ? inFlightScale : scale;
        resizing = 0;
        void getCurrentWindow()
          .startDragging()
          .catch(() => tell('无法移动贴图'));
      }
    }
    function move(e: PointerEvent) {
      if (!drag || !view) {
        const stationary = burst && performance.now() - burst.time < 240 &&
          Math.hypot(e.screenX - burst.screen[0], e.screenY - burst.screen[1]) < 4;
        if (!e.buttons && !busy && !stationary) reveal();
        return;
      }
      const coords = [e.clientX, e.clientY];
      view = view.map(([size, length], i) => [
        size,
        length,
        clamp(coords[i] - drag![i], Math.min(0, size - length), 0),
      ]) as Frame;
      setFrame(view);
    }
    function end() {
      drag = undefined;
    }
    function leave() {
      show(false);
    }
    gestures.forEach((type) => root.addEventListener(type, gesture, { passive: false }));
    root.addEventListener('wheel', wheel, { passive: false });
    root.addEventListener('pointerdown', down);
    root.addEventListener('pointermove', move);
    root.addEventListener('lostpointercapture', end);
    root.addEventListener('pointerleave', leave);
    window.addEventListener('keydown', key);
    return () => {
      active = false;
      clearTimeout(dragTimer);
      cancelAnimationFrame(alphaFrame);
      for (const sub of [events, moved])
        void sub.then(
          (stop) => stop(),
          () => {},
        );
      cancelAnimationFrame(raf);
      clearTimeout(hide);
      clearTimeout(clear);
      gestures.forEach((type) => root.removeEventListener(type, gesture));
      root.removeEventListener('wheel', wheel);
      root.removeEventListener('pointerdown', down);
      root.removeEventListener('pointermove', move);
      root.removeEventListener('lostpointercapture', end);
      root.removeEventListener('pointerleave', leave);
      window.removeEventListener('keydown', key);
    };
  }, []);
  return (
    <section
      ref={host}
      className="screenshot-float"
      data-tools={tools}
      aria-label="置顶截图，滚轮缩放，拖动移动，放大后按住 Alt 拖动窗口，按 0 还原，Esc 关闭"
      onContextMenu={(e) => {
        e.preventDefault();
        controls.current('menu');
      }}
    >
      {image && frame && (
        <img
          src={image}
          alt="置顶截图"
          draggable={false}
          style={{
            width: frame[0][1] > frame[0][0] ? frame[0][1] : '100%',
            height: frame[1][1] > frame[1][0] ? frame[1][1] : '100%',
            transform: 'translate(' + frame[0][2] + 'px,' + frame[1][2] + 'px)',
          }}
        />
      )}
      <nav aria-label="贴图工具">
        <button title="编辑标注" onClick={() => controls.current('edit')}>
          <Pencil />
        </button>
        <button title="更多操作 · 右键" onClick={() => controls.current('menu')}>
          <MoreHorizontal />
        </button>
        <button title="复制原图 (⌘/Ctrl+C)" disabled={!image} onClick={() => controls.current('copy')}>
          <Copy />
        </button>
        <button title="关闭贴图 (Esc)" onClick={() => controls.current('close')}>
          <X />
        </button>
      </nav>
      {(text || confirm) && (
        <aside>
          {confirm ? (
            <>
              <span>关闭所有贴图？</span>
              <button onClick={() => controls.current('destroy')}>确认关闭</button>
            </>
          ) : (
            <>
              {maskContacts(text)!==text&&<button onClick={()=>read(maskContacts(text))}>隐藏文字中的手机号和邮箱</button>}
              <textarea readOnly value={text} onFocus={(e) => e.target.select()} />
              <button onClick={()=>void invoke('note_from_ocr',{text}).then(()=>read('')).catch(e=>setNotice(String(e)))}>转为随手记</button>
              <button
                onClick={() =>
                  void invoke('copy_float_text', { text })
                    .then(() => read(''))
                    .catch(() => setNotice('复制失败'))
                }
              >
                复制文字
              </button>
            </>
          )}
          <button
            onClick={() => {
              read('');
              ask(false);
            }}
          >
            返回
          </button>
        </aside>
      )}
      {notice && (
        <output
          role="status"
          style={{
            left: clamp(tip.current[0] + 44, 40, innerWidth - 40),
            top: clamp(tip.current[1] + 25, 16, innerHeight - 16),
          }}
        >
          {notice}
        </output>
      )}
    </section>
  );
}
