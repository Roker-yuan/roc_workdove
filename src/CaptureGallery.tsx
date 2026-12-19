import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Scan, ScanText, GalleryVerticalEnd, Settings2, Copy, Trash2, ArrowUpRight, Image } from 'lucide-react';
import { Modal, Tile } from './Workspace';
type Shot = { id: string; thumbnail: string; width: number; height: number; created: number };
export function CaptureGallery({
  preferences,
  notify,
}: {
  preferences: () => void;
  notify: (message: string) => void;
}) {
  const [list, setList] = useState<Shot[]>([]),
    [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(''),
    [text, setText] = useState(''),
    [clear, setClear] = useState(false);
  function refresh() {
    void invoke<Shot[]>('shot_history')
      .then(setList)
      .catch(() => {});
  }
  useEffect(() => {
    refresh();
    if (!('__TAURI_INTERNALS__' in window)) return;
    const sub = listen('shot-history-changed', refresh);
    return () => {
      void sub.then((stop) => stop());
    };
  }, []);
  async function run(action: string, id?: string) {
    if (busy) return;
    setBusy(true);
    try {
      if (['region', 'scroll', 'ocr'].includes(action) && !id) {
        await invoke('capture_from_workspace', { mode: action });
        return;
      }
      const value = await invoke<string | null>('shot_history_action', { action, id });
      if (action === 'preview' && value) setPreview(value);
      else if (action === 'ocr') setText(value?.trim() || '没有识别到文字。');
      else if (action === 'copy') notify('已复制截图');
      else refresh();
    } catch (e) {
      notify(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <header className="v-row v-title">
        <h1>截图</h1>
        <button className="secondary v-end" onClick={preferences}>
          <Settings2 size={16} />
          截图偏好
        </button>
        <button className="primary" disabled={busy} onClick={() => run('region')}>
          <Scan size={16} />
          开始截图
        </button>
      </header>
      <div className="v-gallery">
        {(
          [
            ['区域截图', 'region', Scan, 'blue'],
            ['滚动长截图', 'scroll', GalleryVerticalEnd, 'purple'],
            ['文字识别', 'ocr', ScanText, 'green'],
          ] as const
        ).map(([label, mode, Icon, color]) => (
          <button key={mode} className="card v-row" disabled={busy} onClick={() => run(mode)}>
            <Tile icon={Icon} color={color} />
            {label}
            <ArrowUpRight size={16} className="v-end" />
          </button>
        ))}
      </div>
      <div className="v-row v-shots-title">
        <h2>最近截图</h2>
        <small>本次运行内保留，最多 12 张 · 64 MB</small>
        <button className="icon v-end" disabled={!list.length} onClick={() => setClear(true)}>
          清空记录
        </button>
      </div>
      {list.length ? (
        <div className="v-gallery">
          {list.map((s) => (
            <article className="card" key={s.id}>
              <button className="v-thumb" onClick={() => run('preview', s.id)}>
                <img src={s.thumbnail} alt="查看原图" />
              </button>
              <footer className="v-row">
                <div>
                  {s.width} × {s.height}
                  <small>{new Date(s.created * 1000).toLocaleTimeString('zh-CN')}</small>
                </div>
                {(
                  [
                    ['copy', Copy, '复制截图'],
                    ['ocr', ScanText, '提取文字'],
                    ['delete', Trash2, '移除记录'],
                  ] as const
                ).map(([k, Icon, t]) => (
                  <button disabled={busy} key={k} className="icon" title={t} onClick={() => run(k, s.id)}>
                    <Icon size={15} />
                  </button>
                ))}
              </footer>
            </article>
          ))}
        </div>
      ) : (
        <div className="v-empty card">
          <Image size={28} />
          <b>还没有截图</b>
          <small>截图后复制、保存或贴图，缩略图会出现在这里。</small>
        </div>
      )}
      {clear && (
        <Modal title="清空截图记录？" close={() => setClear(false)}>
          <p className="muted">已保存到磁盘的图片不会被删除。</p>
          <button
            className="danger v-end"
            onClick={() => {
              setClear(false);
              void run('clear');
            }}
          >
            清空记录
          </button>
        </Modal>
      )}
      {preview && (
        <Modal title="截图预览" close={() => setPreview('')} extra="v-image">
          <img src={preview} alt="截图原图" />
        </Modal>
      )}
      {text && (
        <Modal title="识别结果" close={() => setText('')}>
          <div className="v-compose">
            <textarea readOnly value={text} />
            <button
              className="primary v-end"
              onClick={() =>
                navigator.clipboard
                  .writeText(text)
                  .then(() => {
                    setText('');
                    notify('已复制文字');
                  })
                  .catch(() => notify('请选中后复制'))
              }
            >
              复制文字
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
