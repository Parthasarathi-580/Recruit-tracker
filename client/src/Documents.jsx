import React, { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';

export default function Documents({ role, notify }) {
  const [docs, setDocs] = useState([]);
  const canEdit = role !== 'viewer';

  const load = useCallback(() => api('/documents').then(setDocs).catch((e) => notify(e.message)), [notify]);
  useEffect(() => { load(); }, [load]);

  const upload = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      await api('/documents', { method: 'POST', body: { name: f.name, text: await f.text() } });
      notify(`Uploaded ${f.name}`, 'ok');
      load();
    } catch (err) { notify(err.message); }
    e.target.value = '';
  };

  return (
    <section>
      <p className="hint">Upload plain-text or Markdown policy files (.md, .txt). The chatbot searches them and cites the section it used.</p>
      <div className="toolbar"><input type="file" accept=".md,.txt,text/plain,text/markdown" disabled={!canEdit} onChange={upload} /></div>
      <table>
        <thead><tr><th>File</th><th>Size</th><th>Uploaded</th><th /></tr></thead>
        <tbody>
          {docs.map((d) => (
            <tr key={d.id}>
              <td><strong>{d.name}</strong></td><td>{d.chars} chars</td><td>{new Date(d.uploadedAt).toLocaleString()}</td>
              <td className="actions"><button className="danger" disabled={!canEdit}
                onClick={async () => { try { await api(`/documents/${d.id}`, { method: 'DELETE' }); load(); } catch (e) { notify(e.message); } }}>Delete</button></td>
            </tr>
          ))}
          {docs.length === 0 && <tr><td colSpan="4" className="empty">No documents uploaded.</td></tr>}
        </tbody>
      </table>
    </section>
  );
}
