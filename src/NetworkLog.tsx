import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Copy, Download, FileText, X } from 'lucide-react';

const key = 'workdove:network-log:v1';
const clients = ['未指定', 'NICE 网络', 'TAG', 'TAGv2', 'Tunnelblick', 'TrustAgent', '未连接 VPN', '其他'];
const symptoms = [
  '未指定',
  '连接超时',
  '显示已连接但无法访问',
  '客户端或内核启动失败',
  '退出 VPN 后无法联网',
  '间歇断网',
  '正常联网对照',
];

export type EventLog = {
  id: string;
  date: string;
  title: string;
  source: string;
  target: string;
  symptom: string;
  outcome: string;
  steps: { at?: string; stage: string; text: string; data?: unknown }[];
  sample?: string;
  version: string;
  system: string;
};
export function entry(title: string, target = '未指定', sample = ''): EventLog {
  return {
    id: crypto.randomUUID(),
    date: new Date().toISOString(),
    title,
    source: '未指定',
    target,
    symptom: '未指定',
    outcome: '未确认',
    steps: [],
    sample,
    version: '0.8.0',
    system: 'macOS',
  };
}
const key2 = 'workdove:network-log:v2';
function loadRecords(): EventLog[] {
  try {
    const current = localStorage.getItem(key2);
    const rows = JSON.parse(current ?? localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(rows)) return [];
    return rows.slice(-50).flatMap((v): EventLog[] =>
      typeof v === 'string'
        ? [
            {
              ...entry('旧版记录'),
              version: '旧版',
              date: v.match(/\d{4}-\d\d-\d\dT[\d:.]+Z/)?.[0] || '',
              steps: [{ stage: '历史', text: v }],
            },
          ]
        : v && Array.isArray(v.steps)
          ? [v]
          : [],
    );
  } catch {
    return [];
  }
}
export function useNetworkLog(limit: number) {
  const [records, set] = useState(loadRecords),
    [warning, warn] = useState('');
  const current = useRef(records);
  function store(rows: EventLog[]) {
    current.current = rows;
    set(rows);
    try {
      localStorage.setItem(key2, JSON.stringify(rows));
      localStorage.removeItem(key);
      warn('');
    } catch {
      warn('记录未能写入本机，请在退出前导出。');
    }
  }
  return {
    records,
    warning,
    clear: () => store([]),
    update: (record: EventLog) => {
      const rows = current.current.slice();
      const index = rows.findIndex((v) => v.id === record.id);
      if (index < 0) rows.push(record);
      else rows[index] = record;
      store(index < 0 ? rows.slice(-limit) : rows);
    },
  };
}
export function NetworkLog({
  records,
  update,
  clear,
  busy,
  pick,
}: {
  records: EventLog[];
  update: (r: EventLog) => void;
  clear: () => void;
  busy: boolean;
  pick?: { index: number };
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [feedback, setFeedback] = useState(''),
    [saving, setSaving] = useState(false),
    [count, setCount] = useState(0),
    [confirm, setConfirm] = useState(false),
    [json, setJson] = useState(false);
  useEffect(() => {
    if (pick) {
      setFeedback('');
      setConfirm(false);
      setCount(pick.index);
      dialog.current?.showModal();
    }
  }, [pick]);
  const record = records[records.length - 1 - count];
  const chosen = count < 0 ? records : record ? [record] : [];
  function differences(r: EventLog) {
    if (r.steps.length < 2) return '';
    const first = r.steps[0].data as Record<string, string>,
      last = r.steps.at(-1)?.data as Record<string, string>;
    if (!first || !last) return '';
    const changed = Object.entries({
      clients: '客户端',
      link: 'Wi-Fi',
      gateway: '网关',
      proxy: '代理',
      routes: '路由',
      dns: 'DNS',
      system: '系统访问',
      domestic: '国内网站',
      service: '自定义服务',
    })
      .filter(([k]) => first[k] !== last[k])
      .map(([k, label]) => label + ' · ' + first[k] + ' → ' + last[k]);
    return '前后变化：' + (changed.join('\n') || '主要检查项无变化');
  }
  const structured = JSON.stringify({ records: chosen.map((r) => ({ ...r, comparison: differences(r) })) }, null, 2);
  const plain =
    'ROC Dove · 网络诊断\n' +
    chosen
      .map((r) =>
        [
          r.date + ' · ' + r.title + ' · ' + r.version + ' · ' + r.system,
          '编号 ' + r.id,
          '切换路径：' + r.source + ' → ' + r.target,
          '故障现象：' + r.symptom,
          '实际结果：' + r.outcome,
          r.sample,
          differences(r),
          ...r.steps.map((v) => v.text),
        ]
          .filter(Boolean)
          .join('\n'),
      )
      .join('\n\n');
  const text = json ? structured : plain;
  async function share(copy: boolean, bundle = false) {
    setSaving(true);
    setFeedback('');
    try {
      if (copy) {
        await navigator.clipboard.writeText(text);
        setFeedback('已复制报告');
      } else if (await invoke<boolean>('save_network_log', bundle ? { text: structured, summary: plain } : { text }))
        setFeedback(bundle ? '诊断包已保存' : '报告已保存');
    } catch (e) {
      setFeedback(copy ? '复制失败，请选中预览内容复制或导出 TXT。' : typeof e === 'string' ? e : '导出失败，请重试。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button
        className="secondary"
        disabled={busy || !records.length}
        onClick={() => {
          setFeedback('');
          setConfirm(false);
          setCount(0);
          dialog.current?.showModal();
        }}
      >
        <FileText size={16} />
        诊断报告{records.length > 0 && ' · ' + records.length}
      </button>
      <dialog ref={dialog} className="network-log" aria-label="诊断报告" onChange={() => setFeedback('')}>
        <header>
          <h2>诊断报告</h2>
          <button className="icon" aria-label="关闭报告" onClick={() => dialog.current?.close()}>
            <X size={18} />
          </button>
        </header>
        <p>可补充本次切换情况。复制和导出只包含下方预览内容，不会自动上传。</p>
        <div className="log-fields">
          {record &&
            (
              [
                ['从', clients, 'source'],
                ['切换到', clients, 'target'],
                ['故障现象', symptoms, 'symptom'],
                ['实际结果', ['未确认', '已恢复', '仍然异常', '部分恢复'], 'outcome'],
              ] as const
            ).map(([title, items, k]) => (
              <label key={k}>
                {title}
                <select value={record[k]} onChange={(e) => update({ ...record, [k]: e.target.value })}>
                  {items.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </label>
            ))}
          <label>
            格式
            <select value={json ? 'json' : 'txt'} onChange={(e) => setJson(e.target.value === 'json')}>
              <option value="txt">TXT</option>
              <option value="json">JSON</option>
            </select>
          </label>
          <label>
            故障记录
            <select
              value={count}
              onChange={(e) => {
                setConfirm(false);
                setCount(Number(e.target.value));
              }}
            >
              {[...records].reverse().map((row, i) => (
                <option key={i} value={i}>
                  {i === 0 ? '最新 · ' : ''}
                  {row.title + ' · ' + row.date}
                </option>
              ))}
              <option value={-1}>全部 {records.length} 组</option>
            </select>
          </label>
        </div>
        <textarea readOnly value={text} aria-label="报告预览" spellCheck={false} />
        <div role="status">{feedback}</div>
        <footer>
          <button
            className="icon"
            disabled={saving}
            onClick={() => {
              if (!confirm) return setConfirm(true);
              clear();
              dialog.current?.close();
            }}
          >
            {confirm ? '确认清空全部记录' : '清空记录'}
          </button>
          <button className="secondary" disabled={saving} onClick={() => share(false, true)}>
            导出诊断包 ZIP
          </button>
          <button className="secondary" disabled={saving} onClick={() => share(true)}>
            <Copy size={15} />
            复制报告
          </button>
          <button className="primary" disabled={saving} onClick={() => share(false)}>
            <Download size={15} />
            导出 {json ? 'JSON' : 'TXT'}
          </button>
        </footer>
      </dialog>
    </>
  );
}
