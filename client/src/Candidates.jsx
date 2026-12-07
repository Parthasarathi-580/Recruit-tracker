import React, { useMemo, useState } from 'react';
import { api } from './api.js';

const EMPTY = { name: '', email: '', phone: '', jobId: '', stage: 'Applied', noticeDays: '', skills: '' };

export default function Candidates({ jobs, candidates, stages, role, refresh, notify }) {
  const [q, setQ] = useState('');
  const [jobFilter, setJobFilter] = useState('');
  const [stageFilter, setStageFilter] = useState('');
  const [form, setForm] = useState(null); // null = closed, otherwise the draft (has .id when editing)
  const canWrite = role !== 'viewer';

  const jobTitle = (id) => jobs.find((j) => j.id === id)?.title ?? '—';
  const rows = useMemo(
    () => candidates.filter((c) =>
      (!jobFilter || c.jobId === jobFilter) &&
      (!stageFilter || c.stage === stageFilter) &&
      (!q || `${c.name} ${c.email ?? ''} ${c.skills.join(' ')}`.toLowerCase().includes(q.toLowerCase()))),
    [candidates, q, jobFilter, stageFilter]
  );

  const run = async (fn, ok) => {
    try { await fn(); await refresh(); if (ok) notify(ok, 'ok'); }
    catch (e) { notify(e.message); await refresh(); } // refresh so a rejected move snaps back
  };

  const moveStage = (c, stage) => run(() => api(`/candidates/${c.id}/stage`, { method: 'PATCH', body: { stage } }));
  const remove = (c) => confirm(`Delete ${c.name}?`) && run(() => api(`/candidates/${c.id}`, { method: 'DELETE' }), 'Deleted');

  const save = async (e) => {
    e.preventDefault();
    const body = {
      name: form.name, email: form.email || null, phone: form.phone || null,
      jobId: form.jobId || null, stage: form.stage,
      noticeDays: form.noticeDays === '' ? null : Number(form.noticeDays),
      skills: String(form.skills).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    };
    await run(
      () => api(form.id ? `/candidates/${form.id}` : '/candidates', { method: form.id ? 'PUT' : 'POST', body }),
      form.id ? 'Saved' : 'Candidate added'
    );
    setForm(null);
  };

  const edit = (c) => setForm({ ...c, email: c.email ?? '', phone: c.phone ?? '', jobId: c.jobId ?? '', noticeDays: c.noticeDays ?? '', skills: c.skills.join(', ') });

  return (
    <section>
      <div className="toolbar">
        <input placeholder="Search name, email, skill…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={jobFilter} onChange={(e) => setJobFilter(e.target.value)}>
          <option value="">All jobs</option>
          {jobs.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}
        </select>
        <select value={stageFilter} onChange={(e) => setStageFilter(e.target.value)}>
          <option value="">All stages</option>
          {stages.map((s) => <option key={s}>{s}</option>)}
        </select>
        <button className="primary" disabled={!canWrite} onClick={() => setForm({ ...EMPTY })}>+ Add candidate</button>
      </div>

      <div className="pipeline">
        {stages.map((s) => (
          <button key={s} className={`pill ${stageFilter === s ? 'on' : ''}`} onClick={() => setStageFilter(stageFilter === s ? '' : s)}>
            {s} <b>{candidates.filter((c) => c.stage === s).length}</b>
          </button>
        ))}
      </div>

      <table>
        <thead><tr><th>Name</th><th>Job</th><th>Stage</th><th>Notice</th><th>Skills</th><th /></tr></thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.id}>
              <td><strong>{c.name}</strong><div className="sub">{c.email ?? 'no email'} · {c.phone ?? 'no phone'}</div>
                {c.notes.length > 0 && <div className="sub note">📝 {c.notes.at(-1)}</div>}</td>
              <td>{jobTitle(c.jobId)}</td>
              <td>
                <select className={`stage s-${c.stage}`} value={c.stage} disabled={!canWrite} onChange={(e) => moveStage(c, e.target.value)}>
                  {stages.map((s) => <option key={s}>{s}</option>)}
                </select>
              </td>
              <td>{c.noticeDays === null ? '?' : c.noticeDays === 0 ? 'Immediate' : `${c.noticeDays}d`}</td>
              <td className="sub">{c.skills.join(', ')}</td>
              <td className="actions">
                <button disabled={!canWrite} onClick={() => edit(c)}>Edit</button>
                <button disabled={role !== 'admin'} className="danger" onClick={() => remove(c)}>Delete</button>
              </td>
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan="6" className="empty">No candidates yet. Add one, or use the Import tab to load the messy CSV.</td></tr>}
        </tbody>
      </table>

      {form && (
        <div className="modal" onClick={() => setForm(null)}>
          <form onSubmit={save} onClick={(e) => e.stopPropagation()}>
            <h3>{form.id ? 'Edit candidate' : 'Add candidate'}</h3>
            <label>Name<input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label>Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
            <label>Phone<input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
            <label>Job
              <select value={form.jobId} onChange={(e) => setForm({ ...form, jobId: e.target.value })}>
                <option value="">— none —</option>
                {jobs.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}
              </select>
            </label>
            <label>Stage
              <select value={form.stage} onChange={(e) => setForm({ ...form, stage: e.target.value })}>
                {stages.map((s) => <option key={s}>{s}</option>)}
              </select>
            </label>
            <label>Notice period (days)<input type="number" min="0" value={form.noticeDays} onChange={(e) => setForm({ ...form, noticeDays: e.target.value })} /></label>
            <label>Skills (comma separated)<input value={form.skills} onChange={(e) => setForm({ ...form, skills: e.target.value })} /></label>
            <div className="row"><button type="button" onClick={() => setForm(null)}>Cancel</button><button className="primary">Save</button></div>
          </form>
        </div>
      )}
    </section>
  );
}
