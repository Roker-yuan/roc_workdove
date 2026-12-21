import { useState } from 'react';
import { changes, type Sample } from './networkInsights';

type Saved = { time: number; sample: Sample };
export function NetworkSnapshot({
  sample,
  clients,
  initial,
  profile,
  sourceTime,
  abnormal,
}: {
  sample: Sample;
  clients: string[];
  initial: string;
  profile: number;
  sourceTime: string;
  abnormal: boolean;
}) {
  const [client, pick] = useState(initial);
  const [error, fail] = useState('');
  const [saved, update] = useState<Record<string, Saved>>(() => {
    try {
      return JSON.parse(localStorage.getItem('roc:network-snapshots') || '{}') || {};
    } catch {
      return {};
    }
  });
  const key = profile + '/' + client,
    old = saved[key];
  const mismatch =
    client === '未连接 VPN'
      ? sample.客户端 !== '均未运行' || sample.公网路由.includes('utun')
      : !sample.客户端.split('、').includes(client);
  const diff = old ? changes(old.sample, sample) : [];
  const [confirm, ask] = useState(false);
  function save(remove = false) {
    if (old && !remove && !confirm) {
      ask(true);
      return;
    }
    const next = { ...saved };
    if (remove) delete next[key];
    else next[key] = { time: Date.now(), sample };
    try {
      localStorage.setItem('roc:network-snapshots', JSON.stringify(next));
      update(next);
      fail('');
      ask(false);
    } catch {
      fail('本机存储不可用，未能保存。');
    }
  }
  return (
    <details className="client-snapshot">
      <summary>
        客户端对照 · {client} · {old ? diff.length + ' 项变化' : '尚无快照'}
      </summary>
      <div className="v-row">
        <select
          aria-label="对照客户端"
          value={client}
          onChange={(e) => {
            pick(e.target.value);
            ask(false);
          }}
        >
          {[...clients, '未连接 VPN'].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <button className="secondary compact" disabled={abnormal || mismatch} onClick={() => save()}>
          {confirm ? '确认覆盖快照' : old ? '更新正常快照' : '保存正常快照'}
        </button>
        {old && (
          <button className="icon" onClick={() => save(true)}>
            移除快照
          </button>
        )}
      </div>
      {!abnormal && mismatch && <p role="status">当前采样与所选客户端不一致，仅供对比。</p>}
      {abnormal && <p role="status">本次存在异常或结果不完整，请重新诊断后再保存正常快照。</p>}
      <p>
        本次采样 {sourceTime} · {sample.客户端}。确认连接正常后再保存。仅在当前场景对比脱敏摘要，不用于恢复系统配置。
      </p>
      {old && (
        <p>
          对照时间 {new Date(old.time).toLocaleString('zh-CN')} · {diff.length ? '以下项目发生变化' : '主要检查项一致'}
        </p>
      )}
      {diff.map(([k, a, b]) => (
        <div key={k} className="snapshot-diff">
          <b>{k}</b>
          <span>{a}</span>→<span>{b}</span>
        </div>
      ))}
      {error && <small role="alert">{error}</small>}
    </details>
  );
}
