import { useEffect, useState, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ArrowDown, ArrowUp, Copy, Download, Pin } from 'lucide-react';
import { Modal } from './Workspace';
import type { Shot } from './CaptureGallery';
import './shot-studio.css';

const themes = [
  ['海雾', '#cbe6ff', '#a19eee'],
  ['薄荷', '#d8f9f0', '#7ac8cc'],
  ['落日', '#ffe2b9', '#ee9da2'],
  ['夜幕', '#344364', '#131b2b'],
  ['白色', '#ffffff', '#ffffff'],
  ['透明', '', ''],
];
type Loaded = { shot: Shot; image: HTMLImageElement };
export function ShotStudio({
  items,
  close,
  notify,
}: {
  items: Shot[];
  close: () => void;
  notify: (text: string) => void;
}) {
  const [loaded, setLoaded] = useState<Loaded[]>([]);
  const [error, fail] = useState('');
  const [busy, work] = useState(false);
  const [horizontal, across] = useState(false);
  const [pad, padding] = useState(48),
    [gap, spacing] = useState(20),
    [round, radius] = useState(18);
  const [theme, palette] = useState(0),
    [shadow, shade] = useState(true);
  const [percent, scale] = useState(100);
  const preview = useRef<HTMLCanvasElement>(null);
  const multi = items.length > 1;
  useEffect(() => {
    let live = true;
    async function read() {
      const images: Loaded[] = [];
      for (const shot of items) {
        const image = new Image();
        image.src = await invoke<string>('shot_history_action', { action: 'preview', id: shot.id });
        if (!live) return;
        await image.decode();
        if (!live) return;
        images.push({ shot, image });
      }
      setLoaded(images);
    }
    void read().catch(() => {
      if (live) fail('读取原图失败，请关闭后重新选择。');
    });
    return () => {
      live = false;
    };
  }, [items]);
  function extent(key: 'width' | 'height', sum: boolean) {
    const sizes = items.map((s) => s[key]);
    return pad * 2 + (sum ? sizes.reduce((a, b) => a + b) + gap * (items.length - 1) : Math.max(...sizes));
  }
  const width = extent('width', horizontal),
    height = extent('height', !horizontal);
  const w = Math.max(1, Math.round((width * percent) / 100)),
    h = Math.max(1, Math.round((height * percent) / 100));
  const tooBig = w * h > 16_777_216 || w > 16384 || h > 16384;
  function draw(canvas: HTMLCanvasElement, x: number, y: number) {
    canvas.width = x;
    canvas.height = y;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error('无法创建画布，请缩小输出尺寸。');
    ctx.scale(x / width, y / height);
    const [, a, b] = themes[theme];
    if (a) {
      const gradient = ctx.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, a);
      gradient.addColorStop(1, b);
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, width, height);
    }
    let pos = pad;
    for (const { shot: s, image } of loaded) {
      const left = horizontal ? pos : Math.floor((width - s.width) / 2);
      const top = horizontal ? Math.floor((height - s.height) / 2) : pos;
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(left, top, s.width, s.height, Math.min(round, s.width / 2, s.height / 2));
      if (shadow) {
        ctx.save();
        ctx.shadowBlur = (22 * x) / width;
        ctx.shadowOffsetY = (8 * y) / height;
        ctx.shadowColor = '#0e1d4052';
        ctx.fillStyle = '#15203b';
        ctx.fill();
        ctx.restore();
      }
      ctx.clip();
      ctx.drawImage(image, left, top, s.width, s.height);
      ctx.restore();
      pos += (horizontal ? s.width : s.height) + gap;
    }
  }
  useEffect(() => {
    if (!preview.current || !loaded.length) return;
    const ratio = Math.min(1, 1400 / width, 980 / height);
    draw(preview.current, Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio)));
  }, [loaded, horizontal, gap, pad, round, theme, shadow]);
  function move(i: number, j: number) {
    const next = [...loaded];
    [next[i], next[j]] = [next[j], next[i]];
    setLoaded(next);
  }
  async function output(action: 'save' | 'copy' | 'pin') {
    if (busy || tooBig || !loaded.length) return;
    work(true);
    fail('');
    const canvas = document.createElement('canvas');
    try {
      draw(canvas, w, h);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw Error('无法生成 PNG，请降低输出比例。');
      const ok = await invoke<boolean>('output_composition', new Uint8Array(await blob.arrayBuffer()), {
        headers: { 'x-output': action },
      });
      if (ok) {
        close();
        notify({ copy: '已复制图片', save: '已保存 PNG', pin: '已钉到桌面' }[action]);
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      canvas.width = canvas.height = 1;
      work(false);
    }
  }
  return (
    <Modal
      title={multi ? '拼图与美化' : '截图美化'}
      extra="shot-studio"
      close={() => {
        if (!busy) close();
      }}
    >
      <div className="layout-studio">
        <div className="layout-stage">
          <canvas ref={preview} hidden={!loaded.length} aria-label="成品预览" />
          {!loaded.length && !error && '正在读取原图…'}
        </div>
        <fieldset disabled={busy}>
          {multi && (
            <>
              <div className="capture-segmented">
                {['纵向', '横向'].map((s, i) => (
                  <button className="secondary" key={s} aria-pressed={horizontal === !!i} onClick={() => across(!!i)}>
                    {s}
                  </button>
                ))}
              </div>
              <div className="layout-order">
                {loaded.map(({ shot: s }, i) => (
                  <div className="v-row" key={s.id}>
                    <img src={s.thumbnail} alt="" />
                    <small>
                      {i + 1} · {s.width}×{s.height}
                    </small>
                    <button className="icon v-end" title="前移" disabled={!i} onClick={() => move(i, i - 1)}>
                      <ArrowUp size={14} />
                    </button>
                    <button
                      className="icon"
                      title="后移"
                      disabled={i === loaded.length - 1}
                      onClick={() => move(i, i + 1)}
                    >
                      <ArrowDown size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
          <b>背景 · {themes[theme][0]}</b>
          <div className="layout-colors">
            {themes.map(([name, a, b], i) => (
              <button
                key={name}
                title={name}
                aria-pressed={theme === i}
                onClick={() => palette(i)}
                style={a ? { background: 'linear-gradient(130deg,' + a + ',' + b + ')' } : {}}
              />
            ))}
          </div>
          {(
            [
              ['留白', pad, padding, 128],
              ['间距', gap, spacing, 100],
              ['圆角', round, radius, 64],
            ] as const
          ).map(([name, value, set, max]) =>
            name === '间距' && !multi ? null : (
              <label key={name}>
                {name}
                <input type="range" min="0" max={max} value={value} onChange={(e) => set(+e.target.value)} />
                <small>{value}px</small>
              </label>
            ),
          )}
          <label>
            <input type="checkbox" checked={shadow} onChange={() => shade(!shadow)} />
            柔和阴影
          </label>
          <label>
            输出比例
            <select value={percent} onChange={(e) => scale(+e.target.value)}>
              {[100, 75, 50, 25, 10].map((n) => (
                <option key={n} value={n}>
                  {n}%
                </option>
              ))}
            </select>
          </label>
        </fieldset>
      </div>
      {(error || tooBig) && <p role="alert">{error || '图片超出画布限制，请降低输出比例。'}</p>}
      <footer className="v-row">
        <small>
          {w} × {h} px
        </small>
        <button disabled={busy || tooBig || !loaded.length} className="icon v-end" onClick={() => output('pin')}>
          <Pin size={15} />
          钉图
        </button>
        <button disabled={busy || tooBig || !loaded.length} className="icon" onClick={() => output('save')}>
          <Download size={15} />
          保存 PNG
        </button>
        <button disabled={busy || tooBig || !loaded.length} className="primary" onClick={() => output('copy')}>
          <Copy size={15} />
          {busy ? '处理中…' : '复制成品'}
        </button>
      </footer>
    </Modal>
  );
}

export function ShotSearch({
  items,
  cache,
  close,
  select,
}: {
  items: Shot[];
  cache: Map<string, string>;
  close: () => void;
  select: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [running, scan] = useState(false);
  const [count, counted] = useState(0);
  const [errors, failed] = useState(0);
  const needle = query.trim().toLowerCase();
  const missing = items.filter((s) => !cache.has(s.id));
  useEffect(() => {
    if (!running) return;
    let live = true;
    async function read() {
      let i = 0;
      for (const item of items) {
        if (!live) return;
        if (cache.has(item.id)) continue;
        try {
          const result = await invoke<string>('shot_history_action', { action: 'ocr', id: item.id });
          if (!live) return;
          cache.set(item.id, result || '');
        } catch {
          if (live) failed((v) => v + 1);
        }
        if (live) counted(++i);
      }
      if (live) scan(false);
    }
    void read();
    return () => {
      live = false;
    };
  }, [running, items, cache]);
  const results = items.filter(
    (s) => cache.get(s.id)?.trim().toLowerCase().includes(needle) && cache.get(s.id)?.trim(),
  );
  return (
    <Modal title="搜索截图文字" close={close} extra="shot-search">
      <input
        type="search"
        aria-label="截图文字关键词"
        autoFocus
        placeholder="输入截图中的文字…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="v-row">
        <small role="status">
          {running
            ? '本次已处理 ' + count + ' 张'
            : '已识别 ' + (items.length - missing.length) + ' / ' + items.length + ' 张'}{' '}
          · 仅在当前页面保留
        </small>
        {(missing.length > 0 || running) && (
          <button
            className="secondary compact v-end"
            onClick={() => {
              failed(0);
              counted(0);
              scan(!running);
            }}
          >
            {running ? '停止识别' : errors ? '重试失败项' : '本机识别剩余截图'}
          </button>
        )}
      </div>
      {errors > 0 && <p role="alert">{errors} 张识别失败，长图可尝试先裁剪。</p>}
      <div className="search-hits">
        {results.map((s) => {
          const text = cache.get(s.id)!;
          const pos = text.toLowerCase().indexOf(needle);
          return (
            <button className="icon" key={s.id} onClick={() => select(s.id)}>
              <img src={s.thumbnail} alt="" />
              <span>
                <small>{new Date(s.created * 1000).toLocaleString('zh-CN')}</small>
                {pos > 22 ? '…' : ''}
                {text.slice(Math.max(0, pos - 22), pos)}
                <mark>{text.slice(pos, pos + needle.length)}</mark>
                {text.slice(pos + needle.length, pos + needle.length + 60)}
              </span>
            </button>
          );
        })}
        {!results.length && (
          <p className="muted">
            {running
              ? '正在本机识别…'
              : missing.length === items.length
                ? '点击「本机识别剩余截图」后可按内容搜索。'
                : '没有匹配的文字。'}
          </p>
        )}
      </div>
    </Modal>
  );
}
