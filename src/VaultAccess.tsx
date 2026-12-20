import { useRef, useState, type FormEvent } from 'react';
import { ArrowRight, Eye, EyeOff, LockKeyhole, ShieldCheck } from 'lucide-react';
import './vault-access.css';

type Mode = 'master' | 'pin' | 'setup' | 'disable';

function Digits({ name, label, busy, quick = false }: {
  name: string; label: string; busy: boolean; quick?: boolean;
}) {
  const [length, setLength] = useState(0);
  return <label className="vault-digits">
    {label}
    <span className="vault-slots">
      <input type="password" inputMode="numeric" name={name} autoComplete="off"
        required pattern="[0-9]{6}" readOnly={busy} autoFocus={quick}
        onChange={event => {
          const input = event.currentTarget;
          input.value = input.value.replace(/[^0-9]/g, '').slice(0, 6);
          setLength(input.value.length);
          if (quick && input.value.length === 6) input.form?.requestSubmit();
        }}/>
      {Array.from({ length: 6 }, (_, i) =>
        <span key={i} aria-hidden="true" className={i === length ? 'active' : ''}>{i < length ? '●' : ''}</span>)}
    </span>
  </label>;
}

export function VaultAccess({ exists, pinEnabled, unlock, purpose = 'accounts' }: {
  exists: boolean;
  pinEnabled: boolean;
  purpose?: 'accounts' | 'notes';
  unlock: (password: string, confirmation: string, mode: Mode, pin: string, repeat: string) => Promise<void>;
}) {
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const master = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<Mode>(exists && pinEnabled ? 'pin' : 'master');
  const [revision, resetInputs] = useState(0);
  const quick = mode === 'pin';
  const setup = mode === 'setup';
  const heading = setup ? (pinEnabled ? '修改数字码' : '设置数字码')
    : mode === 'disable' ? '关闭数字码' : exists ? '解锁保险库' : '创建保险库';
  function change(next: Mode) {
    setMode(next);
    setError('');
    setVisible(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get('master') ?? '');
    const confirmation = String(fields.get('confirmation') ?? '');
    setError('');
    setBusy(true);
    setVisible(false);
    form.reset();
    try {
      await unlock(password, confirmation, mode, String(fields.get('pin') ?? ''), String(fields.get('repeat') ?? ''));
    } catch (reason) {
      setError(typeof reason === 'string' ? reason : '无法访问保险库，请重试。');
      if (quick && typeof reason === 'string' && reason.includes('请使用主密码')) setMode('master');
      resetInputs(value => value + 1);
      requestAnimationFrame(() => master.current?.focus());
    } finally {
      setBusy(false);
    }
  }

  return <section className="vault-access" aria-labelledby="vault-access-title">
    <div className="vault-access-mark" aria-hidden="true"><LockKeyhole size={29} strokeWidth={1.6}/></div>
    <header className="vault-access-heading">
      <h1 id="vault-access-title">{heading}</h1>
      <p className="muted" id="vault-access-description">{quick ? '输入 6 位数字码，解锁随手记和账号。'
        : setup ? '验证主密码后，可在本机用 6 位数字解锁随手记和账号。请保留主密码用于恢复备份。'
        : mode === 'disable' ? '验证主密码后，本机将恢复为主密码解锁。'
        : exists
        ? `输入主密码，继续访问已保存的${purpose === 'notes' ? '随手记' : '账号'}。`
        : '设置至少 6 个字符的主密码，丢失后无法找回。'}</p>
    </header>
    <form key={mode} className="vault-access-form" aria-describedby="vault-access-description" aria-busy={busy} onSubmit={submit}>
      {!quick && <div className="vault-access-field">
        <label htmlFor="vault-master">主密码</label>
        <div className="vault-password-input">
          <input ref={master} id="vault-master" name="master" type={visible ? 'text' : 'password'}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'vault-access-error' : undefined}
            autoComplete="off"
            required maxLength={1024} readOnly={busy} spellCheck={false} autoCapitalize="none"/>
          <button type="button" className="icon" aria-label={visible ? '隐藏主密码' : '显示主密码'}
            disabled={busy} onClick={() => setVisible(value => !value)}>
            {visible ? <EyeOff size={18}/> : <Eye size={18}/>}
          </button>
        </div>
      </div>}
      {(quick || setup) && <Digits key={revision} name="pin" label={quick ? '6 位数字码' : '新数字码'} busy={busy} quick={quick}/>}
      {setup && <Digits key={'repeat' + revision} name="repeat" label="确认数字码" busy={busy}/>}
      {!exists && <div className="vault-access-field">
        <label htmlFor="vault-confirmation">确认主密码</label>
        <input id="vault-confirmation" name="confirmation" autoComplete="off"
          required maxLength={1024} type="password" readOnly={busy}/>
      </div>}
      {error && <p className="vault-access-error" id="vault-access-error" role="alert">{error}</p>}
      {quick ? <p className="vault-digit-hint" role="status">{busy ? '正在解锁…' : '输满 6 位自动解锁'}</p> : <button type="submit" className="primary vault-access-submit" disabled={busy}>
        {busy ? (exists ? '正在解锁…' : '正在创建…') : setup ? '保存并解锁' : mode === 'disable' ? '关闭并解锁' : (exists ? '解锁' : '创建并解锁')}
        {!busy && <ArrowRight size={16} aria-hidden="true"/>}
      </button>}
      {exists && <div className="vault-mode-actions">
        {mode !== 'master' && <button type="button" disabled={busy} onClick={() => change('master')}>使用主密码解锁</button>}
        {pinEnabled && !quick && <button type="button" disabled={busy} onClick={() => change('pin')}>使用数字码</button>}
        {mode === 'master' && <button type="button" disabled={busy} onClick={() => change('setup')}>{pinEnabled ? '修改数字码' : '设置 6 位数字码'}</button>}
        {mode === 'master' && pinEnabled && <button type="button" disabled={busy} onClick={() => change('disable')}>关闭数字码</button>}
      </div>}
    </form>
    <footer className="vault-access-footer"><ShieldCheck size={15} aria-hidden="true"/>{purpose === 'notes' ? '随手记加密保存在本机' : '账号数据加密保存在本机'}</footer>
  </section>;
}
