import React, { useState } from 'react';
import { request } from '../lib/api.js';
import { Icon } from '../components/shared.jsx';

export default function AuthScreen({ onAuthenticated, initialMessage = '' }) {
  const [mode, setMode] = useState('login');
  const [accountType, setAccountType] = useState('student');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await request(`/auth/${mode === 'register' ? 'register' : 'login'}`, {
        method: 'POST',
        body: JSON.stringify({ ...(mode === 'register' ? { name } : {}), email, password }),
      });
      const expectedRoles = accountType === 'staff' ? ['admin', 'staff'] : ['student'];
      if (!expectedRoles.includes(result.user.role)) {
        throw new Error(`This account is registered for the ${result.user.role === 'admin' ? 'staff' : 'student'} portal. Choose the matching sign-in option.`);
      }
      onAuthenticated({ token: result.token, user: result.user });
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  function chooseAccountType(type) {
    setAccountType(type);
    if (type === 'staff') setMode('login');
    setError('');
  }

  return <div className="auth-page auth-workspace">
    <div className="auth-layout">
      <section className="auth-intro">
        <a className="brand auth-brand" href="#" onClick={(event) => event.preventDefault()}><span className="brand-mark"><span /></span><span>queuewise<span className="brand-period">.</span></span></a>
        <div className="eyebrow"><span className="eyebrow-dot" /> SIMPLE, CLEAR SERVICE</div>
        <h1>Spend less time waiting.</h1>
        <p>Manage your place in the queue, plan visits, and get updates from one calm, simple portal.</p>
        <ul className="auth-benefits">
          <li><span><Icon name="check" size={15} /></span> Keep tickets and appointments together</li>
          <li><span><Icon name="clock" size={15} /></span> Check your queue status at a glance</li>
          <li><span><Icon name="calendar" size={15} /></span> Find a better time for your visit</li>
        </ul>
        <div className="auth-intro-footer">A smoother visit starts here.</div>
      </section>
      <section className="auth-card">
        <div className="auth-card-heading">
          <div className="eyebrow"><span className="eyebrow-dot" /> STUDENT &amp; STAFF ACCESS</div>
          <h2>{mode === 'register' ? 'Create your account' : 'Welcome back'}</h2>
          <p className="auth-description">{mode === 'register' ? 'Create a student account to manage your visits.' : 'Choose your portal, then sign in to continue.'}</p>
        </div>
        <div className="auth-role-picker" aria-label="Choose your portal">
          <button type="button" className={`auth-role-option ${accountType === 'student' ? 'selected' : ''}`} aria-pressed={accountType === 'student'} onClick={() => chooseAccountType('student')}>
            <span className="auth-role-icon"><Icon name="users" /></span><span><strong>Student</strong><small>Tickets &amp; appointments</small></span>
          </button>
          <button type="button" className={`auth-role-option ${accountType === 'staff' ? 'selected' : ''}`} aria-pressed={accountType === 'staff'} onClick={() => chooseAccountType('staff')}>
            <span className="auth-role-icon"><Icon name="grid" /></span><span><strong>Staff</strong><small>Service operations</small></span>
          </button>
        </div>
        <form className="form-stack" onSubmit={submit}>
          {initialMessage && <p className="auth-admin-note" role="status">{initialMessage}</p>}
          {mode === 'register' && <label>Full name<input required maxLength={100} autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} /></label>}
          <label>Email address<input required type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          <label>Password<input required type="password" minLength={8} maxLength={128} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} value={password} onChange={(event) => setPassword(event.target.value)} /></label>
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button className="primary-button full-width" type="submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'register' ? 'Create student account' : `Sign in as ${accountType}`}</button>
        </form>
        {accountType === 'student'
          ? <p className="auth-switch">{mode === 'register' ? 'Already have an account?' : 'New to Queuewise?'} <button type="button" onClick={() => { setMode(mode === 'register' ? 'login' : 'register'); setError(''); }}>{mode === 'register' ? 'Sign in' : 'Create student account'}</button></p>
          : <p className="auth-admin-note">Staff accounts are provided by your administrator. Registration is for students.</p>}
      </section>
    </div>
  </div>;
}

