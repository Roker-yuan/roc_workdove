import { useState } from 'react';
import {
  ChevronUp,
  ChevronDown,
  ArrowUpRight,
  Square,
  Circle,
  Slash,
  Pencil,
  Highlighter,
  Type,
  SquareDashed,
  Grid2X2,
  ListOrdered,
  Focus,
  ZoomIn,
  Crop,
} from 'lucide-react';
export const tools = [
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

const key = 'roc:tool-order';
export function readOrder() {
  try {
    const ids = JSON.parse(localStorage.getItem(key) || '[]');
    if (Array.isArray(ids)) {
      const rank = (id: string) => (ids.includes(id) ? ids.indexOf(id) : ids.length);
      return [...tools].sort((a, b) => rank(a.id) - rank(b.id));
    }
  } catch {}
  return [...tools];
}

export function ToolOrder() {
  const [rows, set] = useState(readOrder);
  const [error, fail] = useState('');
  function save(next: typeof rows) {
    try {
      localStorage.setItem(key, JSON.stringify(next.map((t) => t.id)));
      set(next);
      fail('');
    } catch {
      fail('无法保存工具排序。');
    }
  }
  function move(i: number, j: number) {
    const next = [...rows];
    [next[i], next[j]] = [next[j], next[i]];
    save(next);
  }
  return (
    <details className="float-menu-prefs">
      <summary>调整标注工具顺序</summary>
      <div className="v-row">
        <small>下次打开标注器生效，快捷键保持不变。</small>
        <button className="icon v-end" onClick={() => save([...tools])}>
          恢复默认顺序
        </button>
      </div>
      {rows.map(({ id, label, icon: Icon }, i) => (
        <div key={id} className="v-row tool-order">
          <small>{i + 1}</small>
          <Icon size={15} />
          {label}
          <button className="icon v-end" aria-label={'上移' + label} disabled={!i} onClick={() => move(i, i - 1)}>
            <ChevronUp size={16} />
          </button>
          <button
            className="icon"
            aria-label={'下移' + label}
            disabled={i === rows.length - 1}
            onClick={() => move(i, i + 1)}
          >
            <ChevronDown size={16} />
          </button>
        </div>
      ))}
      {error && <small role="alert">{error}</small>}
    </details>
  );
}
