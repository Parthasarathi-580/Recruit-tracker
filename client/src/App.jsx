import React, { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import Candidates from './Candidates.jsx';
import Jobs from './Jobs.jsx';
import ImportCSV from './ImportCSV.jsx';
import Documents from './Documents.jsx';
import Chat from './Chat.jsx';
import Auth from './Auth.jsx';

const TABS = ['Candidates', 'Jobs', 'Import', 'Documents'];

export default function App() {
  const [meta, setMeta] = useState({ stages: [], roles: ['viewer', 'recruiter', 'admin'], llm: '' });
  const [user, setUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [sessionError, setSessionError] = useState('');
  const [tab, setTab] = useState('Candidates');
  const [jobs, setJobs] = useState([]);
  const [candidates, setCandidates] = useState([]);
  const [toast, setToast] = useState(null);

  const notify = useCallback((msg, kind = 'error') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 4000);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [j, c] = await Promise.all([api('/jobs'), api('/candidates')]);
      setJobs(j);
      setCandidates(c);
    } catch (e) {
      notify(e.message);
    }
  }, [notify]);

  const checkSession = useCallback(async () => {
    setCheckingSession(true);
    setSessionError('');
    try {
      await api('/auth/csrf');
      const { user: activeUser } = await api('/auth/me');
      setUser(activeUser);
    } catch (e) {
      setSessionError(e.message);
    } finally {
      setCheckingSession(false);
    }
  }, []);

  useEffect(() => {
    checkSession();
  }, [checkSession]);
  useEffect(() => {
    if (!user) return;
    api('/meta').then(setMeta).catch((e) => notify(e.message));
    refresh();
  }, [user, refresh, notify]);

  const shared = { jobs, candidates, stages: meta.stages, role: user?.role, refresh, notify };

  if (checkingSession) return <div className="auth-shell">Loading your session…</div>;
  if (sessionError) {
    return <div className="auth-shell"><div className="auth-card">
      <h1>Recruit Tracker</h1>
      <p className="auth-error">{sessionError}</p>
      <button className="primary" onClick={checkSession}>Try again</button>
    </div></div>;
  }
  if (!user) return <Auth onAuthenticated={setUser} />;

  const signOut = async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
      setUser(null);
      setJobs([]);
      setCandidates([]);
    } catch (e) {
      notify(e.message);
    }
  };

  return (
    <div className="shell">
      <header>
        <h1>Recruit Tracker</h1>
        <nav>
          {TABS.map((t) => (
            <button key={t} className={t === tab ? 'tab active' : 'tab'} onClick={() => setTab(t)}>{t}</button>
          ))}
        </nav>
        <div className="account">
          <span className="account-name">{user.username}</span>
          <div className="account-roles" aria-label="Account roles">
            <span className="role-badge active">{user.role}</span>
          </div>
          <button onClick={signOut}>Log out</button>
        </div>
      </header>

      <div className="layout">
        <main>
          {tab === 'Candidates' && <Candidates {...shared} />}
          {tab === 'Jobs' && <Jobs {...shared} />}
          {tab === 'Import' && <ImportCSV {...shared} />}
          {tab === 'Documents' && <Documents {...shared} />}
        </main>
        <aside><Chat role={user.role} llm={meta.llm} refresh={refresh} notify={notify} candidates={candidates} /></aside>
      </div>

      {toast && <div className={`toast ${toast.kind}`}>{toast.msg}</div>}
    </div>
  );
}
