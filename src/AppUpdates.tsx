import { useCallback, useEffect, useRef, useState } from 'react';
import { Channel, invoke } from '@tauri-apps/api/core';
import { ArrowRight, Download, RefreshCw, X } from 'lucide-react';
import logo from '../src-tauri/icons/icon.png';

type CheckResult =
  | { state: 'unconfigured' | 'current' }
  | { state: 'available'; version: string; notes: string | null };
type Available = Extract<CheckResult, { state: 'available' }>;
type Progress =
  | { phase: 'downloading'; received: number; total: number | null }
  | { phase: 'verifying' | 'installing' };

const skippedVersionKey = 'workdove:skipped-update-version';

function wasSkipped(version: string) {
  try { return localStorage.getItem(skippedVersionKey) === version; }
  catch { return false; }
}

function errorMessage(error: unknown, fallback: string) {
  return typeof error === 'string' ? error : fallback;
}

function ReleaseFeatures({ notes }: { notes: string | null }) {
  const text = notes?.trim();
  const lines = text?.split(/\r?\n/).filter(line => line.trim()) ?? [];
  const bullet = /^\s*[-*+]\s+/;
  if (lines.length && lines.every(line => bullet.test(line))) {
    return <ul>{lines.map((line, index) => <li key={index}>{line.replace(bullet, '')}</li>)}</ul>;
  }
  return <p>{text || '暂无此版本的更新说明。'}</p>;
}

export function useAppUpdates(desktop: boolean) {
  const [result, setResult] = useState<CheckResult>();
  const [checking, setChecking] = useState(false);
  const [confirming, setConfirming] = useState<Available>();
  const [error, setError] = useState('');
  const checkInFlight = useRef(false);

  const check = useCallback(async (startup = false) => {
    if (!desktop || checkInFlight.current) return;
    checkInFlight.current = true;
    setChecking(true);
    setResult(undefined);
    setError('');
    try {
      const next = await invoke<CheckResult>('check_app_update');
      setResult(next);
      if (startup && next.state === 'available' && !wasSkipped(next.version)) {
        setConfirming(next);
      }
    } catch (reason) {
      if (!startup) setError(errorMessage(reason, '无法检查更新，请重试。'));
    } finally {
      checkInFlight.current = false;
      setChecking(false);
    }
  }, [desktop]);

  useEffect(() => { void check(true); }, [check]);

  return { result, checking, error, check, confirming, setConfirming };
}

export function AppUpdates({ updates }: { updates: ReturnType<typeof useAppUpdates> }) {
  const { result, checking, error, check, setConfirming } = updates;
  return <>
    <div className="settings-row">
      <span><strong>软件更新</strong><small role="status">{checking ? '正在检查…'
        : result?.state === 'current' ? '当前已是最新版本。'
        : result?.state === 'unconfigured' ? '此安装包尚未配置更新源。'
        : result?.state === 'available' ? '发现新版本 v' + result.version
        : '检查并安装 ROC Dove 的新版本。'}</small></span>
      <div className="actions">
        <button className="secondary" disabled={checking} onClick={() => void check()}><RefreshCw size={15}/>检查更新</button>
        {result?.state === 'available' && <button className="primary" onClick={() => setConfirming(result)}><Download size={15}/>查看更新</button>}
      </div>
    </div>
    {error && <p className="error settings-update-error" role="alert">{error}</p>}
  </>;
}

export function AppUpdateDialog({ currentVersion, update, dismiss }: {
  currentVersion: string; update: Available; dismiss: () => void;
}) {
  const [progress, setProgress] = useState<Progress>();
  const [installError, setInstallError] = useState('');
  const modal = useRef<HTMLDialogElement>(null);

  useEffect(() => { modal.current?.showModal(); }, []);

  async function install() {
    setInstallError('');
    setProgress({ phase: 'downloading', received: 0, total: null });
    const events = new Channel<Progress>();
    events.onmessage = setProgress;
    try { await invoke('install_app_update', { version: update.version, progress: events }); }
    catch (reason) {
      setProgress(undefined);
      setInstallError(errorMessage(reason, '更新失败，请重试。'));
    }
  }

  function close() {
    modal.current?.close();
    dismiss();
  }

  function skip() {
    try { localStorage.setItem(skippedVersionKey, update.version); }
    catch { /* The dialog can still be dismissed when storage is unavailable. */ }
    close();
  }

  const percent = progress?.phase === 'downloading' && progress.total
    ? Math.min(100, Math.floor(progress.received * 100 / progress.total))
    : undefined;
  const progressText = progress?.phase === 'downloading'
    ? percent === undefined ? '正在下载更新…' : '正在下载更新 · ' + percent + '%'
    : progress?.phase === 'verifying' ? '正在校验更新签名…' : '正在安装并重启…';

  return <dialog ref={modal} className="settings-dialog update-dialog" aria-labelledby="install-update-heading"
      onCancel={event => { event.preventDefault(); if (!progress) close(); }}>
    <header className="update-dialog-header">
      <img className="update-dialog-icon" src={logo} alt="" width={43} height={43}/>
      <div>
        <h2 id="install-update-heading">发现新版本</h2>
        <div className="update-dialog-versions">
          {currentVersion && <><span aria-label={`当前版本 v${currentVersion}`}>v{currentVersion}</span><ArrowRight size={13} aria-hidden="true"/></>}
          <strong aria-label={`目标版本 v${update.version}`}>v{update.version}</strong>
        </div>
      </div>
      {!progress && <button type="button" className="icon update-dialog-close" aria-label="关闭更新提示" onClick={close}><X size={18}/></button>}
    </header>
    <section className="update-dialog-features" aria-labelledby="update-features-heading">
      <h3 id="update-features-heading">本次更新</h3>
      <div className="update-dialog-notes" tabIndex={0}><ReleaseFeatures notes={update.notes}/></div>
    </section>
    <footer className="update-dialog-footer">
      <p className="muted">安装后 ROC Dove 会重启，本次运行中的临时置顶便笺将清空。</p>
      {progress ? <div className="settings-update-progress">
        <progress aria-label="更新进度" max={100} value={percent}/>
        <small role="status">{progressText}</small>
      </div> : <>
        {installError && <p className="error" role="alert">{installError}</p>}
        <div className="actions">
          <button type="button" className="secondary" autoFocus onClick={close}>取消</button>
          <button type="button" className="secondary" onClick={skip}>跳过此版本</button>
          <button type="button" className="primary" onClick={() => void install()}>
            <Download size={15}/>{installError ? '重试更新' : '立即更新'}
          </button>
        </div>
      </>}
    </footer>
  </dialog>;
}
