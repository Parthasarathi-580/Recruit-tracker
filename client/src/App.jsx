import React, { useCallback, useEffect, useState } from 'react';
import { api, setRole } from './api.js';
import Candidates from './Candidates.jsx';
import Jobs from './Jobs.jsx';
import ImportCSV from './ImportCSV.jsx';
import Documents from './Documents.jsx';
import Chat from './Chat.jsx';

const TABS = ['Candidates', 'Jobs', 'Import', 'Documents'];

export default function App() {
  const [meta, setMeta] = useState({ stages: [], roles: ['viewer', 'recruiter', 'admin'], llm: '' });
  const [role, setRoleState] = useState('recruiter');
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

  useEffect(() => {
    setRole(role);
    api('/meta').then(setMeta).catch((e) => notify(e.message));
  }, [role, notify]);
  useEffect(() => { refresh(); }, [refresh]);

  const shared = { jobs, candidates, stages: meta.stages, role, refresh, notify };

  return (
    <div className="shell">
      <header>
        <h1>Recruit Tracker</h1>
        <nav>
          {TABS.map((t) => (
            <button key={t} className={t === tab ? 'tab active' : 'tab'} onClick={() => setTab(t)}>{t}</button>
          ))}
        </nav>
        <label className="role">
          Acting as
          <select value={role} onChange={(e) => setRoleState(e.target.value)}>
            {meta.roles.map((r) => <option key={r}>{r}</option>)}
          </select>
        </label>
      </header>

      <div className="layout">
        <main>
          {tab === 'Candidates' && <Candidates {...shared} />}
          {tab === 'Jobs' && <Jobs {...shared} />}
          {tab === 'Import' && <ImportCSV {...shared} />}
          {tab === 'Documents' && <Documents {...shared} />}
        </main>
        <aside><Chat role={role} llm={meta.llm} refresh={refresh} notify={notify} candidates={candidates} /></aside>
      </div>

      {toast && <div className={`toast ${toast.kind}`}>{toast.msg}</div>}
    </div>
  );
}
