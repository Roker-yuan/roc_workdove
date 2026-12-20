import { listNavigation } from './listNavigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { lazy, Suspense } from 'react';
import { Modal } from './Workspace';
import {
  Columns2,
  Pin,
  Download,
  Heading1,
  Bold,
  Italic,
  Strikethrough,
  List,
  ListChecks,
  Quote,
  CodeXml,
  Maximize2,
  Minimize2,
  PenLine,
  Eye,
  EyeOff,
  FileText,
  LockKeyhole,
  NotebookPen,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import './quick-notes.css';

const NotePreview = lazy(() => import('./NotePreview'));

type Note = { id: string; title: string; body: string; sensitive: boolean; updated: number };
type Preview = Omit<Note, 'body'> & { body: string | null };
const untitled = '未命名随手记';
const dateFormat = new Intl.DateTimeFormat('zh-CN');

function preview(note: Note): Preview {
  return { ...note, body: note.sensitive ? null : note.body };
}

export function QuickNotes({
  active,
  lock,
  request,
  handled,
}: {
  request: string;
  handled: () => void;
  active: boolean;
  lock: () => void;
}) {
  const [split, divide] = useState(false),
    [undo, setUndo] = useState(''),
    [bin, showBin] = useState(false),
    [purge, confirmPurge] = useState(''),
    [exporting, confirmExport] = useState(false);
  const [pinned, pin] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('roc:pinned-notes') || '[]');
    } catch {
      return [];
    }
  });
  const [deleted, trash] = useState<{ title: string; id: string; deleted: number }[]>([]);
  function manage(id: string, type: 'restore' | 'purge') {
    void run(async () => {
      await invoke('change_quick_note', { change: { type, id } });
      setNotes(await invoke<Preview[]>('list_quick_notes'));
      trash((prev) => prev.filter((n) => n.id !== id));
      confirmPurge('');
      if (id === undo) setUndo('');
      if (type === 'restore') {
        showBin(false);
        setSearch('');
      }
    });
  }
  const [focus, setFocus] = useState(false);
  const [rendered, setRendered] = useState(false);
  const [notes, setNotes] = useState<Preview[]>();
  const [selected, setSelected] = useState<string>();
  const [draft, setDraft] = useState<Note>();
  const [saved, setSaved] = useState<Note>();
  const [concealed, setConcealed] = useState(false);
  useEffect(() => {
    const hide = () => setConcealed(true);
    if (!active) hide();
    window.addEventListener('blur', hide);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('blur', hide);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [active]);
  const visible = draft && !(draft.sensitive && (concealed || !active));
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const operation = useRef(false);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const bodyField = useRef<HTMLTextAreaElement>(null);
  const focusNewNote = useRef(false);
  const current = notes?.find((note) => note.id === selected);
  const dirty = Boolean(
    draft && saved && (draft.title !== saved.title || draft.body !== saved.body || draft.sensitive !== saved.sensitive),
  );

  const run = useCallback(async (action: () => Promise<void>) => {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (reason) {
      setError(typeof reason === 'string' ? reason : '操作失败，请重试。');
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }, []);

  const load = useCallback(
    () =>
      run(async () => {
        setNotes(await invoke<Preview[]>('list_quick_notes'));
      }),
    [run],
  );

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (confirmDelete) deleteDialog.current?.showModal();
  }, [confirmDelete]);
  useEffect(() => {
    if (active && selected && focusNewNote.current) {
      focusNewNote.current = false;
      bodyField.current?.focus();
    }
  }, [active, selected]);

  function select(note: Preview) {
    setConcealed(!document.hasFocus());
    setRendered(false);
    setSelected(note.id);
    setError('');
    const visible = note.body === null ? undefined : { ...note, body: note.body };
    setDraft(visible);
    setSaved(visible);
  }

  const save = useCallback(
    (note: Note) =>
      run(async () => {
        const result = await invoke<Note>('change_quick_note', { change: { ...note, type: 'save' } });
        setNotes((previous) => previous?.map((item) => (item.id === result.id ? preview(result) : item)));
        setSaved(result);
      }),
    [run],
  );

  useEffect(() => {
    if (!draft || !dirty || busy || error) return;
    const timer = window.setTimeout(() => {
      void save(draft);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [draft, dirty, busy, error, save]);

  function create(body = '') {
    void run(async () => {
      const note = await invoke<Note>('change_quick_note', {
        change: { type: 'save', id: null, title: body ? '截图识别' : '', body, sensitive: false },
      });
      setNotes((previous) => [preview(note), ...(previous ?? [])]);
      setSearch('');
      focusNewNote.current = true;
      select(note);
    });
  }

  function reveal(id: string) {
    void run(async () => {
      const note = await invoke<Note>('reveal_quick_note', { id });
      select(note);
    });
  }

  function remove(id: string) {
    void run(async () => {
      await invoke('change_quick_note', { change: { type: 'delete', id } });
      setUndo(id);
      setNotes((previous) => previous?.filter((note) => note.id !== id));
      setSelected(undefined);
      setDraft(undefined);
      setSaved(undefined);
      setConfirmDelete(false);
    });
  }

  function edit(change: Partial<Pick<Note, 'title' | 'body' | 'sensitive'>>) {
    setError('');
    if (!draft) return;
    if (change.sensitive) setConcealed(false);
    const next = { ...draft, ...change };
    setDraft(next);
    void invoke('stage_quick_note', { note: next }).catch(() => setError('暂存失败，请点击保存。'));
  }

  const query = search.trim().toLocaleLowerCase();
  const matches = notes
    ?.filter(
      (note) =>
        (note.title.trim() || untitled).toLocaleLowerCase().includes(query) ||
        note.body?.toLocaleLowerCase().includes(query),
    )
    .sort((a, b) => Number(pinned.includes(b.id)) - Number(pinned.includes(a.id)) || b.updated - a.updated);
  const changing = busy || dirty;

  useEffect(() => {
    if (!active || !request || !notes || changing || operation.current) return;
    handled();
    if (request === 'newnote') create();
    else if (request.startsWith('ocr:')) create(request.slice(4));
    else {
      const note = notes.find((n) => n.id === request.slice(5));
      if (note) select(note);
    }
  }, [active, request, notes, changing]);
  function format(prefix: string, end: string) {
    const el = bodyField.current;
    if (!el || !draft) return;
    const a = el.selectionStart,
      b = el.selectionEnd;
    const start = end ? a : el.value.lastIndexOf('\n', a - 1) + 1;
    const content = el.value.slice(start, b) || '文本';
    const body = el.value.slice(0, start) + prefix + content + end + el.value.slice(b);
    if (body.length > 50000) {
      setError('正文最多 50,000 个字符。');
      return;
    }
    edit({ body });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length + content.length);
    });
  }
  return (
    <>
      <header className="v-row v-title" hidden={!active}>
        <h1>随手记</h1>
        {undo && (
          <button disabled={changing} className="icon" onClick={() => manage(undo, 'restore')}>
            撤销删除
          </button>
        )}
        <button
          className="icon"
          disabled={changing}
          onClick={() =>
            run(async () => {
              trash(await invoke('note_trash'));
              confirmPurge('');
              showBin(true);
            })
          }
        >
          <Trash2 size={15} />
          回收站
        </button>
        <button className="secondary v-end" onClick={() => setFocus(!focus)}>
          {focus ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          {focus ? '退出专注' : '专注模式'}
        </button>
        <button className="primary" disabled={!notes || changing} onClick={()=>create()}>
          <Plus size={16} />
          新建随手记
        </button>
      </header>
      <section className={'quick-notes' + (focus ? ' v-focus' : '')} hidden={!active} aria-label="随手记">
        <aside className="quick-note-index">
          <label className="quick-note-search">
            <Search size={17} aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索随手记"
              placeholder="搜索随手记"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <div className="quick-note-list" onKeyDown={listNavigation} aria-label="随手记列表">
            {matches?.map((note) => (
              <button
                type="button"
                className="quick-note-row"
                key={note.id}
                aria-pressed={note.id === selected}
                disabled={changing && note.id !== selected}
                onClick={() => {
                  if (note.id !== selected) select(note);
                }}
              >
                {pinned.includes(note.id) ? (
                  <Pin size={16} />
                ) : note.sensitive ? (
                  <ShieldCheck size={18} />
                ) : (
                  <FileText size={18} />
                )}
                <span>
                  <strong>{note.title.trim() || untitled}</strong>
                  <small>
                    {dateFormat.format(note.updated * 1000)}
                    {note.sensitive ? ' · 敏感' : ''}
                  </small>
                </span>
              </button>
            ))}
            {matches?.length === 0 && <p className="muted">{query ? '没有匹配的随手记。' : '还没有随手记。'}</p>}
            {!notes && !error && (
              <p className="muted" role="status">
                正在读取随手记…
              </p>
            )}
          </div>
          <button type="button" className="icon quick-note-lock" disabled={changing} onClick={lock}>
            <LockKeyhole size={16} />
            锁定保险库
          </button>
        </aside>
        <div className="quick-note-detail">
          {current ? (
            <>
              <div className="quick-note-actions">
                {visible ? (
                  <div className="v-format v-row">
                    {!rendered &&
                      (
                        [
                          ['标题', Heading1, '## ', ''],
                          ['加粗', Bold, '**', '**'],
                          ['斜体', Italic, '*', '*'],
                          ['删除线', Strikethrough, '~~', '~~'],
                          ['列表', List, '- ', ''],
                          ['任务', ListChecks, '- [ ] ', ''],
                          ['引用', Quote, '> ', ''],
                          ['代码', CodeXml, '`', '`'],
                        ] as const
                      ).map(([label, Icon, start, end]) => (
                        <button
                          key={label}
                          className="icon"
                          title={label}
                          aria-label={label}
                          onClick={() => format(start, end)}
                        >
                          <Icon size={15} />
                        </button>
                      ))}
                    <button
                      className="icon"
                      onClick={() => {
                        divide(false);
                        setRendered(!rendered);
                      }}
                    >
                      {rendered ? <PenLine size={16} /> : <Eye size={16} />}
                      {rendered ? '编辑' : '预览'}
                    </button>
                  </div>
                ) : (
                  <span className="quick-note-kind">
                    {(draft?.sensitive ?? current.sensitive) ? '敏感随手记' : '普通随手记'}
                  </span>
                )}
                <div className="actions">
                  <button
                    className="icon"
                    title="置顶随手记"
                    aria-pressed={pinned.includes(current.id)}
                    onClick={() => {
                      const ids = pinned.includes(current.id)
                        ? pinned.filter((x) => x !== current.id)
                        : [current.id, ...pinned];
                      pin(ids);
                      try {
                        localStorage.setItem('roc:pinned-notes', JSON.stringify(ids));
                      } catch {
                        setError('无法保存置顶设置');
                      }
                    }}
                  >
                    <Pin size={16} />
                  </button>
                  {visible && (
                    <>
                      <button
                        className="icon"
                        title="双栏预览"
                        aria-pressed={split}
                        onClick={() => {
                          divide(!split);
                          setRendered(false);
                        }}
                      >
                        <Columns2 size={16} />
                      </button>
                      <button
                        className="icon"
                        title="导出 Markdown"
                        disabled={changing}
                        onClick={() => confirmExport(true)}
                      >
                        <Download size={16} />
                      </button>
                    </>
                  )}
                  {visible && (
                    <button
                      type="button"
                      className="icon"
                      disabled={busy}
                      onClick={() => edit({ sensitive: !draft.sensitive })}
                    >
                      <ShieldCheck size={17} />
                      {draft.sensitive ? '取消敏感标记' : '标记为敏感'}
                    </button>
                  )}
                  {visible && draft.sensitive && (
                    <button
                      type="button"
                      className="icon"
                      aria-label="隐藏敏感内容"
                      title="隐藏敏感内容"
                      onClick={() => setConcealed(true)}
                    >
                      <EyeOff size={17} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon"
                    aria-label="删除随手记"
                    title="删除随手记"
                    disabled={changing}
                    onClick={() => setConfirmDelete(true)}
                  >
                    <Trash2 size={18} />
                  </button>
                </div>
              </div>
              {visible ? (
                <>
                  <input
                    className="quick-note-title"
                    aria-label="随手记标题"
                    placeholder={untitled}
                    maxLength={120}
                    value={draft.title}
                    onChange={(event) => edit({ title: event.target.value })}
                  />
                  <div className={split ? 'six-split dual' : 'six-split'}>
                    {rendered ? (
                      <div className="v-markdown">
                        <Suspense fallback="正在排版…">
                          <NotePreview body={draft.body} change={(body) => edit({ body })} />
                        </Suspense>
                      </div>
                    ) : (
                      <textarea
                        ref={bodyField}
                        className="quick-note-body"
                        aria-label="随手记正文"
                        placeholder="记下此刻想到的事…"
                        spellCheck={false}
                        maxLength={50_000}
                        value={draft.body}
                        onChange={(event) => edit({ body: event.target.value })}
                        onKeyDown={(event) => {
                          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                            event.preventDefault();
                            if (dirty) void save(draft);
                          }
                        }}
                      />
                    )}
                    {split && (
                      <div className="v-markdown">
                        <Suspense fallback="排版中…">
                          <NotePreview body={draft.body} change={(body) => edit({ body })} />
                        </Suspense>
                      </div>
                    )}
                  </div>
                  <footer>
                    <small>Markdown · {draft.body.length} 字</small>
                    <span className="muted" role="status">
                      {dirty ? (busy ? '正在保存…' : '有未保存的改动') : '已在本地加密保存'}
                    </span>
                    {dirty && (
                      <button
                        className="secondary compact"
                        type="button"
                        disabled={busy}
                        onClick={() => void save(draft)}
                      >
                        保存
                      </button>
                    )}
                  </footer>
                </>
              ) : (
                <>
                  <h2 className="quick-note-title">{current.title.trim() || untitled}</h2>
                  <div className="quick-note-empty">
                    <ShieldCheck size={28} aria-hidden="true" />
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => (draft ? setConcealed(false) : reveal(current.id))}
                    >
                      <Eye size={17} />
                      显示敏感内容
                    </button>
                  </div>
                </>
              )}
            </>
          ) : (
            <div className="quick-note-empty">
              <NotebookPen size={30} aria-hidden="true" />
              <p>{notes?.length ? '选择一条随手记' : '把想记的事留在这里'}</p>
              {notes?.length === 0 && (
                <button type="button" className="secondary" disabled={busy} onClick={()=>create()}>
                  <Plus size={16} />
                  新建随手记
                </button>
              )}
              {!notes && error && (
                <button type="button" className="secondary" onClick={() => void load()}>
                  重试
                </button>
              )}
            </div>
          )}
          {error && !confirmDelete && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </div>
        {active && bin && (
          <Modal title="随手记回收站 · 保留 30 天" close={() => showBin(false)}>
            {!deleted.length && <p className="muted">暂无已删除的随手记</p>}
            {deleted.map((n) => (
              <div className="v-row six-trash" key={n.id}>
                <span>
                  {n.title || untitled}
                  <small>{dateFormat.format(n.deleted * 1000)}</small>
                </span>
                <button className="secondary v-end" disabled={changing} onClick={() => manage(n.id, 'restore')}>
                  恢复
                </button>
                <button
                  className="danger"
                  disabled={changing}
                  onClick={() => (purge === n.id ? manage(n.id, 'purge') : confirmPurge(n.id))}
                >
                  {purge === n.id ? '确认删除' : '彻底删除'}
                </button>
              </div>
            ))}
            {error && <p>{error}</p>}
          </Modal>
        )}
        {active && exporting && current && (
          <Modal title="导出 Markdown" close={() => confirmExport(false)}>
            <p>导出的 .md 文件包含未加密的标题和正文，请妥善保管。</p>
            <button
              className="primary"
              onClick={() => {
                confirmExport(false);
                void run(async () => {
                  await invoke('export_markdown', { id: current.id });
                });
              }}
            >
              选择保存位置
            </button>
          </Modal>
        )}
        {confirmDelete && current && (
          <dialog
            ref={deleteDialog}
            aria-labelledby="delete-quick-note"
            onCancel={(event) => {
              event.preventDefault();
              if (!busy) setConfirmDelete(false);
            }}
          >
            <h2 id="delete-quick-note">删除随手记</h2>
            <p className="muted">「{current.title.trim() || untitled}」将移入加密回收站，保留 30 天。</p>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="actions">
              <button type="button" className="secondary" disabled={busy} onClick={() => setConfirmDelete(false)}>
                取消
              </button>
              <button type="button" className="danger" disabled={busy} onClick={() => remove(current.id)}>
                删除
              </button>
            </div>
          </dialog>
        )}
      </section>
    </>
  );
}
