import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Eye, EyeOff, LayoutGrid, X } from 'lucide-react';
import { Modal } from './Workspace';

type Item = { label: string; width: number; height: number; url: string; visible: boolean; locked: boolean };
export function FloatManager({ close }: { close: () => void }) {
  const [items, set] = useState<Item[]>([]);
  const [error, fail] = useState('');
  const [busy, lock] = useState(false);
  async function run(action: string, label?: string) {
    if (busy) return;
    lock(true);
    fail('');
    try {
      set(await invoke<Item[]>('manage_floats', { action, label }));
    } catch (e) {
      fail(String(e));
    } finally {
      lock(false);
    }
  }
  useEffect(() => {
    void run('list');
  }, []);
  const eligible = items.filter((item) => item.visible && !item.locked).length;
  return (
    <Modal title="管理贴图" close={close} extra="float-manager">
      <div className="v-row">
        <small>
          {items.length} / 8 张 · 仅平铺可见且未锁定的贴图（{eligible} 张）
        </small>
        <button className="secondary v-end" disabled={busy} onClick={() => run('list')}>
          刷新
        </button>
        <button className="primary" disabled={!eligible || busy} onClick={() => run('tile')}>
          <LayoutGrid size={15} />
          平铺
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!items.length && (
        <p className="v-empty">{busy ? '正在读取…' : '还没有贴图。截图后点「钉图」即可置顶到桌面。'}</p>
      )}
      {items.map((item, i) => (
        <div key={item.label} className="v-row float-item">
          <img alt="" src={item.url} />
          <span>
            贴图 {i + 1}
            <small>
              {item.width} × {item.height} · {item.visible ? '已显示' : '已隐藏'}
              {item.locked ? ' · 已锁定' : ''}
            </small>
          </span>
          <button className="icon v-end" disabled={busy} onClick={() => run('show', item.label)}>
            <Eye size={15} />
            {item.visible ? '定位' : '显示'}
          </button>
          {item.visible && (
            <button className="icon" disabled={busy} title="隐藏" onClick={() => run('hide', item.label)}>
              <EyeOff size={15} />
            </button>
          )}
          <button className="icon" title="关闭贴图" disabled={busy} onClick={() => run('close', item.label)}>
            <X size={15} />
          </button>
        </div>
      ))}
    </Modal>
  );
}
