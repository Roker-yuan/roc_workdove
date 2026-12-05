import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowDown, ArrowDownUp, ArrowUp, ChevronRight, Copy, ExternalLink, Eye, EyeOff, Folder, History,
  KeyRound, LockKeyhole, Pencil, Plus, Search, Share2, SlidersHorizontal, Trash2, WandSparkles, X,
} from 'lucide-react';
import { VaultTransfer } from './VaultTransfer';

export type Space = { id: string; name: string; protected: boolean; locked: boolean; count: number };
type HistoryItem = { id: string; changed: number };
type Entry = { id: string; title: string; url: string; username: string; space: string; notes: string; created: number; updated: number; strength: number; history: HistoryItem[] };
type TrashItem = { id: string; title: string; deleted: number; space: string };
export type VaultData = { entries: Entry[]; spaces: Space[]; trash: TrashItem[]; trashVerified: boolean };
type Draft = { id?: string; title: string; url: string; username: string; password: string; space: string; notes: string };
type Action =
  | { type: 'save'; draft: Draft }
  | { type: 'save_space'; id?: string; name: string; protected: boolean }
  | { type: 'reorder_space'; id: string; up: boolean }
  | { type: 'delete' | 'delete_space' | 'restore' | 'purge'; id: string };
type Operation = 'open' | 'copy_url' | 'copy_username' | 'copy_password' | 'reveal' | 'copy_history' | 'reveal_history';
type Dialog =
  | { kind: 'transfer' }
  | { kind: 'edit'; entry?: Entry }
  | { kind: 'space'; space?: Space }
  | { kind: 'move'; entry: Entry }
  | { kind: 'share'; entry: Entry }
  | { kind: 'verify'; space?: Space; next?: Dialog }
  | { kind: 'confirm'; title: string; description: string; label: string; action: Action };

const PUBLIC = '00000000-0000-0000-0000-000000000000';
const levelNames = ['偏弱', '中等', '高强度', '极高'];
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const formatDate = (seconds: number) => seconds ? dateFormat.format(seconds * 1000) : '—';
const errorText = (error: unknown) => typeof error === 'string' ? error : '操作失败，请重试。';

function passwordStrength(password: string) {
  const length = [...password].length;
  const score = Number(length >= 12) + Number(length >= 16) + Number(/[a-z]/.test(password) && /[A-Z]/.test(password))
    + Number(/\d/.test(password)) + Number(/[^a-zA-Z0-9]/.test(password));
  return Math.max(1, score - 1);
}

function generatePassword() {
  const groups = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%^&*_-+='];
  const pick = (limit: number) => {
    const random = new Uint8Array(1);
    const ceiling = 256 - 256 % limit;
    do { crypto.getRandomValues(random); } while (random[0] >= ceiling);
    return random[0] % limit;
  };
  const all = groups.join('');
  const result = [...groups.map(group => group[pick(group.length)]), ...Array.from({ length: 16 }, () => all[pick(all.length)])];
  for (let i = result.length - 1; i > 0; i--) {
    const j = pick(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result.join('');
}

export function VaultWorkspace<T extends VaultData>({ status, update, lock, clipboardSeconds }: { status: T; update: (status: T) => void; lock: () => void; clipboardSeconds: number }) {
  const [spaceId, setSpaceId] = useState(PUBLIC);
  const [entryId, setEntryId] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('updated');
  const [strength, setStrength] = useState('all');
  const [filters, showFilters] = useState(false);
  const [trash, showTrash] = useState(false);
  const [dialog, setDialog] = useState<Dialog>();
  const [notice, setNotice] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const space = status.spaces.find(item => item.id === spaceId) ?? status.spaces[0];
  const search = query.trim().toLocaleLowerCase();
  const entries = status.entries.filter(entry => entry.space === space?.id
    && (!search || [entry.title, entry.url, entry.username, entry.notes].some(value => value.toLocaleLowerCase().includes(search)))
    && (strength === 'all' || entry.strength === Number(strength)))
    .sort((a, b) => sort === 'name' ? a.title.localeCompare(b.title, 'zh-CN')
      : sort === 'strength' ? b.strength - a.strength || b.updated - a.updated
      : sort === 'space' ? 0 : b.updated - a.updated);
  const selected = entries.find(entry => entry.id === entryId) ?? entries[0];

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4200);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !dialog && searchRef.current) {
        event.preventDefault();
        searchRef.current.focus();
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [dialog]);

  async function manage(change: Action) {
    const result = await invoke<{ status: T; id?: string }>('vault_manage', { change });
    if (mounted.current) update(result.status);
    return result.id;
  }

  function selectSpace(id: string) {
    setSpaceId(id);
    setQuery('');
    setEntryId('');
    showTrash(false);
  }

  async function saveRecord(draft: Draft) {
    const id = await manage({ type: 'save', draft });
    if (draft.space !== space?.id) selectSpace(draft.space);
    if (id) { setQuery(''); setStrength('all'); setEntryId(id); }
    setNotice('记录已保存');
  }

  function removeSpace() {
    if (!space || space.id === PUBLIC) return;
    const confirm: Dialog = {
      kind: 'confirm', title: '删除空间', description: space.count
        ? '空间中的 ' + space.count + ' 条记录将移入回收站。' : '将从保险库移除此空间。',
      label: '删除空间', action: { type: 'delete_space', id: space.id },
    };
    setDialog(status.trashVerified ? confirm : { kind: 'verify', next: confirm });
  }

  return <section className="vault-workspace" aria-label="保险库管理">
    <aside className="vault-spaces">
      <header><h2>空间</h2><Icon label="新建空间" onClick={() => setDialog({ kind: 'space' })}><Plus size={17}/></Icon></header>
      <nav aria-label="保险库空间">
        {status.spaces.map(item => <button key={item.id} className="space-row" aria-pressed={!trash && item.id === space?.id} onClick={() => selectSpace(item.id)}>
          {item.locked ? <LockKeyhole size={16}/> : <Folder size={16}/>}
          <span>{item.name}</span><small>{item.count}</small>
        </button>)}
      </nav>
      <footer className="vault-space-controls">
        <button className="space-row" onClick={() => setDialog({ kind: 'transfer' })}><ArrowDownUp size={16}/><span>导入导出</span></button>
        <button className="space-row" aria-pressed={trash} onClick={() => showTrash(true)}><Trash2 size={16}/><span>回收站</span></button>
        <button className="space-row" aria-label="锁定保险库" onClick={lock}><LockKeyhole size={16}/><span>锁定</span></button>
      </footer>
    </aside>
    {trash ? <section className="vault-trash">
      <h2>回收站</h2><p className="muted">已删除记录保留 30 天。</p>
      {!status.trashVerified ? <button className="secondary" onClick={() => setDialog({ kind: 'verify' })}><LockKeyhole size={15}/>验证主密码</button>
      : !status.trash.length ? <p className="vault-empty">回收站暂无记录。</p>
      : status.trash.map(item => <article className="trash-row" key={item.id}>
        <div><strong>{item.title}</strong><p className="muted">{item.space} · {formatDate(item.deleted)}</p></div>
        <button className="secondary" onClick={() => void manage({ type: 'restore', id: item.id }).then(() => setNotice('记录已恢复')).catch(error => setNotice(errorText(error)))}>恢复</button>
        <Icon label="永久删除" onClick={() => setDialog({ kind: 'confirm', title: '永久删除记录', description: '记录及历史密码将无法从回收站恢复。', label: '永久删除', action: { type: 'purge', id: item.id } })}><Trash2 size={16}/></Icon>
      </article>)}
    </section> : <>
      <section className="vault-list">
        <header className="vault-list-header">
          <div className="vault-list-heading"><h2>{space?.name ?? '公共'}</h2>
            {space && space.id !== PUBLIC && <div className="space-actions">
              <Icon label="上移空间" disabled={status.spaces.indexOf(space) <= 1} onClick={() => void manage({ type: 'reorder_space', id: space.id, up: true }).catch(error => setNotice(errorText(error)))}><ArrowUp size={15}/></Icon>
              <Icon label="下移空间" disabled={status.spaces.at(-1) === space} onClick={() => void manage({ type: 'reorder_space', id: space.id, up: false }).catch(error => setNotice(errorText(error)))}><ArrowDown size={15}/></Icon>
              <Icon label="编辑空间" onClick={() => setDialog(space.locked ? { kind: 'verify', space, next: { kind: 'space', space } } : { kind: 'space', space })}><Pencil size={15}/></Icon>
              <Icon label="删除空间" onClick={removeSpace}><Trash2 size={15}/></Icon>
            </div>}
          </div>
          <div className="vault-search">
            <label className="search"><Search size={15}/><input ref={searchRef} type="search" aria-label="搜索记录" placeholder="搜索记录" value={query} disabled={space?.locked} onChange={event => setQuery(event.target.value)}/></label>
            <Icon label="筛选与排序" expanded={filters} disabled={space?.locked} onClick={() => showFilters(!filters)}><SlidersHorizontal size={16}/></Icon>
            <Icon label="新建记录" primary disabled={!space || space.locked} onClick={() => setDialog({ kind: 'edit' })}><Plus size={17}/></Icon>
          </div>
          {filters && !space?.locked && <div className="vault-filters">
            <label>排序<select value={sort} onChange={event => setSort(event.target.value)}><option value="updated">最近更新</option><option value="name">名称</option><option value="strength">密码强度</option><option value="space">空间内顺序</option></select></label>
            <label>强度<select value={strength} onChange={event => setStrength(event.target.value)}><option value="all">全部</option>{levelNames.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}</select></label>
          </div>}
        </header>
        <div className="vault-records">
          {space?.locked ? <p className="vault-empty"><LockKeyhole size={18}/>空间已锁定</p>
            : !entries.length ? <p className="vault-empty">{query || strength !== 'all' ? '没有符合条件的记录。' : '这个空间还没有记录。'}</p>
            : entries.map(entry => <button key={entry.id} className="vault-record" aria-pressed={selected?.id === entry.id} onClick={() => setEntryId(entry.id)}>
              <Monogram title={entry.title}/><span><strong>{entry.title}</strong><small>{entry.url || entry.username}</small></span><ChevronRight size={15}/>
            </button>)}
        </div>
        <footer>{entries.length} 条记录</footer>
      </section>
      {space?.locked ? <section className="vault-detail vault-placeholder">
        <LockKeyhole size={24}/><h2>{space.name}</h2><p className="muted">验证主密码后即可查看记录。</p>
        <button className="primary" onClick={() => setDialog({ kind: 'verify', space })}>解锁空间</button></section>
        : selected && space ? <Detail key={selected.id + ':' + selected.updated} entry={selected} space={space} notice={setNotice} clipboardSeconds={clipboardSeconds}
          edit={() => setDialog({ kind: 'edit', entry: selected })}
          share={() => {
            const next: Dialog = { kind: 'share', entry: selected };
            setDialog(status.trashVerified ? next : { kind: 'verify', next });
          }}
          move={status.spaces.filter(item => item.id !== selected.space).length ? () => setDialog({ kind: 'move', entry: selected }) : undefined}
          remove={() => setDialog({ kind: 'confirm', title: '删除记录', description: '记录将移入回收站并保留 30 天。', label: '移入回收站', action: { type: 'delete', id: selected.id } })}/>
        : <section className="vault-detail vault-placeholder"><KeyRound size={24}/><h2>暂无可查看的记录</h2>
          <p className="muted">{query || strength !== 'all' ? '试试其他关键词或清除筛选。' : '新建一条记录后，可在这里查看登录信息。'}</p>
          {space && !query && strength === 'all' && <button className="primary" onClick={() => setDialog({ kind: 'edit' })}>新建记录</button>}
        </section>}
    </>}
    {notice && <output className="vault-notice" role="status">{notice}</output>}
    {dialog?.kind === 'transfer' && <VaultTransfer status={status} currentSpace={space?.id} update={update}
      close={() => setDialog(undefined)} imported={result => {
        if (!mounted.current) return;
        update(result.status);
        selectSpace(result.space);
        setStrength('all');
        setNotice('已导入 ' + result.count + ' 条记录');
      }}/>}
    {dialog?.kind === 'edit' && space && <Editor key={dialog.entry?.id ?? 'new'} entry={dialog.entry}
      spaces={status.spaces} current={space.id} close={() => setDialog(undefined)} save={saveRecord}/>}
    {dialog?.kind === 'space' && <SpaceEditor space={dialog.space} needsAuthorization={!status.trashVerified}
      close={() => setDialog(undefined)} verify={() => setDialog({ kind: 'verify', next: dialog })}
      save={async change => { const id = await manage(change); if (id) selectSpace(id); setNotice('空间已保存'); }}/>}
    {dialog?.kind === 'verify' && <FormDialog title={dialog.space ? '解锁空间' : '验证主密码'} submitLabel="验证"
      close={() => setDialog(undefined)} submit={async form => {
        const password = String(new FormData(form).get('password') ?? '');
        form.reset();
        const verified = await invoke<T>('vault_verify', { space: dialog.space?.id, password });
        if (mounted.current) update(verified);
        return dialog.next;
      }} next={setDialog}>
      <label>主密码<input name="password" type="password" autoFocus autoComplete="off" required maxLength={1024}/></label>
    </FormDialog>}
    {dialog?.kind === 'confirm' && <FormDialog title={dialog.title} submitLabel={dialog.label} danger
      close={() => setDialog(undefined)} submit={async () => {
        await manage(dialog.action);
        if (dialog.action.type === 'delete_space') selectSpace(PUBLIC);
        setNotice(dialog.label === '移入回收站' ? '记录已移入回收站' : '已删除');
      }}>
      <p className="muted">{dialog.description}</p>
    </FormDialog>}
    {dialog?.kind === 'share' && <FormDialog title="复制整条记录" submitLabel="确认复制" close={() => setDialog(undefined)} submit={async () => {
      await invoke('vault_field', { id: dialog.entry.id, operation: 'copy_record' });
      setNotice('记录已复制，' + clipboardSeconds + ' 秒后清理。');
    }}><p className="muted">将复制「{dialog.entry.title}」的网址、用户名和明文密码。</p></FormDialog>}
    {dialog?.kind === 'move' && <FormDialog title="移动记录" submitLabel="移动" close={() => setDialog(undefined)} submit={async form => {
      const target = String(new FormData(form).get('space'));
      await saveRecord({ ...dialog.entry, space: target, password: '' });
      setNotice('记录已移动');
    }}>
      <label>目标空间<select name="space" required defaultValue=""><option value="" disabled>请选择空间</option>
        {status.spaces.filter(item => item.id !== dialog.entry.space).map(item =>
          <option value={item.id} key={item.id} disabled={item.locked}>{item.name}{item.locked ? '（已锁定）' : ''}</option>)}
      </select></label>
    </FormDialog>}
  </section>;
}

function Icon({ label, onClick, children, disabled, expanded, primary }: { label: string; onClick: () => void; children: ReactNode; disabled?: boolean; expanded?: boolean; primary?: boolean }) {
  return <button type="button" className={primary ? 'primary vault-icon' : 'secondary vault-icon'} aria-label={label} title={label}
    disabled={disabled} aria-expanded={expanded} onClick={onClick}>{children}</button>;
}

function Monogram({ title }: { title: string }) {
  const char = Array.from(title.trim())[0] ?? '·';
  const palette = ['lake', 'sage', 'violet', 'amber', 'coral'];
  return <span aria-hidden="true" className={'vault-monogram ' + palette[(char.codePointAt(0) ?? 0) % palette.length]}>{char.toLocaleUpperCase()}</span>;
}

function Strength({ level }: { level: number }) {
  return <span className={'vault-strength level-' + level}>{[1, 2, 3, 4].map(part => <i key={part} className={part <= level ? 'filled' : ''}/>)}
    <span>{levelNames[level - 1]}</span></span>;
}

function Detail({ entry, space, edit, move, share, remove, notice, clipboardSeconds }: { entry: Entry; space: Space; edit: () => void; move?: () => void; share: () => void; remove: () => void; notice: (text: string) => void; clipboardSeconds: number }) {
  const [shown, setShown] = useState<{ key: string; value: string }>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const sequence = useRef(0);
  useEffect(() => {
    function onBlur() {
      sequence.current++;
      clearTimeout(timer.current);
      setShown(undefined);
    }
    window.addEventListener('blur', onBlur);
    return () => { sequence.current++; clearTimeout(timer.current); window.removeEventListener('blur', onBlur); };
  }, []);

  function conceal() {
    sequence.current++;
    clearTimeout(timer.current);
    setShown(undefined);
  }

  async function field(operation: Operation, history?: string) {
    const reveal = operation === 'reveal' || operation === 'reveal_history';
    const key = history ?? 'current';
    const request = reveal ? ++sequence.current : sequence.current;
    if (reveal && shown?.key === key) { conceal(); return; }
    if (reveal) { clearTimeout(timer.current); setShown(undefined); }
    try {
      const value = await invoke<string | null>('vault_field', { id: entry.id, operation, history });
      if (reveal && value !== null && sequence.current === request) {
        setShown({ key, value });
        timer.current = setTimeout(conceal, 15_000);
      } else if (operation.startsWith('copy_')) {
        notice('已复制，' + clipboardSeconds + ' 秒后清理 WorkDove 写入的剪贴板内容。');
      }
    } catch (error) { notice(errorText(error)); }
  }

  return <section className="vault-detail">
    <header className="vault-detail-heading"><Monogram title={entry.title}/><div><h2>{entry.title}</h2>
      <span className="vault-space-tag">{space.protected && <LockKeyhole size={12}/>} {space.name}</span></div></header>
    <div className="vault-detail-actions">
      <button className="primary" disabled={!entry.url} onClick={() => void field('open')}><ExternalLink size={15}/>打开网站</button>
      <button className="secondary" onClick={edit}><Pencil size={15}/>编辑记录</button>
      {move && <button className="secondary" onClick={move}>移动</button>}
      <Icon label="复制整条记录" onClick={share}><Share2 size={15}/></Icon>
      <Icon label="删除记录" onClick={remove}><Trash2 size={15}/></Icon>
    </div>
    <dl className="vault-fields">
      <div><dt>登录网址</dt><dd className="vault-url">{entry.url || '—'}</dd><Icon label="复制网址" disabled={!entry.url} onClick={() => void field('copy_url')}><Copy size={15}/></Icon></div>
      <div><dt>用户名</dt><dd>{entry.username}</dd><Icon label="复制用户名" onClick={() => void field('copy_username')}><Copy size={15}/></Icon></div>
      <div><dt>密码</dt><dd className={shown?.key === 'current' ? 'vault-secret' : ''}>{shown?.key === 'current' ? shown.value : '••••••••••••'}</dd>
        <span className="secret-actions"><Icon label={shown?.key === 'current' ? '隐藏密码' : '显示密码'} onClick={() => void field('reveal')}>{shown?.key === 'current' ? <EyeOff size={15}/> : <Eye size={15}/>}</Icon>
        <Icon label="复制密码" onClick={() => void field('copy_password')}><Copy size={15}/></Icon></span></div>
      <div><dt>密码强度</dt><dd><Strength level={entry.strength}/></dd></div>
      <div className="vault-notes"><dt>备注</dt><dd>{entry.notes || '—'}</dd></div>
    </dl>
    <div className="vault-dates"><span>更新时间 {formatDate(entry.updated)}</span><span>创建时间 {formatDate(entry.created)}</span></div>
    <button className="vault-history" aria-expanded={historyOpen} onClick={() => { setHistoryOpen(!historyOpen); if (historyOpen) conceal(); }}>
      <History size={17}/>历史密码 <span>{entry.history.length}</span><ChevronRight size={16}/>
    </button>
    {historyOpen && <div className="vault-history-items">
      {entry.history.length === 0 ? <p className="muted">修改密码后，旧密码会保存在这里，最多 10 条。</p> : entry.history.map(change =>
        <div key={change.id}><span>{formatDate(change.changed)}</span><strong className="vault-secret">{shown?.key === change.id ? shown.value : '••••••••••••'}</strong>
          <Icon label={shown?.key === change.id ? '隐藏历史密码' : '显示历史密码'} onClick={() => void field('reveal_history', change.id)}>{shown?.key === change.id ? <EyeOff size={15}/> : <Eye size={15}/>}</Icon>
          <Icon label="复制历史密码" onClick={() => void field('copy_history', change.id)}><Copy size={15}/></Icon></div>)}
    </div>}
  </section>;
}

function FormDialog({ title, submitLabel, children, close, submit, next, danger }: {
  title: string; submitLabel: string; children: ReactNode; close: () => void;
  submit: (form: HTMLFormElement) => Promise<Dialog | undefined | void>; next?: (dialog: Dialog | undefined) => void; danger?: boolean;
}) {
  const node = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { node.current?.showModal(); }, []);
  async function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const following = await submit(event.currentTarget);
      if (following && next) next(following); else close();
    } catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }
  return <dialog ref={node} className="vault-dialog" onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <form autoComplete="off" onSubmit={submitForm}>
      <div className="dialog-heading"><h2>{title}</h2><Icon label="关闭" disabled={busy} onClick={close}><X size={17}/></Icon></div>
      {children}
      {error && <p role="alert" className="error">{error}</p>}
      <footer><button type="button" className="secondary" disabled={busy} onClick={close}>取消</button>
        <button className={danger ? 'danger' : 'primary'} disabled={busy}>{busy ? '处理中…' : submitLabel}</button></footer>
    </form>
  </dialog>;
}

function SpaceEditor({ space, close, save, needsAuthorization, verify }: { space?: Space; close: () => void; save: (change: Action) => Promise<void>; needsAuthorization: boolean; verify: () => void }) {
  const [protectedSpace, setProtected] = useState(space?.protected ?? false);
  return <FormDialog title={space ? '编辑空间' : '新建空间'} submitLabel="保存空间" close={close} submit={async form => {
    const name = String(new FormData(form).get('name') ?? '');
    await save({ type: 'save_space', id: space?.id, name, protected: protectedSpace });
  }}>
    <label>空间名称<input name="name" required maxLength={32} defaultValue={space?.name} autoFocus placeholder="例如，个人或工作"/></label>
    <label className="vault-checkbox"><input type="checkbox" checked={protectedSpace}
      onChange={event => !event.target.checked && space?.protected && needsAuthorization ? verify() : setProtected(event.target.checked)}/>启用主密码二次验证</label>
    <p className="muted">受保护空间需再次验证主密码，也不会参与 Chrome 填充。</p>
  </FormDialog>;
}

function Editor({ entry, spaces, current, close, save }: { entry?: Entry; spaces: Space[]; current: string; close: () => void; save: (draft: Draft) => Promise<void> }) {
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  return <FormDialog title={entry ? '编辑记录' : '新建记录'} submitLabel="保存记录" close={close} submit={async form => {
    const values = new FormData(form);
    await save({ id: entry?.id, title: String(values.get('title')), url: String(values.get('url')),
      username: String(values.get('username')), notes: String(values.get('notes')), space: String(values.get('space')), password });
  }}>
    <label>空间<select name="space" defaultValue={entry?.space ?? current}>{spaces.map(space =>
      <option key={space.id} value={space.id} disabled={space.locked}>{space.name}{space.locked ? '（已锁定）' : ''}</option>)}</select></label>
    <label>名称<input name="title" defaultValue={entry?.title} required maxLength={100} autoFocus/></label>
    <label>登录网址<input name="url" defaultValue={entry?.url} maxLength={2048} placeholder="https://example.com/login"/></label>
    <label>用户名<input name="username" defaultValue={entry?.username} required maxLength={320}/></label>
    <label>密码<span className="password-line"><input type={visible ? 'text' : 'password'} value={password}
      onChange={event => setPassword(event.target.value)} required={!entry} autoComplete="off" maxLength={4096} placeholder={entry ? '留空保留原密码' : undefined}/>
      <Icon label={visible ? '隐藏密码' : '显示密码'} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={16}/> : <Eye size={16}/>}</Icon></span></label>
    <div className="generator"><button className="secondary" type="button" onClick={() => setPassword(generatePassword())}><WandSparkles size={15}/>生成强密码</button>
      {password && <Strength level={passwordStrength(password)}/>}</div>
    <label>备注<textarea name="notes" rows={3} maxLength={10000} defaultValue={entry?.notes}/></label>
  </FormDialog>;
}
