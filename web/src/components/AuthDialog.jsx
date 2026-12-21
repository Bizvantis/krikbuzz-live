import { useEffect, useRef, useState } from 'react';
import { api, session } from '../lib/api.js';

export function AuthDialog({ open, onClose, onAuthed }) {
  const ref = useRef(null);
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = mode === 'signup' ? form : { email: form.email, password: form.password };
      const r = await api(`/api/auth/${mode}`, { method: 'POST', body });
      session.set(r.token, r.user);
      onAuthed(r.user);
      setForm({ name: '', email: '', password: '' });
    } catch (err) {
      setError(err.body?.issues?.join('; ') || err.message);
    } finally {
      setBusy(false);
    }
  }

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <dialog ref={ref} className="modal" onClose={onClose} aria-labelledby="auth-title">
      <form className="modal-body" onSubmit={submit}>
        <div className="modal-head">
          <h2 id="auth-title">{mode === 'login' ? 'Welcome back' : 'Join the stands'}</h2>
          <button type="button" className="btn icon ghost" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="seg" role="group" aria-label="Login or sign up">
          <button type="button" aria-pressed={mode === 'login'} onClick={() => setMode('login')}>
            Log in
          </button>
          <button type="button" aria-pressed={mode === 'signup'} onClick={() => setMode('signup')}>
            Sign up
          </button>
        </div>
        {mode === 'signup' && (
          <div className="field">
            <label htmlFor="name">Display name</label>
            <input id="name" className="input" required maxLength={40} value={form.name} onChange={set('name')} autoComplete="nickname" />
          </div>
        )}
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" type="email" className="input" required value={form.email} onChange={set('email')} autoComplete="email" />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            className="input"
            required
            minLength={mode === 'signup' ? 8 : 1}
            value={form.password}
            onChange={set('password')}
            autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
            aria-describedby={mode === 'signup' ? 'pw-hint' : undefined}
          />
          {mode === 'signup' && (
            <span id="pw-hint" className="faint" style={{ fontSize: 12 }}>
              At least 8 characters.
            </span>
          )}
        </div>
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary" style={{ width: '100%' }} disabled={busy}>
          {busy ? 'Please wait...' : mode === 'login' ? 'Log in' : 'Create account'}
        </button>
        <p className="faint" style={{ fontSize: 12, marginBottom: 0 }}>
          Test logins are listed in the project README.
        </p>
      </form>
    </dialog>
  );
}
