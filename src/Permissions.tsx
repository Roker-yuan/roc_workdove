import { useState, useRef, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Accessibility,
  Bell,
  CheckCircle2,
  FolderOpen,
  KeyRound,
  Monitor,
  Settings,
  ShieldCheck,
  Workflow,
  ArrowUpCircle,
} from 'lucide-react';
import './permissions.css';

const details = {
  screen: [Monitor, '屏幕录制', '截取桌面、窗口和滚动区域时需要。编辑已有图片无需授权。'],
  access: [Accessibility, '辅助功能', '可选，预留给自动化操作。当前截图和网络诊断都可以跳过。'],
  automation: [Workflow, '自动化 · Tunnelblick', '仅在断开 Tunnelblick 时需要。首次操作时由系统询问。'],
  notification: [Bell, '通知', '可选，管理系统横幅权限。应用内消息不受影响。'],
} as const;
type Kind = keyof typeof details;
export type Consent = { kind: Kind; mode?: string };
type Status = Record<Kind | 'guide', number>;
const control = (action: string) => invoke<Status>('permission_control', { action });
function useStatus(automation: boolean, watch: boolean) {
  const [status, set] = useState<Status>({ screen: -1, access: -1, automation: -1, notification: -1, guide: -1 });
  const [error, fail] = useState('');
  useEffect(() => {
    let alive = true,
      reading = false;
    function refresh() {
      void control('status')
        .then((s) => {
          if (alive) set((prev) => ({ ...prev, ...s }));
        })
        .catch((e) => alive && fail(String(e)));
      if (automation && !reading) {
        reading = true;
        void invoke<number>('tunnel_permission')
          .then((v) => {
            if (alive) set((prev) => ({ ...prev, automation: v }));
          })
          .catch((e) => alive && fail(String(e)))
          .finally(() => (reading = false));
      }
    }
    refresh();
    const follow = window.setTimeout(refresh, 600);
    const timer = watch ? window.setInterval(refresh, 1200) : undefined;
    window.addEventListener('focus', refresh);
    window.addEventListener('permission-refresh', refresh);
    return () => {
      alive = false;
      clearTimeout(follow);
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('permission-refresh', refresh);
    };
  }, [automation, watch]);
  return { status, error, fail };
}
function stateText(n: number) {
  return ['未授权', '已授权', '待请求', '客户端未运行'][n] ?? '待检测';
}
export function PermissionPage({ open, section }: { open: (c: Consent) => void; section: (id: string) => void }) {
  const { status, error } = useStatus(true, false);
  return (
    <section className="card settings-card">
      <header>
        <ShieldCheck size={20} />
        <h2>系统权限</h2>
      </header>
      <p className="muted">按需开启，返回窗口时自动检查。可随时在系统设置中撤销。</p>
      {error && <p role="alert">{error}</p>}
      {(Object.keys(details) as Kind[]).map((kind) => {
        const [Icon, name, hint] = details[kind];
        return (
          <div key={kind} className="settings-row perm-line">
            <Icon size={20} />
            <span>
              <strong>{name}</strong>
              <small>{hint}</small>
            </span>
            <span className={'badge ' + (status[kind] === 1 ? 'success' : '')}>{stateText(status[kind])}</span>
            <button className="secondary" onClick={() => open({ kind })}>
              {status[kind] === 1 ? '管理' : '查看引导'}
            </button>
          </div>
        );
      })}
      <div className="settings-row perm-line">
        <FolderOpen size={20} />
        <span>
          <strong>文件夹访问</strong>
          <small>通过系统选择器指定截图或备份目录。</small>
        </span>
        <button className="secondary" onClick={() => section('capture')}>
          截图目录
        </button>
        <button className="secondary" onClick={() => section('data')}>
          备份目录
        </button>
      </div>
      <div className="settings-row perm-line">
        <KeyRound size={20} />
        <span>
          <strong>管理员授权</strong>
          <small>刷新 DNS 或恢复网络配置时由 macOS 验证，应用不保存密码。</small>
        </span>
        <span className="badge">按次确认</span>
      </div>
    </section>
  );
}
export function PermissionDialog({
  request,
  close,
  notify,
}: {
  request: Consent;
  close: () => void;
  notify: (error: string) => void;
}) {
  const { kind, mode } = request;
  const { status, error, fail } = useStatus(kind === 'automation', true);
  const [started, start] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  const [Icon, name, hint] = details[kind];
  const granted = status[kind] === 1;
  const drag = kind === 'screen' || kind === 'access';
  const guiding = drag && status.guide === (kind === 'screen' ? 0 : 1);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => {
      dialog.close();
      window.dispatchEvent(new Event('permission-refresh'));
      void control('dismiss').catch(() => {});
    };
  }, []);
  async function run(action: string) {
    setBusy(true);
    fail('');
    try {
      if (action === 'resume') {
        await control('dismiss');
        close();
        await invoke('capture_from_workspace', { mode }).catch((e) => notify(String(e)));
      } else {
        await control(action);
        start(true);
      }
    } catch (e) {
      fail(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog className="perm-modal" ref={ref} aria-labelledby="perm-heading" onCancel={close}>
      <div className="perm-symbol">
        <Settings size={24} />
      </div>
      <h2 id="perm-heading">{mode ? '允许 ROC Dove 截取屏幕' : 'ROC Dove 与 macOS'}</h2>
      <p>{hint}</p>
      <div className="perm-box">
        <Icon size={27} />
        <strong>{name}</strong>
        {granted && <CheckCircle2 size={18} />}
        <small aria-live="polite">{stateText(status[kind])}</small>
      </div>
      <div className="perm-tip" data-guide={guiding}>
        {granted ? (
          '已获得授权。你可以在系统设置中管理此权限。'
        ) : drag ? (
          <>
            <ArrowUpCircle size={20} />
            <span>在系统设置中打开 ROC Dove 的开关。若列表中没有它，请把悬浮条里的应用拖入列表，或点「＋」添加。</span>
          </>
        ) : kind === 'automation' ? (
          '请先启动 Tunnelblick。若列表中没有 ROC Dove，请在网络急救箱中发起一次需要断开的操作。授权后需重新确认网络操作。'
        ) : (
          '可在系统设置的「通知」中管理 ROC Dove 的提醒方式。'
        )}
      </div>
      {started && kind === 'screen' && !granted && (
        <p>
          已打开开关仍未生效？保存工作后，
          <button className="perm-link" onClick={() => void run('restart')}>
            重新启动 ROC Dove
          </button>
          。
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button className="secondary" onClick={close}>
          {mode ? '稍后再说' : '返回'}
        </button>
        {granted && mode ? (
          <button className="primary" disabled={busy} onClick={() => void run('resume')}>
            继续截图
          </button>
        ) : (
          <button className="primary" disabled={busy} onClick={() => void run(kind)}>
            {kind === 'notification' && status.notification === 2
              ? '请求通知权限'
              : guiding
                ? '重新显示引导'
                : '打开系统设置'}
          </button>
        )}
      </footer>
    </dialog>
  );
}
