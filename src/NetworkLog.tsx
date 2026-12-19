import { useEffect,useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Copy, Download, FileText, X } from 'lucide-react';

const key = 'workdove:network-log:v1';
const clients = ['未指定', 'NICE 网络', 'TAG', 'TAGv2', 'Tunnelblick', 'TrustAgent', '未连接 VPN', '其他'];
const symptoms = ['未指定', '连接超时', '显示已连接但无法访问', '客户端或内核启动失败', '退出 VPN 后无法联网', '间歇断网', '正常联网对照'];

function loadRecords(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(saved)) return saved.filter(item => typeof item === 'string').slice(-50);
  } catch { /* Keep the report usable if local storage is unavailable. */ }
  return [];
}

export function useNetworkLog(limit:number) {
  const [records, setRecords] = useState(loadRecords);
  const [warning, setWarning] = useState('');
  const current = useRef(records);
  function store(items: string[]) {
    current.current = items;
    setRecords(items);
    try {
      if (items.length) localStorage.setItem(key, JSON.stringify(items));
      else localStorage.removeItem(key);
      setWarning('');
    } catch {
      setWarning(items.length ? '本机存储不可用，请在退出前导出报告。' : '未能清除本机记录。');
    }
  }
  return { records, warning, add: (record: string, append = false) => {
    const rows = [...current.current];
    if (append && rows.length) rows[rows.length - 1] += '\n\n' + record;
    else rows.push(record);
    store(rows.slice(-limit));
  }, clear: () => store([]) };
}

export function NetworkLog({ records, clear, busy,pick }: {pick?:{index:number}; records: string[]; clear: () => void; busy: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [source, setSource] = useState(clients[0]);
  const [target, setTarget] = useState(clients[0]);
  const [symptom, setSymptom] = useState(symptoms[0]);
  const [feedback, setFeedback] = useState('');
  const [saving, setSaving] = useState(false);
  const [count, setCount] = useState(0);
  const [confirm, setConfirm] = useState(false);
  useEffect(()=>{if(pick){setFeedback('');setConfirm(false);setCount(pick.index);dialog.current?.showModal()}},[pick]);
  const text = ['ROC Dove · 网络诊断', '切换路径：' + source + ' → ' + target, '故障现象：' + symptom,
    '', (count < 0 ? records : [records[records.length - count - 1]]).join('\n\n')].join('\n');

  async function share(copy: boolean) {
    setSaving(true);
    setFeedback('');
    try {
      if (copy) {
        await navigator.clipboard.writeText(text);
        setFeedback('已复制报告');
      } else if (await invoke<boolean>('save_network_log', { text })) setFeedback('报告已保存');
    } catch (e) {
      setFeedback(copy ? '复制失败，请选中预览内容复制或导出 TXT。' : typeof e === 'string' ? e : '导出失败，请重试。');
    } finally { setSaving(false); }
  }

  return <>
    <button className="secondary" disabled={busy || !records.length} onClick={() => {
      setFeedback(''); setConfirm(false); setCount(0); dialog.current?.showModal();
    }}><FileText size={16}/>诊断报告{records.length > 0 && ' · ' + records.length}</button>
    <dialog ref={dialog} className="network-log" aria-label="诊断报告" onChange={() => setFeedback('')}>
      <header><h2>诊断报告</h2><button className="icon" aria-label="关闭报告" onClick={() => dialog.current?.close()}><X size={18}/></button></header>
      <p>可补充本次切换情况。复制和导出只包含下方预览内容，不会自动上传。</p>
      <div className="log-fields">
        {([['从', clients, source, setSource], ['切换到', clients, target, setTarget],
          ['故障现象', symptoms, symptom, setSymptom]] as const).map(([label, options, value, change]) =>
          <label key={label}>{label}<select value={value} onChange={e => change(e.target.value)}>
            {options.map(item => <option key={item}>{item}</option>)}</select></label>)}
        <label>故障记录<select value={count} onChange={e => setCount(Number(e.target.value))}>
          {[...records].reverse().map((row, i) => <option key={i} value={i}>{i===0?'最新 · ':''}{row.split(' 至 ')[0].replace(/前】/,'】')}</option>)}
          <option value={-1}>全部 {records.length} 组</option></select></label>
      </div>
      <textarea readOnly value={text} aria-label="报告预览" spellCheck={false}/>
      <div role="status">{feedback}</div>
      <footer>
        <button className="icon" disabled={saving} onClick={() => {
          if (!confirm) return setConfirm(true);
          clear(); dialog.current?.close(); setSource(clients[0]); setTarget(clients[0]); setSymptom(symptoms[0]);
        }}>{confirm ? '确认清空全部记录' : '清空记录'}</button>
        <button className="secondary" disabled={saving} onClick={() => share(true)}><Copy size={15}/>复制报告</button>
        <button className="primary" disabled={saving} onClick={() => share(false)}><Download size={15}/>导出 TXT</button>
      </footer>
    </dialog>
  </>;
}
