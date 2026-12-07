import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ArrowDownToLine, ArrowUpFromLine, Copy, FileCheck, FileText, KeyRound, LockKeyhole, Search, X } from 'lucide-react';
import type { VaultData } from './VaultWorkspace';

type ImportFile = { id: string; name: string; encrypted: boolean };
type ExportResult = { name: string; count: number; key: string | null };
type ImportResult<T> = { status: T; space: string; count: number };

export function VaultTransfer<T extends VaultData>({ status, currentSpace, update, close, imported }: {
  status: T;
  currentSpace?: string;
  update: (status: T) => void;
  close: () => void;
  imported: (result: ImportResult<T>) => void;
}) {
  const headingId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<ImportFile>(null);
  const [mode, setMode] = useState<'import' | 'export'>('import');
  const [file, setFile] = useState<ImportFile | null>(null);
  const [space, setSpace] = useState(currentSpace ?? status.spaces[0]?.id ?? 'new');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const [encrypted, setEncrypted] = useState(true);
  const [copied, setCopied] = useState(false);
  const [result, setResult] = useState<ExportResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const targetSpace = status.spaces.find(item => item.id === space);
  const spaces = new Map(status.spaces.map(item => [item.id, item.name]));
  const search = query.trim().toLocaleLowerCase();
  const visible = status.entries.filter(entry =>
    [entry.title, entry.username, entry.url, spaces.get(entry.space) ?? '']
      .some(value => value.toLocaleLowerCase().includes(search)));
  const allVisible = visible.length > 0 && visible.every(entry => selected.has(entry.id));
  const lockedSpaces = status.spaces.some(item => item.locked && item.count > 0);

  useEffect(() => {
    dialog.current?.showModal();
    return () => {
      if (pending.current) void invoke('vault_cancel_import', { id: pending.current.id }).catch(() => {});
    };
  }, []);

  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await task(); }
    catch (error) { setError(typeof error === 'string' ? error : '操作失败，请重试。'); }
    finally { setBusy(false); }
  }

  function chooseFile() {
    void run(async () => {
      const picked = await invoke<ImportFile | null>('vault_pick_import');
      if (picked) {
        pending.current = picked;
        setFile(picked);
      }
    });
  }

  function changeSelection(ids: string[], checked: boolean) {
    setSelected(current => {
      const next = new Set(current);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const masterInput = event.currentTarget.elements.namedItem('master') as HTMLInputElement | null;
    void run(async () => {
      if (mode === 'import' && file) {
        if (targetSpace?.locked) {
          const confirmed = await invoke<T>('vault_verify', { space, password: form.get('master') });
          if (masterInput) masterInput.value = '';
          update(confirmed);
        }
        const target = space === 'new'
          ? { type: 'new', name: form.get('name'), protected: form.has('protected') }
          : { type: 'existing', id: space };
        const response = await invoke<ImportResult<T>>('vault_import', { id: file.id, key: form.get('key') ?? '', target });
        pending.current = null;
        imported(response);
        close();
      }
      if (mode === 'export' && selected.size) {
        if (!status.trashVerified) {
          const confirmed = await invoke<T>('vault_verify', { password: form.get('master') });
          if (masterInput) masterInput.value = '';
          update(confirmed);
        }
        const exported = await invoke<ExportResult | null>('vault_export', { ids: [...selected], encrypted });
        if (exported) setResult(exported);
      }
    });
  }

  return <dialog ref={dialog} className="vault-dialog vault-transfer" aria-labelledby={headingId}
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className="dialog-heading">
      <h2 id={headingId}>{result ? '导出完成' : '导入导出'}</h2>
      <button type="button" className="secondary vault-icon" aria-label="关闭" disabled={busy} onClick={close}><X size={17}/></button>
    </div>
    {result ? <>
      <div className="transfer-file"><FileCheck size={19}/><div><strong>{result.name}</strong><small>已导出 {result.count} 条记录</small></div></div>
      {result.key && <div className="transfer-key">
        <label><span><KeyRound size={15}/>加密密钥</span>
          <span className="transfer-key-value">
            <input value={result.key} readOnly spellCheck={false} onFocus={event => event.currentTarget.select()}/>
            <button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => {
              await invoke('vault_copy_export_key', { key: result.key });
              setCopied(true);
            })}><Copy size={14}/>{copied ? '已复制' : '复制密钥'}</button>
          </span>
        </label>
        <p className="muted">请单独保存这串密钥。导入时需要输入它，关闭后无法再次查看。</p>
      </div>}
      {error && <p role="alert" className="error">{error}</p>}
      <footer><button type="button" className="primary" disabled={busy} onClick={close}>完成</button></footer>
    </> : <form onSubmit={submit} autoComplete="off">
      <div className="transfer-modes" role="group" aria-label="导入导出方式">
        <button type="button" aria-pressed={mode === 'import'} disabled={busy} onClick={() => { setMode('import'); setError(''); }}><ArrowDownToLine size={16}/>导入记录</button>
        <button type="button" aria-pressed={mode === 'export'} disabled={busy} onClick={() => { setMode('export'); setError(''); }}><ArrowUpFromLine size={16}/>导出记录</button>
      </div>
      <fieldset disabled={busy}>
        {mode === 'import' ? <>
          <div className="transfer-file">
            {file?.encrypted ? <LockKeyhole size={19}/> : <FileText size={19}/>}
            <div><strong>{file?.name ?? 'ROC Dove 记录文件'}</strong><small>{file ? (file.encrypted ? '加密文件' : '明文文件') : '选择 ROC Dove 导出的 JSON 文件'}</small></div>
            <button type="button" className="secondary" onClick={chooseFile}>{file ? '更换文件' : '选择文件'}</button>
          </div>
          <label>导入到<select value={space} onChange={event => setSpace(event.target.value)}>
            {status.spaces.map(item => <option key={item.id} value={item.id}>{item.name}{item.locked ? '（已锁定）' : ''}</option>)}
            <option value="new">＋ 创建新空间</option>
          </select></label>
          {space === 'new' && <>
            <label>空间名称<input name="name" required maxLength={32} placeholder="例如，个人或工作"/></label>
            <label className="vault-checkbox"><input type="checkbox" name="protected"/>启用主密码二次验证</label>
          </>}
          {targetSpace?.locked && <label>主密码<input name="master" type="password" required maxLength={1024}/></label>}
          {file?.encrypted && <label>加密密钥<input key={file.id} name="key" type="password" required maxLength={128} placeholder="输入导出时生成的密钥"/></label>}
          <p className="muted">导入的记录会追加到目标空间，已有记录会保留。</p>
        </> : <>
          <label className="search transfer-search"><Search size={15}/><input type="search" aria-label="搜索导出记录"
            placeholder="搜索记录、账号或空间" value={query} onChange={event => setQuery(event.target.value)}/></label>
          <div className="transfer-selection">
            <label className="vault-checkbox"><input type="checkbox" checked={allVisible} disabled={!visible.length}
              onChange={event => changeSelection(visible.map(entry => entry.id), event.target.checked)}/>全选{search ? '搜索结果' : '可见记录'}</label>
            <output aria-live="polite">已选 {selected.size} 条</output>
          </div>
          <div className="transfer-records">
            {visible.map(entry => <label className="transfer-record" key={entry.id}>
              <input type="checkbox" checked={selected.has(entry.id)} onChange={event => changeSelection([entry.id], event.target.checked)}/>
              <span><strong>{entry.title}</strong><small>{entry.username} · {spaces.get(entry.space)}</small></span>
            </label>)}
            {!visible.length && <p className="muted">{search ? '没有符合条件的记录。' : '暂无可选记录。'}</p>}
          </div>
          {lockedSpaces && <p className="muted">如需导出受保护空间的记录，请先解锁该空间。</p>}
          <label>文件格式<select value={encrypted ? 'encrypted' : 'plain'} onChange={event => setEncrypted(event.target.value === 'encrypted')}>
            <option value="encrypted">加密 JSON</option><option value="plain">明文 JSON</option>
          </select></label>
          {encrypted
            ? <p className="muted">保存后会显示独立的加密密钥。导入时需要输入这串密钥。</p>
            : <p className="transfer-warning">明文文件中的密码和历史密码可被直接读取。</p>}
          {!status.trashVerified && !!selected.size && <label>主密码<input name="master" type="password" required maxLength={1024}/></label>}
        </>}
      </fieldset>
      {error && <p role="alert" className="error">{error}</p>}
      <footer><button type="button" className="secondary" disabled={busy} onClick={close}>取消</button>
        <button className="primary" disabled={busy || (mode === 'import' ? !file : !selected.size)}>
          {busy ? '处理中…' : mode === 'import' ? '导入记录' : '保存导出文件'}
        </button>
      </footer>
    </form>}
  </dialog>;
}
