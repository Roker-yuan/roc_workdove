import { useCallback, useEffect, useRef, useState } from 'react';
import { Channel, invoke } from '@tauri-apps/api/core';
import { ArrowRight, Download, RefreshCw, X } from 'lucide-react';
import logo from '../src-tauri/icons/icon.png';

type CheckResult =
  { state: 'unconfigured' | 'current' } | { state: 'available'; version: string; notes: string | null };
type Available = Extract<CheckResult, { state: 'available' }>;
type Progress =
  { phase: 'downloading'; received: number; total: number | null } | { phase: 'checking' | 'verifying' | 'installing' };

const skippedVersionKey = 'workdove:skipped-update-version';

function wasSkipped(version: string) {
  try {
    return localStorage.getItem(skippedVersionKey) === version;
  } catch {
    return false;
  }
}

function errorMessage(error: unknown, fallback: string) {
  return typeof error === 'string' ? error : fallback;
}

function ReleaseFeatures({ notes }: { notes: string | null }) {
  const text = notes?.trim();
  const lines = text?.split(/\r?\n/).filter((line) => line.trim()) ?? [];
  const bullet = /^\s*[-*+]\s+/;
  if (lines.length && lines.every((line) => bullet.test(line))) {
    return (
      <ul>
        {lines.map((line, index) => (
          <li key={index}>{line.replace(bullet, '')}</li>
        ))}
      </ul>
    );
  }
  if (!text) return <p>暂无此版本的更新说明。</p>;
  return (
    <>
      {lines.map((line, i) => {
        if (/^#{1,3}\s/.test(line)) return <h4 key={i}>{line.replace(/^#+\s+/, '')}</h4>;
        return <p key={i}>{line.replace(bullet, '• ')}</p>;
      })}
    </>
  );
}

export function useAppUpdates(desktop: boolean) {
  const [result, setResult] = useState<CheckResult>();
  const [checking, setChecking] = useState(false);
  const [confirming, setConfirming] = useState<Available>();
  const [error, setError] = useState('');
  const checkInFlight = useRef(false);

  const check = useCallback(
    async (startup = false) => {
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
        return next;
      } catch (reason) {
        if (!startup) setError(errorMessage(reason, '无法检查更新，请重试。'));
        return undefined;
      } finally {
        checkInFlight.current = false;
        setChecking(false);
      }
    },
    [desktop],
  );

  useEffect(() => {
    void check(true);
  }, [check]);

  return { result, checking, error, check, confirming, setConfirming };
}

export function AppUpdates({ updates }: { updates: ReturnType<typeof useAppUpdates> }) {
  const { result, checking, error, check, setConfirming } = updates;
  return (
    <>
      <div className="settings-row">
        <span>
          <strong>软件更新</strong>
          <small role="status">
            {checking
              ? '正在检查…'
              : result?.state === 'current'
                ? '当前已是最新版本。'
                : result?.state === 'unconfigured'
                  ? '此安装包尚未配置更新源。'
                  : result?.state === 'available'
                    ? '发现新版本 v' + result.version
                    : '检查并安装 ROC Dove 的新版本。'}
          </small>
        </span>
        <div className="actions">
          <button className="secondary" disabled={checking} onClick={() => void check()}>
            <RefreshCw size={15} />
            检查更新
          </button>
          {result?.state === 'available' && (
            <button className="primary" onClick={() => setConfirming(result)}>
              <Download size={15} />
              查看更新
            </button>
          )}
        </div>
      </div>
      {error && (
        <p className="error settings-update-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

export function AppUpdateDialog({
  currentVersion,
  update,
  dismiss,
  updates,
}: {
  updates: ReturnType<typeof useAppUpdates>;
  currentVersion: string;
  update: Available;
  dismiss: () => void;
}) {
  const [progress, setProgress] = useState<Progress>();
  const [installError, setInstallError] = useState('');
  const modal = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    modal.current?.showModal();
  }, []);

  const attempt = useRef(0);
  const [request, setRequest] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [cancelError, setCancelError] = useState('');
  async function cancelDownload() {
    if (!request || cancelling) return;
    setCancelling(true);
    try {
      await invoke('cancel_app_update', { request });
    } catch {
      setCancelling(false);
      setCancelError('无法取消，请重试。');
    }
  }
  async function install() {
    if (progress) return;
    const id = ++attempt.current;
    setCancelled(false);
    setCancelError('');
    setCancelling(false);
    setRequest('');
    if (installError) {
      setProgress({ phase: 'checking' });
      const fresh = await updates.check();
      if (fresh?.state !== 'available' || fresh.version !== update.version) {
        setProgress(undefined);
        if (fresh?.state === 'available') {
          updates.setConfirming(fresh);
        } else {
          setInstallError(
            fresh?.state === 'current' ? '当前已是最新版本，可以关闭此窗口。' : '重新检查更新失败，请稍后重试。',
          );
        }
        return;
      }
    }
    setInstallError('');
    setProgress({ phase: 'downloading', received: 0, total: null });
    const requestId = crypto.randomUUID();
    const events = new Channel<Progress>();
    events.onmessage = (value) => {
      if (id === attempt.current) {
        setProgress(value);
        setRequest(value.phase === 'downloading' ? requestId : '');
      }
    };
    try {
      await invoke('install_app_update', { version: update.version, progress: events, request: requestId });
    } catch (reason) {
      ++attempt.current;
      setProgress(undefined);
      if (reason === '下载已取消') setCancelled(true);
      else setInstallError(errorMessage(reason, '更新失败，请重试。'));
    }
  }

  function close() {
    modal.current?.close();
    dismiss();
  }

  function skip() {
    try {
      localStorage.setItem(skippedVersionKey, update.version);
    } catch {
      /* The dialog can still be dismissed when storage is unavailable. */
    }
    close();
  }

  const percent =
    progress?.phase === 'downloading' && progress.total
      ? Math.min(100, Math.floor((progress.received * 100) / progress.total))
      : undefined;
  const mib = (bytes: number) => (bytes / 1048576).toFixed(1);
  const progressText =
    progress?.phase === 'checking'
      ? '正在重新检查可用版本…'
      : progress?.phase === 'downloading'
        ? '正在下载 · ' +
          mib(progress.received) +
          (progress.total ? ' / ' + mib(progress.total) + ' MiB · ' + percent + '%' : ' MiB')
        : progress?.phase === 'verifying'
          ? '正在校验更新签名…'
          : '正在安装并重启…';

  return (
    <dialog
      ref={modal}
      className="settings-dialog update-dialog"
      aria-labelledby="install-update-heading"
      onCancel={(event) => {
        event.preventDefault();
        if (!progress) close();
      }}
    >
      <header className="update-dialog-header">
        <img className="update-dialog-icon" src={logo} alt="" width={43} height={43} />
        <div>
          <h2 id="install-update-heading">发现新版本</h2>
          <div className="update-dialog-versions">
            {currentVersion && (
              <>
                <span aria-label={`当前版本 v${currentVersion}`}>v{currentVersion}</span>
                <ArrowRight size={13} aria-hidden="true" />
              </>
            )}
            <strong aria-label={`目标版本 v${update.version}`}>v{update.version}</strong>
          </div>
        </div>
        {!progress && (
          <button type="button" className="icon update-dialog-close" aria-label="关闭更新提示" onClick={close}>
            <X size={18} />
          </button>
        )}
      </header>
      <section className="update-dialog-features" aria-labelledby="update-features-heading">
        <h3 id="update-features-heading">本次更新</h3>
        <div className="update-dialog-notes" tabIndex={0}>
          <ReleaseFeatures notes={update.notes} />
        </div>
      </section>
      <footer className="update-dialog-footer">
        <p className="muted">安装后应用会重启。请先保存临时便签、贴图、未保存的草稿和仅保留在本次运行中的截图。</p>
        {progress ? (
          <div className="settings-update-progress">
            <progress aria-label="更新进度" max={100} value={percent} />
            <div className="actions">
              <small role="status">{progressText}</small>
              {progress.phase === 'downloading' && (
                <button className="secondary compact v-end" disabled={!request || cancelling} onClick={cancelDownload}>
                  {cancelling ? '正在取消…' : '取消下载'}
                </button>
              )}
            </div>
            {cancelError && <small role="alert">{cancelError}</small>}
          </div>
        ) : (
          <>
            {cancelled && <small role="status">下载已取消，当前版本未改变。</small>}
            {installError && (
              <p className="error" role="alert">
                {installError}
              </p>
            )}
            <div className="actions">
              <button type="button" className="secondary" autoFocus onClick={close}>
                取消
              </button>
              <button type="button" className="secondary" onClick={skip}>
                跳过此版本
              </button>
              {updates.result?.state !== 'current' && (
                <button type="button" className="primary" onClick={() => void install()}>
                  <Download size={15} />
                  {installError ? '重试更新' : '立即更新'}
                </button>
              )}
            </div>
          </>
        )}
      </footer>
    </dialog>
  );
}
