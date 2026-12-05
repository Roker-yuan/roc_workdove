import { useEffect, useRef, useState } from 'react';
import { Channel, invoke } from '@tauri-apps/api/core';
import { Download, RefreshCw } from 'lucide-react';

type CheckResult =
  | { state: 'unconfigured' | 'current' }
  | { state: 'available'; version: string; notes: string | null };
type Available = Extract<CheckResult, { state: 'available' }>;
type Progress =
  | { phase: 'downloading'; received: number; total: number | null }
  | { phase: 'verifying' | 'installing' };

function errorMessage(error: unknown, fallback: string) {
  return typeof error === 'string' ? error : fallback;
}

export function AppUpdates() {
  const [result, setResult] = useState<CheckResult>();
  const [checking, setChecking] = useState(false);
  const [confirming, setConfirming] = useState<Available>();
  const [progress, setProgress] = useState<Progress>();
  const [error, setError] = useState('');
  const [installError, setInstallError] = useState('');
  const modal = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (confirming) modal.current?.showModal();
  }, [confirming]);

  async function check() {
    setChecking(true);
    setResult(undefined);
    setError('');
    try { setResult(await invoke<CheckResult>('check_app_update')); }
    catch (reason) { setError(errorMessage(reason, '无法检查更新，请重试。')); }
    finally { setChecking(false); }
  }

  async function install(version: string) {
    setInstallError('');
    setProgress({ phase: 'downloading', received: 0, total: null });
    const events = new Channel<Progress>();
    events.onmessage = setProgress;
    try { await invoke('install_app_update', { version, progress: events }); }
    catch (reason) {
      setProgress(undefined);
      setInstallError(errorMessage(reason, '更新失败，请重试。'));
    }
  }

  function close() {
    setConfirming(undefined);
    setInstallError('');
  }

  const percent = progress?.phase === 'downloading' && progress.total
    ? Math.min(100, Math.floor(progress.received * 100 / progress.total))
    : undefined;
  const progressText = progress?.phase === 'downloading'
    ? percent === undefined ? '正在下载更新…' : '正在下载更新 · ' + percent + '%'
    : progress?.phase === 'verifying' ? '正在校验更新签名…' : '正在安装并重启…';

  return <>
    <div className="settings-row">
      <span><strong>软件更新</strong><small role="status">{checking ? '正在检查…'
        : result?.state === 'current' ? '当前已是最新版本。'
        : result?.state === 'unconfigured' ? '此安装包尚未配置更新源。'
        : result?.state === 'available' ? '发现新版本 v' + result.version
        : '检查并安装 WorkDove 的新版本。'}</small></span>
      <div className="actions">
        <button className="secondary" disabled={checking || !!progress} onClick={() => void check()}><RefreshCw size={15}/>检查更新</button>
        {result?.state === 'available' && <button className="primary" onClick={() => setConfirming(result)}><Download size={15}/>下载并安装</button>}
      </div>
    </div>
    {error && <p className="error settings-update-error" role="alert">{error}</p>}
    {result?.state === 'available' && result.notes && <details className="settings-update-notes">
      <summary>版本说明</summary><p>{result.notes}</p>
    </details>}
    {confirming && <dialog ref={modal} className="settings-dialog" aria-labelledby="install-update-heading"
      onCancel={event => { event.preventDefault(); if (!progress) close(); }}>
      <h2 id="install-update-heading">安装 WorkDove v{confirming.version}</h2>
      <p className="muted">安装后 WorkDove 会重启，本次运行中的临时置顶便笺将清空。</p>
      {progress && <div className="settings-update-progress">
        <progress aria-label="更新进度" max={100} value={percent}/>
        <small role="status">{progressText}</small>
      </div>}
      {installError && <p className="error" role="alert">{installError}</p>}
      <div className="actions">
        <button type="button" className="secondary" disabled={!!progress} onClick={close}>取消</button>
        <button type="button" className="primary" disabled={!!progress} onClick={() => void install(confirming.version)}>
          {installError ? '重试更新' : '确认更新'}
        </button>
      </div>
    </dialog>}
  </>;
}
