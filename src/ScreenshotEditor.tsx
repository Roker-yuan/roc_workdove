import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ArrowUpRight, Circle, Copy, Crop, Download, Grid2X2, Highlighter, ListOrdered, MousePointer2, Pencil, Pin, ScanText, ScrollText, Slash, Square, Trash2, Type, Undo2, X } from 'lucide-react';
import type { ScreenshotPreview } from './ScreenshotWorkspace';

const tools = [
  { id: 'arrow', label: '箭头', icon: ArrowUpRight },
  { id: 'rectangle', label: '矩形', icon: Square },
  { id: 'ellipse', label: '椭圆', icon: Circle },
  { id: 'line', label: '直线', icon: Slash },
  { id: 'draw', label: '画笔', icon: Pencil },
  { id: 'text', label: '文字', icon: Type },
  { id: 'pixelate', label: '马赛克', icon: Grid2X2 },
  { id: 'step', label: '步骤编号', icon: ListOrdered },
  { id: 'highlight', label: '高亮', icon: Highlighter },
  { id: 'crop', label: '裁剪', icon: Crop },
] as const;
type Tool = typeof tools[number]['id'];
const strokeTools = new Set<Tool>(['arrow', 'line', 'rectangle', 'ellipse', 'draw']);
const strokeWidths = [2, 4, 8];
type Point = { x: number; y: number };
type Mark = { tool: Tool; from: Point; to: Point; points: Point[]; color: string; text: string; strokeWidth: number };
type Area = { left: number; top: number; width: number; height: number };
const bounds = (mark: Mark) => ({
  x: Math.min(mark.from.x, mark.to.x), y: Math.min(mark.from.y, mark.to.y),
  w: Math.abs(mark.from.x - mark.to.x), h: Math.abs(mark.from.y - mark.to.y),
});
const annotationSize = (width: number) => Math.max(3, width / 480);
const annotationFont = (width: number) => `600 ${annotationSize(width) * 7}px sans-serif`;
let textMeasure: CanvasRenderingContext2D | null = null;

function visualBounds(width: number, mark: Mark) {
  if (mark.tool === 'text') {
    textMeasure ??= document.createElement('canvas').getContext('2d');
    if (textMeasure) textMeasure.font = annotationFont(width);
    const w = textMeasure?.measureText(mark.text).width ?? 0;
    return { x: mark.from.x, y: mark.from.y, w, h: annotationSize(width) * 8 };
  }
  if (mark.tool === 'step') {
    const radius = annotationSize(width) * 5;
    return { x: mark.from.x - radius, y: mark.from.y - radius, w: radius * 2, h: radius * 2 };
  }
  if (mark.tool === 'draw') {
    let { x, y, w, h } = bounds(mark);
    for (const point of mark.points) {
      const right = Math.max(x + w, point.x);
      const bottom = Math.max(y + h, point.y);
      x = Math.min(x, point.x);
      y = Math.min(y, point.y);
      w = right - x;
      h = bottom - y;
    }
    return { x, y, w, h };
  }
  return bounds(mark);
}

function nearSegment(point: Point, start: Point, end: Point, distance: number) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const offset = lengthSquared
    ? Math.min(1, Math.max(0, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(point.x - start.x - offset * dx, point.y - start.y - offset * dy) <= distance;
}

function arrowHead(mark: Mark) {
  const dx = mark.to.x - mark.from.x;
  const dy = mark.to.y - mark.from.y;
  const angle = Math.atan2(dy, dx);
  const length = Math.min(mark.strokeWidth * 5, Math.hypot(dx, dy) * .5);
  return [-1, 1].map(side => ({
    x: mark.to.x - length * Math.cos(angle + side * Math.PI / 6),
    y: mark.to.y - length * Math.sin(angle + side * Math.PI / 6),
  }));
}

function hits(canvas: HTMLCanvasElement, mark: Mark, point: Point, margin: number) {
  const tolerance = margin + mark.strokeWidth / 2;
  if (mark.tool === 'line' || mark.tool === 'arrow') {
    return nearSegment(point, mark.from, mark.to, tolerance) ||
      (mark.tool === 'arrow' && arrowHead(mark).some(end => nearSegment(point, mark.to, end, tolerance)));
  }
  if (mark.tool === 'draw') {
    return mark.points.some((end, index) => nearSegment(point, mark.points[index - 1] ?? mark.from, end, tolerance));
  }
  const { x, y, w, h } = visualBounds(canvas.width, mark);
  return point.x >= x - margin && point.x <= x + w + margin &&
    point.y >= y - margin && point.y <= y + h + margin;
}

function lastMatching(marks: Mark[], matches: (mark: Mark) => boolean) {
  for (let index = marks.length - 1; index >= 0; index--) {
    if (matches(marks[index])) return index;
  }
  return -1;
}

function moveMark(canvas: HTMLCanvasElement, mark: Mark, from: Point, to: Point) {
  const { x, y, w, h } = visualBounds(canvas.width, mark);
  const dx = Math.max(Math.min(0, -x), Math.min(to.x - from.x, Math.max(0, canvas.width - x - w)));
  const dy = Math.max(Math.min(0, -y), Math.min(to.y - from.y, Math.max(0, canvas.height - y - h)));
  const translate = (point: Point) => ({ x: point.x + dx, y: point.y + dy });
  return { ...mark, from: translate(mark.from), to: translate(mark.to), points: mark.points.map(translate) };
}

function draw(context: CanvasRenderingContext2D, mark: Mark) {
  const { x, y, w, h } = bounds(mark);
  const size = annotationSize(context.canvas.width);
  context.save();
  context.strokeStyle = mark.color;
  context.fillStyle = mark.color;
  context.lineWidth = strokeTools.has(mark.tool) ? mark.strokeWidth : size;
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
      context.moveTo(mark.from.x, mark.from.y);
      context.lineTo(end.x, end.y);
      for (const point of arrowHead(mark)) {
        context.moveTo(end.x, end.y);
        context.lineTo(point.x, point.y);
      }
      context.stroke();
      break;
    }
    case 'text':
      context.font = annotationFont(context.canvas.width);
      context.textBaseline = 'top';
      context.fillText(mark.text, x, y);
      break;
    case 'step': {
      const radius = size * 5;
      context.arc(x, y, radius, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = '#fff';
      context.textBaseline = 'alphabetic';
      context.textAlign = 'left';
      context.font = `700 ${radius}px sans-serif`;
      let glyph = context.measureText(mark.text);
      const maxWidth = radius * 1.55;
      const width = glyph.actualBoundingBoxLeft + glyph.actualBoundingBoxRight;
      if (width > maxWidth) {
        context.font = `700 ${radius * maxWidth / width}px sans-serif`;
        glyph = context.measureText(mark.text);
      }
      context.fillText(mark.text,
        x + (glyph.actualBoundingBoxLeft - glyph.actualBoundingBoxRight) / 2,
        y + (glyph.actualBoundingBoxAscent - glyph.actualBoundingBoxDescent) / 2);
      break;
    }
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
export function ScreenshotEditor({ style, revision, close, action, scroll, blocked }: {
  style: Area; revision: number; close: () => void;
  action: (operation: ScreenshotAction, editedPng?: ArrayBuffer) => Promise<void>; scroll: boolean; blocked: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const [toolbarSize, setToolbarSize] = useState({ width: 0, height: 0 });
  const [loaded, setLoaded] = useState<{ image: HTMLImageElement; revision: number }>();
  const original = loaded?.revision === revision ? loaded.image : undefined;
  const [tool, setTool] = useState<Tool | 'select'>('rectangle');
  const [color, setColor] = useState('#fa4e53');
  const [strokeWidth, setStrokeWidth] = useState(2);
  const [text, setText] = useState('');
  const [{ marks, history }, setDrawing] = useState<{ marks: Mark[]; history: Mark[][] }>({ marks: [], history: [] });
  const [selectedIndex, setSelectedIndex] = useState<number>();
  const selected = selectedIndex === undefined ? undefined : marks[selectedIndex];
  const [moving, setMoving] = useState<Mark>();
  const moveGesture = useRef<{ index: number; from: Point; mark: Mark }>(undefined);
  const [active, setActive] = useState<Mark>();
  const gesture = useRef<Mark>(undefined);
  const committed = useRef(false);
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const displayed = moving ? marks.map((mark, index) => index === selectedIndex ? moving : mark) : marks;
  const crop = displayed[lastMatching(displayed, mark => mark.tool === 'crop')] as Mark | undefined;
  const pixelRatio = original ? original.naturalWidth / style.width : 1;
  const verticalRatio = original ? original.naturalHeight / style.height : 1;

  function changeMarks(change: (current: Mark[]) => Mark[]) {
    setDrawing(current => ({ marks: change(current.marks), history: [...current.history.slice(-39), current.marks] }));
  }

  function editSelected(changes: Partial<Mark>) {
    changeMarks(current => current.map((mark, index) => index === selectedIndex ? { ...mark, ...changes } : mark));
  }

  function removeSelected() {
    if (selectedIndex === undefined) return;
    changeMarks(current => {
      let step = 0;
      return current.filter((_, index) => index !== selectedIndex).map(mark =>
        mark.tool === 'step' ? { ...mark, text: String(++step) } : mark);
    });
    setSelectedIndex(undefined);
  }

  function undo() {
    setDrawing(current => {
      const previous = current.history.at(-1);
      return previous ? { marks: previous, history: current.history.slice(0, -1) } : current;
    });
    setSelectedIndex(undefined);
  }

  useEffect(() => {
    let alive = true;
    committed.current = false;
    void invoke<string>('original_screenshot').then(url => {
      const image = new Image();
      image.src = url;
      return image.decode().then(() => image);
    }).then(image => { if (alive) setLoaded({ image, revision }); }).catch(() => { if (alive) setNotice('无法加载原图。'); });
    return () => { alive = false; };
  }, [revision]);

  useLayoutEffect(() => {
    const element = toolbar.current;
    if (!element) return;
    function measure() {
      const { width, height } = element!.getBoundingClientRect();
      if (width && height) setToolbarSize(current =>
        current.width === width && current.height === height ? current : { width, height });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [revision]);

  useLayoutEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context || !original) return;
    context.clearRect(0, 0, element.width, element.height);
    context.drawImage(original, 0, 0);
    displayed.filter(mark => mark.tool !== 'crop').forEach(mark => draw(context, mark));
    if (active || crop) draw(context, (active || crop)!);
  }, [active, crop, original, displayed]);

  function point(event: PointerEvent<HTMLCanvasElement>) {
    const element = event.currentTarget;
    const box = element.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(element.width, Math.round((event.clientX - box.left) * element.width / box.width))),
      y: Math.max(0, Math.min(element.height, Math.round((event.clientY - box.top) * element.height / box.height))),
    };
  }

  function start(event: PointerEvent<HTMLCanvasElement>) {
    if (!original || event.button !== 0 || gesture.current || saving || blocked) return;
    const from = point(event);
    if (tool === 'select') {
      const index = lastMatching(marks, mark => (mark.tool !== 'crop' || mark === crop) &&
        hits(event.currentTarget, mark, from, pixelRatio * 5));
      setSelectedIndex(index < 0 ? undefined : index);
      if (index >= 0) {
        event.currentTarget.setPointerCapture(event.pointerId);
        moveGesture.current = { index, from, mark: marks[index] };
      }
      return;
    }
    if (tool === 'text' && !text.trim()) { setNotice('请先输入标注文字。'); return; }
    setNotice('');
    const label = tool === 'step' ? String(marks.filter(mark => mark.tool === 'step').length + 1) : text.trim();
    const mark = { tool, from, to: from, color, text: label, points: [], strokeWidth: strokeWidth * pixelRatio };
    if (tool === 'text' || tool === 'step') { changeMarks(items => [...items, mark]); return; }
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = mark;
    setActive(mark);
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    if (moveGesture.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
      const { from, mark } = moveGesture.current;
      setMoving(moveMark(event.currentTarget, mark, from, point(event)));
      return;
    }
    if (!gesture.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const to = point(event);
    const mark = gesture.current;
    gesture.current = { ...mark, to, points: mark.tool === 'draw' ? [...mark.points, to] : [] };
    setActive(gesture.current);
  }

  function finish(event: PointerEvent<HTMLCanvasElement>) {
    if (moveGesture.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
      const { index, from, mark } = moveGesture.current;
      const to = point(event);
      moveGesture.current = undefined;
      setMoving(undefined);
      if (from.x !== to.x || from.y !== to.y) {
        const moved = moveMark(event.currentTarget, mark, from, to);
        changeMarks(items => items.map((item, idx) => idx === index ? moved : item));
      }
      return;
    }
    const mark = gesture.current;
    if (!mark || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    gesture.current = undefined;
    setActive(undefined);
    const complete = { ...mark, to: point(event) };
    const { w, h } = bounds(complete);
    if (mark.tool === 'draw' ? mark.points.length > 0 : (mark.tool === 'arrow' || mark.tool === 'line') ? w + h > 2 : w > 2 && h > 2) {
      changeMarks(items => [...items, complete]);
    }
  }

  async function save(operation: ScreenshotAction) {
    if (!original || saving || blocked || moveGesture.current) return;
    if ((!marks.length && !committed.current) || operation === 'scroll') { await action(operation); return; }
    setSaving(true);
    try {
      let output = canvas.current;
      if (!output || active || crop) {
        output = document.createElement('canvas');
        output.width = original.naturalWidth;
        output.height = original.naturalHeight;
        const context = output.getContext('2d');
        if (!context) throw new Error('无法处理截图。');
        context.drawImage(original, 0, 0);
        marks.filter(mark => mark.tool !== 'crop').forEach(mark => draw(context, mark));
      }
      if (crop) {
        const { x, y, w, h } = bounds(crop);
        const clipped = document.createElement('canvas');
        clipped.width = w;
        clipped.height = h;
        clipped.getContext('2d')?.drawImage(output, x, y, w, h, 0, 0, w, h);
        output = clipped;
      }
      if (operation === 'copy') {
        const data = await new Promise<Blob | null>(resolve => output.toBlob(resolve, 'image/png'));
        if (!data) throw new Error('无法处理截图。');
        await action('copy', await data.arrayBuffer());
        return;
      }
      await invoke<ScreenshotPreview>('apply_screenshot', { png: output.toDataURL('image/png').split(',')[1] });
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
          event.target instanceof Element && event.target.closest('input, textarea, select, button')) return;
      if (event.key === 'Enter' || (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c') {
        event.preventDefault();
        copyRef.current?.click();
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (!saving && !blocked) undo();
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && selected && !saving && !blocked) {
        event.preventDefault();
        removeSelected();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saving, blocked, selectedIndex, selected]);

  const mark = moving ?? selected;
  const outline = mark && original ? visualBounds(original.naturalWidth, mark) : undefined;
  const currentTool = selected?.tool ?? tool;
  const toolbarLeft = Math.max(10, Math.min(style.left, innerWidth - toolbarSize.width - 10));
  const below = style.top + style.height + 12;
  const above = style.top - toolbarSize.height - 12;
  const toolbarTop = below + toolbarSize.height <= innerHeight - 10 || above < 10
    ? Math.max(10, Math.min(below, innerHeight - toolbarSize.height - 10)) : above;

  return <>
    {original && <canvas aria-label="截图标注画布" className="capture-canvas" data-selecting={tool === 'select' ? '' : undefined} style={style} ref={canvas}
      width={original.naturalWidth} height={original.naturalHeight} onPointerDown={start} onPointerMove={move}
      onPointerUp={finish} onLostPointerCapture={() => {
        gesture.current = undefined; moveGesture.current = undefined; setActive(undefined); setMoving(undefined);
      }}/>}
    {outline && <div className="capture-mark-outline" aria-hidden="true" style={{
      left: style.left + outline.x / pixelRatio - 4, top: style.top + outline.y / verticalRatio - 4,
      width: outline.w / pixelRatio + 8, height: outline.h / verticalRatio + 8,
    }}/>}
    <div className="capture-toolbar" ref={toolbar} style={{ left: toolbarLeft, top: toolbarTop }}>
      <div className="capture-tool-group" role="group" aria-label="标注工具">
        <button type="button" disabled={saving || blocked} aria-label="选择标注" title="选择或移动标注"
          aria-pressed={tool === 'select'} onClick={() => setTool('select')}><MousePointer2 size={17}/></button>
        {tools.map(item => <button key={item.id} type="button" disabled={saving || blocked} aria-label={item.label}
          title={item.label} aria-pressed={item.id === tool} onClick={() => { setTool(item.id); setSelectedIndex(undefined); }}><item.icon size={17}/></button>)}
        {currentTool !== 'select' && strokeTools.has(currentTool) && <select className="capture-stroke-width" aria-label="线条粗细" title="线条粗细"
          value={selected ? Math.round(selected.strokeWidth / pixelRatio) : strokeWidth} disabled={saving || blocked}
          onChange={event => {
            const width = Number(event.target.value);
            if (selected) editSelected({ strokeWidth: width * pixelRatio }); else setStrokeWidth(width);
          }}>
          {strokeWidths.map(width => <option key={width} value={width}>{width} px</option>)}
        </select>}
        <input aria-label="标注颜色" type="color" value={selected?.color ?? color} disabled={saving || blocked}
          onChange={event => { if (selected) editSelected({ color: event.target.value }); else setColor(event.target.value); }}/>
        {selected && <button disabled={saving || blocked} aria-label="删除所选标注" title="删除所选标注"
          onClick={removeSelected}><Trash2 size={17}/></button>}
        <button disabled={!history.length || saving || blocked} aria-label="撤销" title="撤销" onClick={undo}><Undo2 size={17}/></button>
        {currentTool === 'text' && <input className="capture-text" aria-label="标注文字" placeholder={selected ? '编辑文字' : '输入文字后点击选区'}
          value={selected?.text ?? text} maxLength={120} disabled={saving || blocked}
          onChange={event => { if (selected) editSelected({ text: event.target.value }); else setText(event.target.value); }}/>}
      </div>
      <div className="capture-tool-group" role="group" aria-label="截图操作">
        {scroll && <button disabled={saving || blocked} aria-label="滚动截图" title="滚动截图"
          onClick={() => void save('scroll')}><ScrollText size={17}/></button>}
        <button disabled={saving || blocked} aria-label="识别文字" title="识别文字" onClick={() => void save('ocr')}><ScanText size={17}/></button>
        <button disabled={saving || blocked} aria-label="置顶贴图" title="置顶贴图" onClick={() => void save('pin')}><Pin size={17}/></button>
        <button disabled={saving || blocked} aria-label="保存截图" title="保存截图" onClick={() => void save('save')}><Download size={17}/></button>
        <button aria-label="退出截图" title="退出截图 (Esc)" disabled={saving || blocked} onClick={close}><X size={17}/></button>
        <button ref={copyRef} disabled={!original || saving || blocked}
          aria-label="复制截图" title="复制截图 (Enter)" onClick={() => void save('copy')}>
          <Copy size={17} aria-hidden="true"/>
        </button>
      </div>
      {notice && <span className="capture-toolbar-error" role="alert">{notice}</span>}
    </div>
  </>;
}
