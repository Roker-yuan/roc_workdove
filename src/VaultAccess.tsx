import { useRef, useState, type FormEvent } from 'react';
import { ArrowRight, Eye, EyeOff, LockKeyhole, ShieldCheck } from 'lucide-react';
import './vault-access.css';

export function VaultAccess({ exists, unlock, purpose = 'accounts' }: {
  exists: boolean;
  purpose?: 'accounts' | 'notes';
  unlock: (password: string, confirmation: string) => Promise<void>;
}) {
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const master = useRef<HTMLInputElement>(null);
  const heading = exists ? '解锁保险库' : '创建保险库';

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
      await unlock(password, confirmation);
    } catch (reason) {
      setError(typeof reason === 'string' ? reason : '无法访问保险库，请重试。');
      master.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  return <section className="vault-access" aria-labelledby="vault-access-title">
    <div className="vault-access-mark" aria-hidden="true"><LockKeyhole size={29} strokeWidth={1.6}/></div>
    <header className="vault-access-heading">
      <h1 id="vault-access-title">{heading}</h1>
      <p className="muted" id="vault-access-description">{exists
        ? `输入主密码，继续访问已保存的${purpose === 'notes' ? '随手记' : '账号'}。`
        : '设置至少 6 个字符的主密码，丢失后无法找回。'}</p>
    </header>
    <form className="vault-access-form" aria-describedby="vault-access-description" aria-busy={busy} onSubmit={submit}>
      <div className="vault-access-field">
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
      </div>
      {!exists && <div className="vault-access-field">
        <label htmlFor="vault-confirmation">确认主密码</label>
        <input id="vault-confirmation" name="confirmation" autoComplete="off"
          required maxLength={1024} type="password" readOnly={busy}/>
      </div>}
      {error && <p className="vault-access-error" id="vault-access-error" role="alert">{error}</p>}
      <button type="submit" className="primary vault-access-submit" disabled={busy}>
        {busy ? (exists ? '正在解锁…' : '正在创建…') : (exists ? '解锁' : '创建并解锁')}
        {!busy && <ArrowRight size={16} aria-hidden="true"/>}
      </button>
    </form>
    <footer className="vault-access-footer"><ShieldCheck size={15} aria-hidden="true"/>{purpose === 'notes' ? '随手记加密保存在本机' : '账号数据加密保存在本机'}</footer>
  </section>;
}
