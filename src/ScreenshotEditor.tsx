import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ZoomIn,
  GripVertical,
  Redo2,
  SquareDashed,
  ArrowUpRight,
  Circle,
  Copy,
  Crop,
  Download,
  Focus,
  Grid2X2,
  Highlighter,
  ListOrdered,
  MousePointer2,
  Pencil,
  Pin,
  ScanText,
  ScrollText,
  Slash,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import type { ScreenshotPreview } from './ScreenshotWorkspace';

const tools = [
  { id: 'arrow', label: '箭头', icon: ArrowUpRight },
  { id: 'rectangle', label: '矩形', icon: Square },
  { id: 'ellipse', label: '椭圆', icon: Circle },
  { id: 'line', label: '直线', icon: Slash },
  { id: 'draw', label: '画笔', icon: Pencil },
  { id: 'marker', label: '马克笔', icon: Highlighter },
  { id: 'text', label: '文字', icon: Type },
  { id: 'mask', label: '实色遮挡', icon: SquareDashed },
  { id: 'pixelate', label: '马赛克', icon: Grid2X2 },
  { id: 'step', label: '步骤编号', icon: ListOrdered },
  { id: 'highlight', label: '高亮', icon: Focus },
  { id: 'magnify', label: '局部放大', icon: ZoomIn },
  { id: 'crop', label: '裁剪', icon: Crop },
] as const;
type Tool = (typeof tools)[number]['id'];
const hotkeys: Record<string, Tool | 'select'> = {
  v: 'select',
  a: 'arrow',
  r: 'rectangle',
  o: 'ellipse',
  l: 'line',
  p: 'draw',
  h: 'marker',
  t: 'text',
  m: 'pixelate',
  x: 'mask',
  n: 'step',
  c: 'crop',
  f: 'highlight',
  z: 'magnify',
};
const strokeTools = new Set<Tool>(['arrow', 'line', 'rectangle', 'ellipse', 'draw', 'marker']);
const strokeWidths = [2, 4, 8];
const markerWidths = [12, 20, 32];
const isFreehand = (tool: Tool) => tool === 'draw' || tool === 'marker';
type Point = { x: number; y: number };
type Mark = {
  tool: Tool;
  from: Point;
  to: Point;
  points: Point[];
  color: string;
  text: string;
  caption?: string;
  strokeWidth: number;
};
type TextEdit = { mark: Mark; index?: number; value: string };
type Area = { left: number; top: number; width: number; height: number };
const bounds = (mark: Mark) => ({
  x: Math.min(mark.from.x, mark.to.x),
  y: Math.min(mark.from.y, mark.to.y),
  w: Math.abs(mark.from.x - mark.to.x),
  h: Math.abs(mark.from.y - mark.to.y),
});
const annotationSize = (width: number) => Math.max(3, width / 480);
const annotationFont = (width: number) => `600 ${annotationSize(width) * 7}px sans-serif`;
let textMeasure: CanvasRenderingContext2D | null = null;

function stepCaption(width: number, mark: Mark) {
  const size = annotationSize(width);
  const radius = size * 5;
  const font = `600 ${size * 5}px sans-serif`;
  textMeasure ??= document.createElement('canvas').getContext('2d');
  if (textMeasure) textMeasure.font = font;
  const w = Math.min(
    (textMeasure?.measureText(mark.caption ?? '').width ?? 0) + size * 6,
    Math.max(1, width - radius * 2 - size * 2),
  );
  const after = mark.from.x + radius + size * 2;
  const before = mark.from.x - radius - size * 2 - w;
  const rightSide = width - after >= mark.from.x - radius - size * 2;
  const x = after + w <= width ? after : before >= 0 ? before : rightSide ? after : Math.max(0, before);
  const available = x >= after ? Math.max(0, width - x) : Math.max(0, mark.from.x - radius - size * 2 - x);
  return { font, x, y: mark.from.y - radius, w: Math.min(w, available), h: radius * 2, padding: size * 3 };
}

function visualBounds(width: number, mark: Mark) {
  if (mark.tool === 'text') {
    textMeasure ??= document.createElement('canvas').getContext('2d');
    if (textMeasure) textMeasure.font = annotationFont(width);
    const w = Math.min(width, textMeasure?.measureText(mark.text).width ?? 0);
    return { x: Math.min(mark.from.x, width - w), y: mark.from.y, w, h: annotationSize(width) * 8 };
  }
  if (mark.tool === 'step') {
    const radius = annotationSize(width) * 5;
    const caption = mark.caption ? stepCaption(width, mark) : undefined;
    const x = Math.min(mark.from.x - radius, caption?.x ?? Infinity);
    return {
      x,
      y: mark.from.y - radius,
      w: Math.max(mark.from.x + radius, caption ? caption.x + caption.w : 0) - x,
      h: radius * 2,
    };
  }
  if (isFreehand(mark.tool)) {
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
    ? Math.min(1, Math.max(0, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared))
    : 0;
  return Math.hypot(point.x - start.x - offset * dx, point.y - start.y - offset * dy) <= distance;
}

function arrowHead(mark: Mark) {
  const dx = mark.to.x - mark.from.x;
  const dy = mark.to.y - mark.from.y;
  const angle = Math.atan2(dy, dx);
  const length = Math.min(mark.strokeWidth * 5, Math.hypot(dx, dy) * 0.5);
  return [-1, 1].map((side) => ({
    x: mark.to.x - length * Math.cos(angle + (side * Math.PI) / 6),
    y: mark.to.y - length * Math.sin(angle + (side * Math.PI) / 6),
  }));
}

function hits(canvas: HTMLCanvasElement, mark: Mark, point: Point, margin: number) {
  const tolerance = margin + mark.strokeWidth / 2;
  if (mark.tool === 'line' || mark.tool === 'arrow') {
    return (
      nearSegment(point, mark.from, mark.to, tolerance) ||
      (mark.tool === 'arrow' && arrowHead(mark).some((end) => nearSegment(point, mark.to, end, tolerance)))
    );
  }
  if (isFreehand(mark.tool)) {
    const last = mark.points.at(-1) ?? mark.from;
    return (
      nearSegment(point, last, mark.to, tolerance) ||
      mark.points.some((end, index) => nearSegment(point, mark.points[index - 1] ?? mark.from, end, tolerance))
    );
  }
  const { x, y, w, h } = visualBounds(canvas.width, mark);
  return point.x >= x - margin && point.x <= x + w + margin && point.y >= y - margin && point.y <= y + h + margin;
}

function lastMatching(marks: Mark[], matches: (mark: Mark) => boolean) {
  for (let index = marks.length - 1; index >= 0; index--) {
    if (matches(marks[index])) return index;
  }
  return -1;
}

function moveMark(canvas: HTMLCanvasElement, mark: Mark, from: Point, to: Point) {
  const { x, y, w, h } = visualBounds(canvas.width, mark.tool === 'step' ? { ...mark, caption: undefined } : mark);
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
    case 'mask':
      context.fillStyle = '#121722';
      context.fillRect(Math.floor(x), Math.floor(y), Math.ceil(w) + 1, Math.ceil(h) + 1);
      break;
    case 'rectangle':
      context.strokeRect(x, y, w, h);
      break;
    case 'ellipse':
      context.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      context.stroke();
      break;
    case 'draw':
    case 'marker':
      if (mark.tool === 'marker') context.globalAlpha = 0.38;
      context.moveTo(mark.from.x, mark.from.y);
      mark.points.forEach((point) => context.lineTo(point.x, point.y));
      context.lineTo(mark.to.x, mark.to.y);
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
    case 'text': {
      const text = visualBounds(context.canvas.width, mark);
      context.font = annotationFont(context.canvas.width);
      context.textBaseline = 'top';
      context.fillText(mark.text, text.x, text.y, context.canvas.width);
      break;
    }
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
        context.font = `700 ${(radius * maxWidth) / width}px sans-serif`;
        glyph = context.measureText(mark.text);
      }
      context.fillText(
        mark.text,
        x + (glyph.actualBoundingBoxLeft - glyph.actualBoundingBoxRight) / 2,
        y + (glyph.actualBoundingBoxAscent - glyph.actualBoundingBoxDescent) / 2,
      );
      if (mark.caption) {
        const caption = stepCaption(context.canvas.width, mark);
        if (caption.w > caption.padding * 2) {
          context.beginPath();
          context.roundRect(caption.x, caption.y, caption.w, caption.h, size * 2);
          context.fillStyle = mark.color;
          context.fill();
          context.fillStyle = '#fff';
          context.font = caption.font;
          context.textBaseline = 'middle';
          context.fillText(mark.caption, caption.x + caption.padding, y, caption.w - caption.padding * 2);
        }
      }
      break;
    }
    case 'magnify': {
      if (w <= 2 || h <= 2) break;
      context.roundRect(x,y,w,h,Math.min(w,h,24)/4);
      context.save();
      context.clip();
      context.drawImage(context.canvas,x+w/4,y+h/4,w/2,h/2,x,y,w,h);
      context.restore();
      context.stroke();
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
export function ScreenshotEditor({
  style,
  revision,
  close,
  action,
  scroll,
  blocked,
}: {
  style: Area;
  revision: number;
  close: () => void;
  action: (operation: ScreenshotAction, editedPng?: ArrayBuffer) => Promise<void>;
  scroll: boolean;
  blocked: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const [dock, place] = useState<Point>();
  const grip = useRef<Point>(undefined);
  const [toolbarSize, setToolbarSize] = useState({ width: 0, height: 0 });
  const [loaded, setLoaded] = useState<{ image: HTMLImageElement; revision: number }>();
  const original = loaded?.revision === revision ? loaded.image : undefined;
  const [tool, setTool] = useState<Tool | 'select'>('rectangle');
  const [color, setColor] = useState('#fa4e53');
  const [strokeWidth, setStrokeWidth] = useState(2);
  const [markerColor, setMarkerColor] = useState('#ffdb38');
  const [markerWidth, setMarkerWidth] = useState(20);
  const [textEdit, setTextEdit] = useState<TextEdit>();
  const textInput = useRef<HTMLInputElement>(null);
  const [{ marks, history, future }, setDrawing] = useState<{ marks: Mark[]; history: Mark[][]; future: Mark[][] }>({
    marks: [],
    history: [],
    future: [],
  });
  const [selectedIndex, setSelectedIndex] = useState<number>();
  const selected = selectedIndex === undefined ? undefined : marks[selectedIndex];
  const [moving, setMoving] = useState<Mark>();
  const moveGesture = useRef<{ index: number; from: Point; mark: Mark }>(undefined);
  const [active, setActive] = useState<Mark>();
  const gesture = useRef<Mark>(undefined);
  const committed = useRef(false);
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const displayed = moving ? marks.map((mark, index) => (index === selectedIndex ? moving : mark)) : marks;
  const crop = displayed[lastMatching(displayed, (mark) => mark.tool === 'crop')] as Mark | undefined;
  const pixelRatio = original ? original.naturalWidth / style.width : 1;
  const verticalRatio = original ? original.naturalHeight / style.height : 1;

  function changeMarks(change: (current: Mark[]) => Mark[]) {
    setDrawing((current) => ({
      marks: change(current.marks),
      future: [],
      history: [...current.history.slice(-39), current.marks],
    }));
  }

  function editSelected(changes: Partial<Mark>) {
    changeMarks((current) => current.map((mark, index) => (index === selectedIndex ? { ...mark, ...changes } : mark)));
  }

  function removeSelected() {
    if (selectedIndex === undefined) return;
    changeMarks((current) => {
      let step = 0;
      return current
        .filter((_, index) => index !== selectedIndex)
        .map((mark) => (mark.tool === 'step' ? { ...mark, text: String(++step) } : mark));
    });
    setSelectedIndex(undefined);
  }

  function undo() {
    setDrawing((current) => {
      const previous = current.history.at(-1);
      return previous
        ? { marks: previous, future: [current.marks, ...current.future], history: current.history.slice(0, -1) }
        : current;
    });
    setSelectedIndex(undefined);
  }

  function redo() {
    setDrawing((c) =>
      c.future.length ? { marks: c.future[0], history: [...c.history, c.marks], future: c.future.slice(1) } : c,
    );
    setSelectedIndex(undefined);
  }
  function beginTextEdit(mark: Mark, index?: number) {
    setTextEdit({ mark, index, value: mark.tool === 'step' ? (mark.caption ?? '') : mark.text });
  }

  function finishTextEdit(edit: TextEdit) {
    setTextEdit(undefined);
    const value = edit.value.trim();
    if (edit.index === undefined) {
      if (!value) return;
      setSelectedIndex(marks.length);
      const mark = { ...edit.mark, text: value };
      const element = canvas.current;
      if (element) {
        const { x, h } = visualBounds(element.width, mark);
        mark.from = { x, y: Math.min(mark.from.y, Math.max(0, element.height - h)) };
        mark.to = mark.from;
      }
      changeMarks((items) => [...items, mark]);
      return;
    }
    const mark = marks[edit.index];
    if (!mark || value === (mark.tool === 'step' ? (mark.caption ?? '') : mark.text)) return;
    if (mark.tool === 'text' && !value) {
      const index = edit.index;
      changeMarks((items) => items.filter((_, i) => i !== index));
      setSelectedIndex(undefined);
      return;
    }
    const changes = mark.tool === 'step' ? { caption: value } : { text: value };
    changeMarks((items) => items.map((item, i) => (i === edit.index ? { ...item, ...changes } : item)));
  }

  useLayoutEffect(() => {
    if (textEdit && textInput.current && document.activeElement !== textInput.current) {
      textInput.current.focus({ preventScroll: true });
      textInput.current.select();
    }
  }, [textEdit]);

  useEffect(() => {
    let alive = true;
    committed.current = false;
    void invoke<string>('original_screenshot')
      .then((url) => {
        const image = new Image();
        image.src = url;
        return image.decode().then(() => image);
      })
      .then((image) => {
        if (alive) setLoaded({ image, revision });
      })
      .catch(() => {
        if (alive) setNotice('无法加载原图。');
      });
    return () => {
      alive = false;
    };
  }, [revision]);

  useLayoutEffect(() => {
    const element = toolbar.current;
    if (!element) return;
    function measure() {
      const { width, height } = element!.getBoundingClientRect();
      if (width && height)
        setToolbarSize((current) =>
          current.width === width && current.height === height ? current : { width, height },
        );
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
    displayed.filter((mark) => mark.tool !== 'crop').forEach((mark) => draw(context, mark));
    if (active || crop) draw(context, (active || crop)!);
  }, [active, crop, original, displayed]);

  function point(event: Pick<PointerEvent<HTMLCanvasElement>, 'currentTarget' | 'clientX' | 'clientY'>) {
    const element = event.currentTarget;
    const box = element.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(element.width, Math.round(((event.clientX - box.left) * element.width) / box.width))),
      y: Math.max(0, Math.min(element.height, Math.round(((event.clientY - box.top) * element.height) / box.height))),
    };
  }

  function start(event: PointerEvent<HTMLCanvasElement>) {
    if (!original || event.button !== 0 || gesture.current || saving || blocked) return;
    if (textEdit) {
      textInput.current?.blur();
      return;
    }
    const from = point(event);
    const index = lastMatching(
      marks,
      (mark) =>
        (tool === 'select'
          ? mark.tool !== 'crop' || mark === crop
          : (tool === 'step' || tool === 'text') && mark.tool === tool) &&
        hits(event.currentTarget, mark, from, pixelRatio * 5),
    );
    if (tool === 'select' || index >= 0) {
      event.currentTarget.focus({ preventScroll: true });
      setSelectedIndex(index < 0 ? undefined : index);
      if (index >= 0) {
        event.currentTarget.setPointerCapture(event.pointerId);
        moveGesture.current = { index, from, mark: marks[index] };
      }
      return;
    }
    setNotice('');
    if (tool === 'step') {
      const radius = annotationSize(event.currentTarget.width) * 5;
      const inset = (value: number, limit: number) =>
        Math.min(Math.max(radius, value), Math.max(limit - radius, limit / 2));
      from.x = inset(from.x, event.currentTarget.width);
      from.y = inset(from.y, event.currentTarget.height);
    }
    const label = tool === 'step' ? String(marks.filter((mark) => mark.tool === 'step').length + 1) : '';
    const mark = {
      tool,
      from,
      to: from,
      color: tool === 'marker' ? markerColor : color,
      text: label,
      points: [],
      strokeWidth: (tool === 'marker' ? markerWidth : strokeWidth) * pixelRatio,
    };
    if (tool === 'text' || tool === 'step') {
      event.preventDefault();
      setSelectedIndex(tool === 'step' ? marks.length : undefined);
      if (tool === 'step') changeMarks((items) => [...items, mark]);
      beginTextEdit(mark, tool === 'step' ? marks.length : undefined);
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = mark;
    setActive(mark);
  }

  function endpoint(event: PointerEvent<HTMLCanvasElement>, mark: Mark) {
    const to = point(event);
    if (event.shiftKey && ['line', 'arrow'].includes(mark.tool)) {
      const dx = to.x - mark.from.x,
        dy = to.y - mark.from.y;
      if (Math.abs(dx) > Math.abs(dy)) to.y = mark.from.y;
      else to.x = mark.from.x;
    }
    return to;
  }
  function move(event: PointerEvent<HTMLCanvasElement>) {
    if (moveGesture.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
      const { from, mark } = moveGesture.current;
      setMoving(moveMark(event.currentTarget, mark, from, point(event)));
      return;
    }
    if (!gesture.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const mark = gesture.current;
    const to = endpoint(event, mark);
    gesture.current = { ...mark, to, points: isFreehand(mark.tool) ? [...mark.points, to] : [] };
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
        changeMarks((items) => items.map((item, idx) => (idx === index ? moved : item)));
      }
      return;
    }
    const mark = gesture.current;
    if (!mark || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    gesture.current = undefined;
    setActive(undefined);
    const complete = { ...mark, to: endpoint(event, mark) };
    const { w, h } = bounds(complete);
    if (
      isFreehand(mark.tool)
        ? mark.points.length > 0 || w + h > 0
        : mark.tool === 'arrow' || mark.tool === 'line'
          ? w + h > 2
          : w > 2 && h > 2
    ) {
      changeMarks((items) => [...items, complete]);
    }
  }

  async function save(operation: ScreenshotAction) {
    if (!original || saving || blocked || moveGesture.current || gesture.current) return;
    if (operation === 'scroll' && marks.length) {
      setNotice('滚动截图会重新采集，请先撤销标注再开始。');
      return;
    }
    setNotice('');
    if ((!marks.length && !committed.current) || operation === 'scroll') {
      await action(operation);
      return;
    }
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
        marks.filter((mark) => mark.tool !== 'crop').forEach((mark) => draw(context, mark));
      }
      if (crop) {
        const { x, y, w, h } = bounds(crop);
        const clipped = document.createElement('canvas');
        clipped.width = w;
        clipped.height = h;
        clipped.getContext('2d')?.drawImage(output, x, y, w, h, 0, 0, w, h);
        output = clipped;
      }
      const data = await new Promise<Blob | null>((resolve) => output.toBlob(resolve, 'image/png'));
      if (!data) throw new Error('无法编码截图。');
      const png = await data.arrayBuffer();
      if (operation === 'copy') {
        await action('copy', png);
        return;
      }
      await invoke<ScreenshotPreview>('apply_screenshot', png);
      committed.current = true;
      await action(operation);
    } catch (reason) {
      setNotice(typeof reason === 'string' ? reason : '应用标注失败，请重试。');
    } finally {
      setSaving(false);
    }
  }

  const copyRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (saving && event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        document.querySelector('dialog[open]') ||
        (event.target instanceof Element && event.target.closest('input, textarea, select'))
      )
        return;
      if (blocked || saving || gesture.current || moveGesture.current) return;
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && key === 's') {
        event.preventDefault();
        toolbar.current?.querySelector<HTMLButtonElement>('[aria-label="保存截图"]')?.click();
        return;
      }
      if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        const shortcut = hotkeys[key];
        if (shortcut) {
          event.preventDefault();
          setTool(shortcut);
          setSelectedIndex(undefined);
          canvas.current?.focus();
          return;
        }
      }
      if (
        (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) ||
        ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c')
      ) {
        event.preventDefault();
        copyRef.current?.click();
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && selected && !saving && !blocked) {
        event.preventDefault();
        removeSelected();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [saving, blocked, selectedIndex, selected]);

  const mark = moving ?? selected;
  const outline = mark && original ? visualBounds(original.naturalWidth, mark) : undefined;
  const currentTool = selected?.tool ?? tool;
  const usingMarker = currentTool === 'marker';

  const below = style.top + style.height + 12;
  const above = style.top - toolbarSize.height - 12;
  const tight = above < 10 && below + toolbarSize.height > innerHeight - 10;
  const side = tight
    ? style.left + style.width + toolbarSize.width + 24 <= innerWidth
      ? style.left + style.width + 12
      : style.left >= toolbarSize.width + 24
        ? style.left - toolbarSize.width - 12
        : null
    : null;
  const toolbarLeft = side ?? Math.max(10, Math.min(style.left, innerWidth - toolbarSize.width - 10));
  const toolbarTop =
    side !== null
      ? Math.max(10, Math.min(style.top, innerHeight - toolbarSize.height - 10))
      : below + toolbarSize.height <= innerHeight - 10 || above < 10
        ? Math.max(10, Math.min(below, innerHeight - toolbarSize.height - 10))
        : above;
  const canEditText = selected?.tool === 'text' || selected?.tool === 'step';
  const editorWidth = Math.min(250, innerWidth - 20);
  const editorAnchor = textEdit?.mark.from;
  const badgeGap =
    textEdit?.mark.tool === 'step' && original ? (annotationSize(original.naturalWidth) * 5) / pixelRatio + 10 : 0;
  const editorX = editorAnchor ? style.left + editorAnchor.x / pixelRatio : 0;
  const editorY = editorAnchor ? style.top + editorAnchor.y / verticalRatio : 0;
  const editorFitsRight = editorX + badgeGap + editorWidth <= innerWidth - 10;
  const editorFitsLeft = editorX - badgeGap - editorWidth >= 10;
  const editorLeft =
    badgeGap && !editorFitsRight && editorFitsLeft ? editorX - badgeGap - editorWidth : editorX + badgeGap;
  const editorTop = !badgeGap ? editorY : editorFitsRight || editorFitsLeft ? editorY - 16 : editorY + badgeGap;

  return (
    <>
      {original && (
        <canvas
          aria-label="截图标注画布"
          className="capture-canvas"
          tabIndex={-1}
          data-selecting={tool === 'select' ? '' : undefined}
          data-text-tool={tool === 'text' ? '' : undefined}
          style={style}
          ref={canvas}
          width={original.naturalWidth}
          height={original.naturalHeight}
          onPointerDown={start}
          onPointerMove={move}
          onDoubleClick={(event) => {
            if (saving || blocked || textEdit) return;
            const at = point(event);
            const index = lastMatching(
              marks,
              (mark) =>
                (mark.tool === 'text' || mark.tool === 'step') && hits(event.currentTarget, mark, at, pixelRatio * 5),
            );
            if (index >= 0) {
              setSelectedIndex(index);
              beginTextEdit(marks[index], index);
            }
          }}
          onPointerUp={finish}
          onLostPointerCapture={() => {
            gesture.current = undefined;
            moveGesture.current = undefined;
            setActive(undefined);
            setMoving(undefined);
          }}
        />
      )}
      {outline && (
        <div
          className="capture-mark-outline"
          aria-hidden="true"
          style={{
            left: style.left + outline.x / pixelRatio - 4,
            top: style.top + outline.y / verticalRatio - 4,
            width: outline.w / pixelRatio + 8,
            height: outline.h / verticalRatio + 8,
          }}
        />
      )}
      {textEdit && (
        <input
          className="capture-inline-text"
          ref={textInput}
          aria-label={textEdit.mark.tool === 'step' ? '编号说明' : '标注文字'}
          placeholder={textEdit.mark.tool === 'step' ? '输入编号说明（可选）' : '输入标注文字'}
          style={{
            width: editorWidth,
            left: Math.max(10, Math.min(editorLeft, innerWidth - editorWidth - 10)),
            top: Math.max(10, Math.min(editorTop, innerHeight - 42)),
            borderColor: textEdit.mark.color,
          }}
          value={textEdit.value}
          maxLength={120}
          onChange={(event) => setTextEdit({ ...textEdit, value: event.target.value })}
          onBlur={() => finishTextEdit(textEdit)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Escape' || event.key === 'Enter') {
              event.preventDefault();
              event.stopPropagation();
              if (event.key === 'Enter') {
                event.currentTarget.blur();
                canvas.current?.focus({ preventScroll: true });
              } else setTextEdit(undefined);
            }
          }}
        />
      )}
      <div
        className="capture-toolbar"
        ref={toolbar}
        style={{
          left: dock ? Math.max(8, Math.min(innerWidth - toolbarSize.width - 8, dock.x)) : toolbarLeft,
          top: dock ? Math.max(8, Math.min(innerHeight - toolbarSize.height - 8, dock.y)) : toolbarTop,
        }}
      >
        <div className="capture-tool-group" role="group" aria-label="标注工具">
          <button
            title="拖动工具栏 · 双击复位"
            className="six-grip"
            onDoubleClick={() => place(undefined)}
            onPointerDown={(e) => {
              const rect = toolbar.current!.getBoundingClientRect();
              grip.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (grip.current) place({ x: e.clientX - grip.current.x, y: e.clientY - grip.current.y });
            }}
            onLostPointerCapture={() => (grip.current = undefined)}
          >
            <GripVertical size={16} />
          </button>
          <strong className="six-toolname">{tools.find((t) => t.id === currentTool)?.label || '选择'}</strong>
          <button
            type="button"
            disabled={saving || blocked}
            aria-label="选择标注"
            title="选择或移动标注"
            aria-pressed={tool === 'select'}
            onClick={() => setTool('select')}
          >
            <MousePointer2 size={17} />
          </button>
          {tools.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={saving || blocked}
              aria-label={item.label}
              title={
                item.label +
                '  ' +
                Object.keys(hotkeys)
                  .find((k) => hotkeys[k] === item.id)
                  ?.toUpperCase()
              }
              aria-pressed={item.id === tool}
              onClick={() => {
                setTool(item.id);
                setSelectedIndex(undefined);
              }}
            >
              <item.icon size={17} />
            </button>
          ))}
          {currentTool !== 'select' && strokeTools.has(currentTool) && (
            <select
              className="capture-stroke-width"
              aria-label="线条粗细"
              title="线条粗细"
              value={selected ? Math.round(selected.strokeWidth / pixelRatio) : usingMarker ? markerWidth : strokeWidth}
              disabled={saving || blocked}
              onChange={(event) => {
                const width = Number(event.target.value);
                if (selected) editSelected({ strokeWidth: width * pixelRatio });
                else if (usingMarker) setMarkerWidth(width);
                else setStrokeWidth(width);
              }}
            >
              {(usingMarker ? markerWidths : strokeWidths).map((width) => (
                <option key={width} value={width}>
                  {width} px
                </option>
              ))}
            </select>
          )}
          <input
            aria-label="标注颜色"
            type="color"
            value={selected?.color ?? (usingMarker ? markerColor : color)}
            disabled={saving || blocked}
            onChange={(event) => {
              if (selected) editSelected({ color: event.target.value });
              else if (usingMarker) setMarkerColor(event.target.value);
              else setColor(event.target.value);
            }}
          />
          {selected && (
            <button
              disabled={saving || blocked}
              aria-label="删除所选标注"
              title="删除所选标注"
              onClick={removeSelected}
            >
              <Trash2 size={17} />
            </button>
          )}
          {selected && canEditText && (
            <button
              disabled={saving || blocked}
              aria-label="编辑说明或文字"
              title="编辑说明或文字"
              onClick={() => beginTextEdit(selected, selectedIndex)}
            >
              <Pencil size={17} />
            </button>
          )}
          <button disabled={!history.length || saving || blocked} aria-label="撤销" title="撤销" onClick={undo}>
            <Undo2 size={17} />
          </button>
          <button disabled={!future.length || saving || blocked} aria-label="重做" title="重做 ⇧ ⌘ Z" onClick={redo}>
            <Redo2 size={17} />
          </button>
        </div>
        <div className="capture-tool-group" role="group" aria-label="截图操作">
          {scroll && (
            <button
              disabled={saving || blocked}
              aria-label="滚动截图"
              title="滚动截图"
              onClick={() => void save('scroll')}
            >
              <ScrollText size={17} />
            </button>
          )}
          <button disabled={saving || blocked} aria-label="识别文字" title="识别文字" onClick={() => void save('ocr')}>
            <ScanText size={17} />
          </button>
          <button disabled={saving || blocked} aria-label="置顶贴图" title="置顶贴图" onClick={() => void save('pin')}>
            <Pin size={17} />
          </button>
          <button disabled={saving || blocked} aria-label="保存截图" title="保存截图" onClick={() => void save('save')}>
            <Download size={17} />
          </button>
          <button aria-label="退出截图" title="退出截图 (Esc)" disabled={saving || blocked} onClick={close}>
            <X size={17} />
          </button>
          <button
            ref={copyRef}
            disabled={!original || saving || blocked}
            aria-label="复制截图"
            title="复制截图 (Enter)"
            onClick={() => void save('copy')}
          >
            <Copy size={16} aria-hidden="true" />
            复制
          </button>
        </div>
        {(notice || saving || blocked || !original) && (
          <span className="capture-toolbar-error" role="status">
            {notice || (saving || blocked ? '正在处理…' : '正在载入原图…')}
          </span>
        )}
      </div>
    </>
  );
}
