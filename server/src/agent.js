// The chatbot agent. Two interchangeable "brains" share the same tools:
//   - Anthropic Claude (when ANTHROPIC_API_KEY is set): real tool-calling loop
//   - offline rules (no key): a small deterministic agent so the app and tests
//     run anywhere. It is labelled as such in the UI.
// Whatever brain answers, the SERVER verifies citations afterwards.
import Anthropic from '@anthropic-ai/sdk';
import { TOOL_DEFS, runTool, findCandidate } from './tools.js';
import { STAGES } from './store.js';

const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const MAX_STEPS = 6;

const SYSTEM = `You are the assistant inside a small recruiting tracker.
Rules you must follow:
1. Answer ONLY from tool results (live candidate data and uploaded documents). Call tools before answering.
2. Cite every factual claim: [C:<candidate id>] for candidate data, [D:<doc>#<section>] for documents. Copy refs exactly as returned by tools.
3. If the tools return nothing relevant, say "I don't know" and what you looked at. Never guess or use outside knowledge about company policy.
4. You cannot change data. To change something, call propose_stage_change or propose_add_note, then tell the user it is waiting for their confirmation. Never say a change has been made.
5. Be brief.`;

// ---- citation check: keep only citations that really came from a tool result ----
const CITE_RE = /\[(C|D):([^\]]+)\]/g;

export function verifyCitations(text, validRefs) {
  const citations = [];
  const cleaned = text.replace(CITE_RE, (full, kind, ref) => {
    const key = `${kind}:${ref.trim()}`;
    if (validRefs.has(key)) {
      if (!citations.includes(key)) citations.push(key);
      return `[${key}]`;
    }
    return ''; // an invented citation is removed rather than shown as if it were real
  });
  return { text: cleaned.replace(/\s{2,}/g, ' ').trim(), citations };
}

export function hasLLM() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

// ---------------- Brain 1: Claude with tool calling ----------------
async function runClaude({ message, history, ctx }) {
  const client = new Anthropic();
  const messages = [
    ...history.slice(-10).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content) })),
    { role: 'user', content: message },
  ];
  for (let step = 0; step < MAX_STEPS; step++) {
    const res = await client.messages.create({
      model: MODEL, max_tokens: 1024, system: SYSTEM, tools: TOOL_DEFS, messages,
    });
    messages.push({ role: 'assistant', content: res.content });
    if (res.stop_reason !== 'tool_use') {
      return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    }
    const results = res.content
      .filter((b) => b.type === 'tool_use')
      .map((b) => ({
        type: 'tool_result',
        tool_use_id: b.id,
        content: JSON.stringify(runTool(b.name, b.input || {}, ctx)),
      }));
    messages.push({ role: 'user', content: results });
  }
  return "I couldn't finish that within the step limit. I don't know enough to answer yet.";
}

// ---------------- Brain 2: offline rules ----------------
function runOffline({ message, ctx }) {
  const lower = message.toLowerCase();
  const store = ctx.store;

  // Which candidate (if any) does the message name?
  const named = store.listCandidates().find((c) => {
    const n = c.name.toLowerCase();
    return lower.includes(n) || lower.includes(n.split(' ')[0]);
  });
  const stage = STAGES.find((s) => lower.includes(s.toLowerCase())) ||
    (/\bshortlist|advance\b/.test(lower) ? 'Interview' : /\breject|drop\b/.test(lower) ? 'Rejected' : null);

  // 1) change requests -> proposals only
  const noteMatch = message.match(/\bnote\s*(?:on|for)?[^:]*:\s*(.+)$/i);
  if (named && noteMatch) {
    const r = runTool('propose_add_note', { candidateId: named.id, text: noteMatch[1] }, ctx);
    return r.error ? `I can't do that: ${r.error}` : `I've proposed a note for ${named.name} [C:${named.id}]. It is waiting for your confirmation; nothing is saved yet.`;
  }
  if (named && stage && /\b(move|advance|shortlist|reject|drop|promote|set)\b/.test(lower)) {
    const r = runTool('propose_stage_change', { candidateId: named.id, newStage: stage }, ctx);
    return r.error ? `I can't do that: ${r.error}` : `I've proposed moving ${named.name} to ${stage} [C:${named.id}]. Please confirm below; nothing has changed yet.`;
  }

  // 2) "who can join soon" style questions: live data + the policy definition
  if (/\b(join|joining|available|availability|notice|soon|start)\b/.test(lower) && !named) {
    const policy = runTool('search_documents', { query: 'joining soon notice period' }, ctx);
    const limitMatch = policy.passages?.[0]?.text.match(/(\d+)\s*days or less/);
    const limit = limitMatch ? Number(limitMatch[1]) : 30;
    const res = runTool('list_candidates', { maxNoticeDays: limit }, ctx);
    if (res.count === 0) return `No active candidates have a notice period of ${limit} days or less.`;
    const lines = res.candidates.map((c) => `- ${c.name} (${c.stage}, ${c.noticeDays === 0 ? 'immediate' : c.noticeDays + ' days'}) [${c.ref}]`);
    const basis = policy.passages?.[0] ? `Per policy, "joining soon" means ${limit} days or less [${policy.passages[0].ref}].` : `Using ${limit} days as "soon" (no policy found).`;
    return `${basis}\n${lines.join('\n')}`;
  }

  // 3) a question about one candidate
  if (named) {
    const c = runTool('get_candidate', { idOrName: named.id }, ctx);
    return `${c.name}: ${c.stage} for ${c.job ?? 'no job'}, notice ${c.noticeDays ?? 'unknown'} days, skills: ${c.skills.join(', ') || 'none listed'} [${c.ref}].`;
  }

  // 4) otherwise try the documents, and admit defeat if they have nothing
  const docs = runTool('search_documents', { query: message }, ctx);
  if (docs.count > 0) {
    const top = docs.passages[0];
    return `${top.text.replace(/\s+/g, ' ')} [${top.ref}]`;
  }
  return "I don't know. I checked the live candidate data and the uploaded documents, and neither covers that.";
}

// ---------------- entry point ----------------
export async function runAgent({ store, role, message, history = [] }) {
  const ctx = { store, role, proposals: [], refs: new Set() };
  let raw;
  let engine = 'offline-rules';
  if (hasLLM()) {
    try {
      raw = await runClaude({ message, history, ctx });
      engine = MODEL;
    } catch (err) {
      // Keep the app usable if the API is down or the key is bad.
      console.error('LLM call failed, using offline agent:', err.message);
    }
  }
  if (raw === undefined) {
    for (const p of ctx.proposals) store.setPendingStatus(p.id, 'rejected'); // discard anything half-made by the failed attempt
    ctx.proposals.length = 0;
    raw = runOffline({ message, ctx });
  }
  const { text, citations } = verifyCitations(raw, ctx.refs);
  return { answer: text, citations, proposals: ctx.proposals, engine };
}
