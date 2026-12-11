import React, { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

const SUGGESTIONS = ['Who can join soon?', 'What happens to rejected candidates data?', 'What is the parking reimbursement limit?'];

// Turn "[C:cand_1]" / "[D:policy.md#Joining soon]" in an answer into small source chips.
function Answer({ text, candidates }) {
  const parts = text.split(/(\[(?:C|D):[^\]]+\])/g);
  return (
    <p>
      {parts.map((p, i) => {
        const m = p.match(/^\[(C|D):(.+)\]$/);
        if (!m) return <React.Fragment key={i}>{p}</React.Fragment>;
        const label = m[1] === 'C' ? candidates.find((c) => c.id === m[2])?.name ?? m[2] : m[2].replace('#', ' › ');
        return <span key={i} className={`chip ${m[1] === 'C' ? 'cand' : 'doc'}`} title={p}>{m[1] === 'C' ? '👤' : '📄'} {label}</span>;
      })}
    </p>
  );
}

export default function Chat({ role, llm, refresh, notify, candidates }) {
  const [msgs, setMsgs] = useState([{ from: 'bot', text: 'Ask about candidates or the uploaded policies. I cite my sources, and I can propose changes that you confirm.' }]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef(null);
  const sampleCandidate = candidates[0];
  const changeSuggestion = sampleCandidate
    ? `Move ${sampleCandidate.name} to ${sampleCandidate.stage === 'Screening' ? 'Interview' : 'Screening'}`
    : null;
  const suggestions = [...SUGGESTIONS.slice(0, 2), changeSuggestion, SUGGESTIONS[2]].filter(Boolean);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth' }); }, [msgs]);

  const send = async (text) => {
    const message = text.trim();
    if (!message || busy) return;
    setInput('');
    const history = msgs.filter((m) => m.text).map((m) => ({ role: m.from === 'user' ? 'user' : 'assistant', content: m.text }));
    setMsgs((m) => [...m, { from: 'user', text: message }]);
    setBusy(true);
    try {
      const r = await api('/chat', { method: 'POST', body: { message, history } });
      setMsgs((m) => [...m, { from: 'bot', text: r.answer, proposals: r.proposals.map((p) => ({ ...p, state: 'pending' })) }]);
    } catch (e) { notify(e.message); }
    setBusy(false);
  };

  const resolve = async (msgIndex, actionId, decision) => {
    try {
      await api(`/actions/${actionId}/${decision}`, { method: 'POST' });
      setMsgs((all) => all.map((m, i) => i !== msgIndex ? m : {
        ...m, proposals: m.proposals.map((p) => p.id === actionId ? { ...p, state: decision === 'confirm' ? 'confirmed' : 'rejected' } : p),
      }));
      if (decision === 'confirm') { await refresh(); notify('Change applied', 'ok'); }
    } catch (e) { notify(e.message); } // e.g. 403 when the server refuses at confirm time
  };

  return (
    <div className="chat">
      <div className="chat-head">Assistant</div>
      <div className="chat-body">
        {msgs.map((m, i) => (
          <div key={i} className={`bubble ${m.from}`}>
            <Answer text={m.text} candidates={candidates} />
            {m.proposals?.map((p) => (
              <div key={p.id} className={`proposal ${p.state}`}>
                <div><b>Proposed change</b><br />{p.summary}</div>
                {p.state === 'pending' ? (
                  <div className="row">
                    <button onClick={() => resolve(i, p.id, 'reject')}>Reject</button>
                    <button className="primary" onClick={() => resolve(i, p.id, 'confirm')}>Confirm as {role}</button>
                  </div>
                ) : <em>{p.state}</em>}
              </div>
            ))}
          </div>
        ))}
        {busy && <div className="bubble bot"><p>Thinking…</p></div>}
        <div ref={end} />
      </div>
      <div className="suggest">{suggestions.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>
      <form onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask something…" />
        <button className="primary" disabled={busy}>Send</button>
      </form>
    </div>
  );
}
