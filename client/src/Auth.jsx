import React, { useState } from 'react';
import { api } from './api.js';

export default function Auth({ onAuthenticated }) {
  const [mode, setMode] = useState('login');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirmation, setPasswordConfirmation] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const register = mode === 'register';

  const submit = async (event) => {
    event.preventDefault();
    setError('');
    if (register && password !== passwordConfirmation) {
      setError('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const body = register
        ? { username, email, password1: password, password2: passwordConfirmation }
        : { username, password };
      const response = await api(`/auth/${mode}`, { method: 'POST', body });
      onAuthenticated(response.user);
    } catch (e) {
      setError(e.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-shell">
      <section className="auth-card">
        <h1>Recruit Tracker</h1>
        <p>{register ? 'Create your recruiter account' : 'Sign in to your account'}</p>
        <form onSubmit={submit}>
          <label>
            Username
            <input autoComplete="username" required value={username}
              onChange={(event) => setUsername(event.target.value)} />
          </label>
          {register && <label>
            Email
            <input type="email" autoComplete="email" required value={email}
              onChange={(event) => setEmail(event.target.value)} />
          </label>}
          <label>
            Password
            <input type="password" autoComplete={register ? 'new-password' : 'current-password'}
              required value={password} onChange={(event) => setPassword(event.target.value)} />
          </label>
          {register && <label>
            Confirm password
            <input type="password" autoComplete="new-password" required value={passwordConfirmation}
              onChange={(event) => setPasswordConfirmation(event.target.value)} />
          </label>}
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button className="primary auth-submit" disabled={submitting}>
            {submitting ? 'Please wait…' : register ? 'Create account' : 'Log in'}
          </button>
        </form>
        <button className="auth-switch" onClick={() => {
          setMode(register ? 'login' : 'register');
          setError('');
        }}>
          {register ? 'Already have an account? Log in' : 'New to Recruit Tracker? Register'}
        </button>
      </section>
    </div>
  );
}
