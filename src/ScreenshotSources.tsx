import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { ScreenshotPreview } from './ScreenshotWorkspace';

export type ScreenPreview = { monitor: number; preview: ScreenshotPreview };
export type ScreenshotWindow = { id: number; app: string; title: string };

export function WindowPicker({
  windows,
  onCapture,
  onClose,
}: {
  windows: ScreenshotWindow[];
  onCapture: (preview: ScreenshotPreview) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, search] = useState('');
  const [ids, setIds] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  async function capture() {
    setBusy(true);
    try {
      onCapture(await invoke<ScreenshotPreview>('capture_screenshot_windows', { ids }));
    } catch (error) {
      setNotice(typeof error === 'string' ? error : '无法截取所选窗口。');
      setBusy(false);
    }
  }

  return (
    <dialog
      className="screenshot-ocr"
      ref={dialog}
      aria-labelledby="window-picker-heading"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <h2 id="window-picker-heading">选择窗口</h2>
      <input
        type="search"
        placeholder="搜索应用或窗口标题 · 最多选择 8 个"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      {windows.length ? (
        <div className="screenshot-window-list">
          {windows
            .filter((v) => (v.title + ' ' + v.app).toLowerCase().includes(query.toLowerCase()))
            .map((source) => (
              <label key={source.id}>
                <input
                  type="checkbox"
                  checked={ids.includes(source.id)}
                  disabled={busy || (ids.length >= 8 && !ids.includes(source.id))}
                  onChange={(event) =>
                    setIds((items) =>
                      event.target.checked ? [...items, source.id] : items.filter((id) => id !== source.id),
                    )
                  }
                />
                <span>
                  <strong>{source.title}</strong>
                  {source.app && <small>{source.app}</small>}
                </span>
              </label>
            ))}
        </div>
      ) : (
        <p className="muted">没有可用窗口。</p>
      )}
      {notice && <p role="alert">{notice}</p>}
      <div className="actions">
        <button className="secondary" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button className="primary" disabled={busy || !ids.length} onClick={() => void capture()}>
          截取 {ids.length} 个窗口
        </button>
      </div>
    </dialog>
  );
}
