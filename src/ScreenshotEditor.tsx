import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ArrowUpRight, Circle, Copy, Crop, Download, Grid2X2, Highlighter, ListOrdered, MoveUpRight, Pencil, Pin, ScanText, ScrollText, Square, Type, Undo2, X } from 'lucide-react';
import type { ScreenshotPreview } from './ScreenshotWorkspace';

const tools = [
  { id: 'arrow', label: '箭头', icon: ArrowUpRight },
  { id: 'rectangle', label: '矩形', icon: Square },
  { id: 'ellipse', label: '椭圆', icon: Circle },
  { id: 'line', label: '直线', icon: MoveUpRight },
  { id: 'draw', label: '画笔', icon: Pencil },
  { id: 'text', label: '文字', icon: Type },
  { id: 'pixelate', label: '马赛克', icon: Grid2X2 },
  { id: 'step', label: '步骤编号', icon: ListOrdered },
  { id: 'highlight', label: '高亮', icon: Highlighter },
  { id: 'crop', label: '裁剪', icon: Crop },
] as const;
type Tool = typeof tools[number]['id'];
type Point = { x: number; y: number };
type Mark = { tool: Tool; from: Point; to: Point; points: Point[]; color: string; text: string };
const bounds = (mark: Mark) => ({
  x: Math.min(mark.from.x, mark.to.x), y: Math.min(mark.from.y, mark.to.y),
  w: Math.abs(mark.from.x - mark.to.x), h: Math.abs(mark.from.y - mark.to.y),
});

function draw(context: CanvasRenderingContext2D, mark: Mark) {
  const { x, y, w, h } = bounds(mark);
  const size = Math.max(3, context.canvas.width / 480);
  context.save();
  context.strokeStyle = mark.color;
  context.fillStyle = mark.color;
  context.lineWidth = size;
  context.lineJoin = context.lineCap = 'round';
  context.beginPath();

  switch (mark.tool) {
    case 'rectangle': context.strokeRect(x, y, w, h); break;
    case 'ellipse':
      context.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      context.stroke();
      break;
    case 'draw':
      context.moveTo(mark.from.x, mark.from.y);
      mark.points.forEach(point => context.lineTo(point.x, point.y));
      context.stroke();
      break;
    case 'line':
      context.moveTo(mark.from.x, mark.from.y);
      context.lineTo(mark.to.x, mark.to.y);
      context.stroke();
      break;
    case 'arrow': {
      const end = mark.to;
      const angle = Math.atan2(end.y - mark.from.y, end.x - mark.from.x);
      const length = size * 5;
      context.moveTo(mark.from.x, mark.from.y);
      context.lineTo(end.x, end.y);
      for (const side of [-1, 1]) {
        const edge = angle + side * Math.PI / 6;
        context.moveTo(end.x, end.y);
        context.lineTo(end.x - length * Math.cos(edge), end.y - length * Math.sin(edge));
      }
      context.stroke();
      break;
    }
    case 'text':
      context.font = `600 ${size * 7}px sans-serif`;
      context.textBaseline = 'top';
      context.fillText(mark.text, x, y);
      break;
    case 'step':
      context.arc(x, y, size * 5, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = '#fff';
      context.textBaseline = 'middle';
      context.textAlign = 'center';
      context.font = `700 ${size * 5}px sans-serif`;
      context.fillText(mark.text, x, y + size / 3);
      break;
    case 'highlight':
      context.fillStyle = '#0009';
      context.rect(0, 0, context.canvas.width, context.canvas.height);
      context.rect(x, y, w, h);
      context.fill('evenodd');
      break;
    case 'pixelate': {
      const sample = document.createElement('canvas');
      sample.width = Math.max(1, Math.ceil(w / (size * 5)));
      sample.height = Math.max(1, Math.ceil(h / (size * 5)));
      const reduced = sample.getContext('2d');
      if (reduced && w > 0 && h > 0) {
        reduced.drawImage(context.canvas, x, y, w, h, 0, 0, sample.width, sample.height);
        context.imageSmoothingEnabled = false;
        context.drawImage(sample, x, y, w, h);
      }
      break;
    }
    case 'crop':
      context.setLineDash([size * 2, size * 2]);
      context.strokeRect(x, y, w, h);
      break;
  }

  context.restore();
}

export type ScreenshotAction = 'copy' | 'save' | 'pin' | 'ocr' | 'scroll';
export function ScreenshotEditor({ style, toolbar, close, action, scroll, blocked }: {
  style: CSSProperties; toolbar: CSSProperties; close: () => void;
  action: (operation: ScreenshotAction) => Promise<void>; scroll: boolean; blocked: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [original, setOriginal] = useState<HTMLImageElement>();
  const [tool, setTool] = useState<Tool>('rectangle');
  const [color, setColor] = useState('#fa4e53');
  const [text, setText] = useState('');
  const [marks, setMarks] = useState<Mark[]>([]);
  const [active, setActive] = useState<Mark>();
  const gesture = useRef<Mark>(undefined);
  const committed = useRef(false);
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const crop = [...marks].reverse().find(mark => mark.tool === 'crop');

  useEffect(() => {
    let alive = true;
    void invoke<string>('original_screenshot').then(url => {
      const image = new Image();
      image.src = url;
      return image.decode().then(() => image);
    }).then(image => { if (alive) setOriginal(image); }).catch(() => { if (alive) setNotice('无法加载原图。'); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context || !original) return;
    context.clearRect(0, 0, element.width, element.height);
    context.drawImage(original, 0, 0);
    marks.filter(mark => mark.tool !== 'crop').forEach(mark => draw(context, mark));
    if (active || crop) draw(context, (active || crop)!);
  }, [active, crop, original, marks]);

  function point(event: PointerEvent<HTMLCanvasElement>) {
    const element = event.currentTarget;
    const box = element.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(element.width, Math.round((event.clientX - box.left) * element.width / box.width))),
      y: Math.max(0, Math.min(element.height, Math.round((event.clientY - box.top) * element.height / box.height))),
    };
  }

  function start(event: PointerEvent<HTMLCanvasElement>) {
    if (!original || event.button !== 0 || gesture.current || saving) return;
    if (tool === 'text' && !text.trim()) { setNotice('请先输入标注文字。'); return; }
    setNotice('');
    const from = point(event);
    const label = tool === 'step' ? String(marks.filter(mark => mark.tool === 'step').length + 1) : text.trim();
    const mark = { tool, from, to: from, color, text: label, points: [] };
    if (tool === 'text' || tool === 'step') { setMarks(items => [...items, mark]); return; }
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = mark;
    setActive(mark);
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    if (!gesture.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const to = point(event);
    const mark = gesture.current;
    gesture.current = { ...mark, to, points: mark.tool === 'draw' ? [...mark.points, to] : [] };
    setActive(gesture.current);
  }

  function finish(event: PointerEvent<HTMLCanvasElement>) {
    const mark = gesture.current;
    if (!mark || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    gesture.current = undefined;
    setActive(undefined);
    const complete = { ...mark, to: point(event) };
    const { w, h } = bounds(complete);
    if (mark.tool === 'draw' ? mark.points.length > 0 : (mark.tool === 'arrow' || mark.tool === 'line') ? w + h > 2 : w > 2 && h > 2) {
      setMarks(items => [...items, complete]);
    }
  }

  async function save(operation: ScreenshotAction) {
    if (!original || saving || blocked) return;
    if ((!marks.length && !committed.current) || operation === 'scroll') { await action(operation); return; }
    setSaving(true);
    try {
      const output = document.createElement('canvas');
      output.width = original.naturalWidth;
      output.height = original.naturalHeight;
      const context = output.getContext('2d');
      if (!context) throw new Error('无法处理截图。');
      context.drawImage(original, 0, 0);
      marks.filter(mark => mark.tool !== 'crop').forEach(mark => draw(context, mark));
      if (crop) {
        const { x, y, w, h } = bounds(crop);
        const clipped = document.createElement('canvas');
        clipped.width = w;
        clipped.height = h;
        clipped.getContext('2d')?.drawImage(output, x, y, w, h, 0, 0, w, h);
        await invoke<ScreenshotPreview>('apply_screenshot', { png: clipped.toDataURL('image/png').split(',')[1] });
      } else {
        await invoke<ScreenshotPreview>('apply_screenshot', { png: output.toDataURL('image/png').split(',')[1] });
      }
      committed.current = true;
      await action(operation);
    } catch (reason) {
      setNotice(typeof reason === 'string' ? reason : '应用标注失败，请重试。');
    } finally { setSaving(false); }
  }

  const copyRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || document.querySelector('dialog[open]') ||
          event.target instanceof Element && event.target.closest('input, textarea, button')) return;
      if (event.key === 'Enter' || (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c') {
        event.preventDefault();
        copyRef.current?.click();
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (!saving && !blocked) setMarks(items => items.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saving, blocked]);

  return <>
    {original && <canvas aria-label="截图标注画布" className="capture-canvas" style={style} ref={canvas}
      width={original.naturalWidth} height={original.naturalHeight} onPointerDown={start} onPointerMove={move}
      onPointerUp={finish} onLostPointerCapture={() => { gesture.current = undefined; setActive(undefined); }}/>}
    <div className="capture-toolbar" style={toolbar}>
      <div className="capture-tool-group" role="group" aria-label="标注工具">
        {tools.map(item => <button key={item.id} type="button" disabled={saving || blocked} aria-label={item.label}
          title={item.label} aria-pressed={item.id === tool} onClick={() => setTool(item.id)}><item.icon size={17}/></button>)}
        <input aria-label="标注颜色" type="color" value={color} onChange={event => setColor(event.target.value)}/>
        <button disabled={!marks.length || saving || blocked} aria-label="撤销" title="撤销"
          onClick={() => setMarks(items => items.slice(0, -1))}><Undo2 size={17}/></button>
      </div>
      {tool === 'text' && <input className="capture-text" aria-label="标注文字" placeholder="输入文字后点击选区"
        value={text} maxLength={120} onChange={event => setText(event.target.value)}/>}
      <div className="capture-tool-group" role="group" aria-label="截图操作">
        {scroll && <button disabled={saving || blocked} aria-label="滚动截图" title="滚动截图"
          onClick={() => void save('scroll')}><ScrollText size={17}/></button>}
        <button disabled={saving || blocked} aria-label="识别文字" title="识别文字" onClick={() => void save('ocr')}><ScanText size={17}/></button>
        <button disabled={saving || blocked} aria-label="置顶贴图" title="置顶贴图" onClick={() => void save('pin')}><Pin size={17}/></button>
        <button disabled={saving || blocked} aria-label="保存截图" title="保存截图" onClick={() => void save('save')}><Download size={17}/></button>
        <button aria-label="退出截图" title="退出截图 (Esc)" disabled={saving || blocked} onClick={close}><X size={17}/></button>
        <button ref={copyRef} className="capture-copy" disabled={!original || saving || blocked}
          aria-label="复制截图" title="复制截图 (Enter)" onClick={() => void save('copy')}>
          <Copy size={17} aria-hidden="true"/>
        </button>
      </div>
      {notice && <span className="capture-toolbar-error" role="alert">{notice}</span>}
    </div>
  </>;
}
