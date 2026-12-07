import React, { useState } from 'react';
import { api } from './api.js';

// Two steps on purpose: PREVIEW shows every fix the cleaner wants to make,
// and nothing is saved until the user presses Import.
export default function ImportCSV({ role, refresh, notify }) {
  const [csv, setCsv] = useState('');
  const [result, setResult] = useState(null);
  const canImport = role !== 'viewer';

  const loadSample = async () => {
    const res = await fetch('/api/import/sample');
    setCsv(await res.text());
    setResult(null);
  };
  const onFile = async (e) => {
    const f = e.target.files[0];
    if (f) { setCsv(await f.text()); setResult(null); }
  };
  const preview = async () => {
    try { setResult(await api('/import/candidates', { method: 'POST', body: { csv, dryRun: true } })); }
    catch (e) { notify(e.message); }
  };
  const doImport = async () => {
    try {
      const r = await api('/import/candidates', { method: 'POST', body: { csv } });
      setResult(r);
      await refresh();
      notify(`Imported: ${r.created} new, ${r.updated} updated`, 'ok');
    } catch (e) { notify(e.message); }
  };

  const rep = result?.report;
  return (
    <section>
      <p className="hint">Paste a spreadsheet export (CSV) or load the deliberately messy sample. Review the cleaning report, then import.</p>
      <div className="toolbar">
        <button onClick={loadSample}>Load messy sample CSV</button>
        <input type="file" accept=".csv,text/csv" onChange={onFile} />
      </div>
      <textarea rows="9" value={csv} onChange={(e) => { setCsv(e.target.value); setResult(null); }} placeholder="Name,Email,Phone,…" />
      <div className="toolbar">
        <button disabled={!csv.trim()} onClick={preview}>1. Preview cleaning</button>
        <button className="primary" disabled={!csv.trim() || !canImport || !result || result.dryRun === false} onClick={doImport}>2. Import cleaned data</button>
        {!canImport && <span className="hint">Viewers cannot import.</span>}
      </div>

      {rep && (
        <div className="report">
          <div className="stats">
            <span><b>{rep.totalRows}</b> rows read</span>
            <span><b>{rep.imported}</b> kept</span>
            <span><b>{rep.merged}</b> duplicates merged</span>
            <span><b>{rep.skipped}</b> skipped</span>
            <span><b>{rep.issues.length}</b> fixes</span>
          </div>
          {result.dryRun === false && <p className="ok">Done: {result.created} created, {result.updated} updated.</p>}
          {rep.newJobs.length > 0 && <p className="hint">New jobs to be created: {rep.newJobs.join(', ')}</p>}
          <table>
            <thead><tr><th>Row</th><th>Field</th><th>What was wrong</th><th>What we did</th></tr></thead>
            <tbody>
              {rep.issues.map((i, n) => <tr key={n}><td>{i.row}</td><td>{i.field}</td><td>{i.problem}</td><td>{i.action}</td></tr>)}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
