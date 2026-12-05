import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Bookmark, ChevronRight, Clipboard, Copy, LockKeyhole, Pin, Trash2, X } from 'lucide-react';
import './pins.css';

type Note = { id: string; text: string; pinned_at: number; fields: { label: string; value: string }[] };
type Favorite = { id: string; title: string };
export type PinBoard = { notes: Note[]; favorites: Favorite[]; activeCount: number; unlocked: boolean };
export const emptyPinBoard: PinBoard = { notes: [], favorites: [], activeCount: 0, unlocked: false };

const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });
const unknownError = (reason: unknown) => typeof reason === 'string' ? reason : '操作失败，请重试。';
const preview = (text: string) => text.trim().split(/\r?\n/, 1)[0].slice(0, 160);

function usePinActions() {
  const [notice, setNotice] = useState('');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  function notify(text: string) {
    window.clearTimeout(timer.current);
    setNotice(text);
    timer.current = window.setTimeout(() => setNotice(''), 3600);
  }
  async function run(name: string, args?: Record<string, unknown>, success = '') {
    try {
      await invoke(name, args);
      if (success) notify(success);
      return true;
    } catch (reason) {
      notify(unknownError(reason));
      return false;
    }
  }
  const copy = (note: Note, field?: number) => run('copy_pin', { id: note.id, field }, field === undefined ? '已复制原文' : '已复制此项');
  return { notice, run, copy };
}

function TitleForm({ save, close }: { save: (title: string) => Promise<boolean>; close: () => void }) {
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    if (await save(title.trim())) close();
    else setBusy(false);
  }
  return <form className="pin-title-form" onSubmit={submit} onKeyDown={event => {
    if (event.key === 'Escape' && !busy) { event.preventDefault(); close(); }
  }}>
    <label>收藏标题<input autoFocus required maxLength={100} value={title} autoComplete="off"
      placeholder="例如，测试区密码" onChange={event => setTitle(event.target.value)}/></label>
    <div className="actions">
      <button className="primary compact" disabled={!title.trim() || busy}>保存收藏</button>
      <button className="secondary compact" type="button" disabled={busy} onClick={close}>取消</button>
    </div>
  </form>;
}

function NoteFields({ note, copy }: { note: Note; copy: (field: number) => void }) {
  return <div className="pin-fields">{note.fields.map((field, index) => <button className="field" key={index} onClick={() => copy(index)}>
    <span>{field.label || index + 1}</span><b>{field.value}</b><Copy size={14}/>
  </button>)}</div>;
}

function UnlockFavorites({ open }: { open: () => void }) {
  return <div className="pin-empty">
    <LockKeyhole size={21}/><p>解锁账号保险库后即可使用收藏。</p>
    <button className="secondary compact" onClick={open}>打开账号保险库</button>
  </div>;
}

export function PinWorkspace({ board, autoPin, toggleAutoPin, shortcut, openVault }: {
  board: PinBoard; autoPin: boolean; toggleAutoPin: (enabled: boolean) => void; shortcut: ReactNode; openVault: () => void;
}) {
  const { notice, run, copy } = usePinActions();
  const [selectedId, select] = useState<string>();
  const [favoriteId, editFavorite] = useState<string>();
  const selected = board.notes.find(note => note.id === selectedId) ?? board.notes[0];

  return <section className="pin-workspace" aria-label="置顶便笺工作区">
    <header className="pin-toolbar">
      <div className="actions">
        <button className="primary" onClick={() => void run('pin_clipboard')}><Pin size={16}/>置顶剪贴板</button>
        <button className="secondary" onClick={() => void run('open_pins')}>显示便笺</button>
        {shortcut}
      </div>
      <label className="pin-auto">复制后自动置顶<input type="checkbox" className="switch" checked={autoPin}
        onChange={event => toggleAutoPin(event.target.checked)}/></label>
    </header>
    <div className="pin-workspace-body">
      <section className="pin-recent" aria-label="近期置顶">
        <header><h2>近期置顶</h2><span>{board.notes.length} 条</span></header>
        <div className="pin-recent-list">
          {board.notes.length === 0 ? <p className="pin-list-empty">置顶剪贴板后，内容会出现在这里。</p>
            : board.notes.map(note => <button key={note.id} className="pin-recent-row" aria-pressed={note.id === selected?.id}
              onClick={() => { select(note.id); editFavorite(undefined); }}>
              <span className="pin-recent-icon"><Clipboard size={16}/></span>
              <span><strong>{preview(note.text)}</strong><small>{time.format(note.pinned_at * 1000)} · {note.fields.length} 项</small></span>
              <ChevronRight size={16}/>
            </button>)}
        </div>
        <footer>保留本次运行中最近 30 条</footer>
      </section>
      {selected ? <section className="pin-detail" aria-label="便笺内容">
        <header><h2>便笺内容</h2><div className="actions">
          <button className="secondary" onClick={() => void run('repin', { id: selected.id })}><Pin size={15}/>再次置顶</button>
          <button className="secondary" onClick={() => void copy(selected)}><Copy size={15}/>复制原文</button>
          <button className="secondary" onClick={() => editFavorite(favoriteId === selected.id ? undefined : selected.id)}><Bookmark size={15}/>收藏</button>
        </div></header>
        {favoriteId === selected.id && (board.unlocked
          ? <TitleForm key={selected.id} close={() => editFavorite(undefined)}
            save={title => run('save_pin_favorite', { id: selected.id, title }, '已收藏')}/>
          : <UnlockFavorites open={openVault}/>)}
        <NoteFields note={selected} copy={index => void copy(selected, index)}/>
        {selected.fields.length === 0 && <div className="pin-raw">{selected.text}</div>}
      </section> : <section className="pin-detail pin-empty">
        <Clipboard size={27}/><h2>暂无便笺</h2><p>从近期列表选择一条便笺，即可查看和复制内容。</p>
      </section>}
    </div>
    {notice && <output className="vault-notice" role="status">{notice}</output>}
  </section>;
}

export function FloatingNotes({ board, lastPin }: { board: PinBoard; lastPin: number }) {
  const [tab, selectTab] = useState<'pins' | 'favorites'>('pins');
  const [editing, setEditing] = useState<string>();
  const [confirmRemove, setConfirmRemove] = useState<string>();
  const { notice, run, copy } = usePinActions();
  useEffect(() => {
    if (editing && (!board.unlocked || !board.notes.some(note => note.id === editing))) {
      setEditing(undefined);
      if (board.unlocked) void invoke('edit_pin_title', { editing: false }).catch(() => {});
    }
  }, [board.unlocked, board.notes, editing]);
  useEffect(() => {
    selectTab('pins');
  }, [lastPin]);

  function stopEditing() {
    if (!editing) return;
    setEditing(undefined);
    if (board.unlocked) void run('edit_pin_title', { editing: false });
  }

  async function favorite(id: string) {
    if (!board.unlocked) { selectTab('favorites'); return; }
    if (await run('edit_pin_title', { editing: true })) setEditing(id);
  }

  function chooseTab(next: typeof tab) {
    stopEditing();
    setConfirmRemove(undefined);
    selectTab(next);
  }

  return <div className="floating">
    <header onMouseDown={event => {
      if (event.button === 0 && !(event.target instanceof Element && event.target.closest('button'))) {
        void run('drag_pins');
      }
    }}><span><Pin size={15}/>置顶便笺</span>
      <button className="icon" onClick={() => { stopEditing(); void run('hide_pins'); }} aria-label="隐藏便笺"><X size={18}/></button>
    </header>
    <nav className="floating-tabs" aria-label="便笺分类">
      <button aria-pressed={tab === 'pins'} onClick={() => chooseTab('pins')}><Pin size={14}/>置顶</button>
      <button aria-pressed={tab === 'favorites'} onClick={() => chooseTab('favorites')}><Bookmark size={14}/>收藏</button>
    </nav>
    <main>
      {tab === 'pins' && (board.notes.length ? board.notes.map((note, index) => <section className="note" key={note.id}>
        <div className="note-bar"><span>便笺 {board.activeCount - index} · {note.fields.length} 项</span>
          <button className="secondary compact" onClick={() => void copy(note)}>复制原文</button>
          <button className="icon" onClick={() => void favorite(note.id)} aria-label="收藏此便笺" title="收藏"><Bookmark size={16}/></button>
          <button className="icon" aria-label="移除此便笺" onClick={() => { if (editing === note.id) stopEditing(); void run('remove_pin', { id: note.id }); }}><X size={15}/></button>
        </div>
        {editing === note.id && board.unlocked && <TitleForm key={note.id} close={stopEditing}
          save={async title => {
            const saved = await run('save_pin_favorite', { id: note.id, title }, '已收藏');
            if (saved) selectTab('favorites');
            return saved;
          }}/>}
        <NoteFields note={note} copy={index => void copy(note, index)}/>
        {note.fields.length === 0 && <div className="pin-raw">{note.text}</div>}
      </section>) : <div className="pin-empty"><Pin size={21}/><p>暂无置顶便笺</p></div>)}
      {tab === 'favorites' && (!board.unlocked ? <UnlockFavorites open={() => void run('open_pin_vault')}/>
        : board.favorites.length ? <ul className="favorite-list">{board.favorites.map(item => <li key={item.id}>
          <Bookmark size={16}/><span className="favorite-title" title={item.title}>{item.title}</span>
          {confirmRemove === item.id ? <>
            <button className="danger compact" onClick={async () => { if (await run('remove_pin_favorite', { id: item.id }, '已移除收藏')) setConfirmRemove(undefined); }}>移除</button>
            <button className="icon" aria-label="取消移除" onClick={() => setConfirmRemove(undefined)}><X size={15}/></button>
          </> : <>
            <button className="secondary compact" onClick={() => void run('copy_pin_favorite', { id: item.id }, '已复制收藏内容')}><Copy size={14}/>复制</button>
            <button className="icon" aria-label="移除收藏" onClick={() => setConfirmRemove(item.id)}><Trash2 size={14}/></button>
          </>}
        </li>)}</ul> : <div className="pin-empty"><Bookmark size={21}/><p>暂无收藏</p></div>)}
    </main>
    <footer role="status">{notice}</footer>
  </div>;
}
