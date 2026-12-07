import React, { useState } from 'react';
import { api } from './api.js';

export default function Jobs({ jobs, candidates, role, refresh, notify }) {
  const [title, setTitle] = useState('');
  const [department, setDepartment] = useState('');
  const canWrite = role !== 'viewer';

  const run = async (fn, ok) => {
    try { await fn(); await refresh(); if (ok) notify(ok, 'ok'); } catch (e) { notify(e.message); }
  };

  const add = async (e) => {
    e.preventDefault();
    await run(() => api('/jobs', { method: 'POST', body: { title, department } }), 'Job added');
    setTitle(''); setDepartment('');
  };

  return (
    <section>
      <form className="toolbar" onSubmit={add}>
        <input required placeholder="Job title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <input placeholder="Department" value={department} onChange={(e) => setDepartment(e.target.value)} />
        <button className="primary" disabled={!canWrite}>+ Add job</button>
      </form>
      <table>
        <thead><tr><th>Title</th><th>Department</th><th>Status</th><th>Candidates</th><th /></tr></thead>
        <tbody>
          {jobs.map((j) => (
            <tr key={j.id}>
              <td><strong>{j.title}</strong></td>
              <td>{j.department || '—'}</td>
              <td>
                <select value={j.status} disabled={!canWrite}
                  onChange={(e) => run(() => api(`/jobs/${j.id}`, { method: 'PUT', body: { status: e.target.value } }))}>
                  <option>open</option><option>closed</option>
                </select>
              </td>
              <td>{candidates.filter((c) => c.jobId === j.id).length}</td>
              <td className="actions">
                <button className="danger" disabled={role !== 'admin'}
                  onClick={() => confirm(`Delete job "${j.title}"?`) && run(() => api(`/jobs/${j.id}`, { method: 'DELETE' }), 'Job deleted')}>Delete</button>
              </td>
            </tr>
          ))}
          {jobs.length === 0 && <tr><td colSpan="5" className="empty">No jobs yet.</td></tr>}
        </tbody>
      </table>
    </section>
  );
}
