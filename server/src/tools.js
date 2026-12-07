// The chatbot's tools. Read tools return live data; "propose_*" tools only create
// a pending action. Nothing here can change a candidate directly.
//
// Every result carries `ref` ids. The agent must cite them as [C:<id>] (candidate)
// or [D:<doc>#<section>] (document), and the server later checks each citation
// really came from a tool result (see agent.js: verifyCitations).
import { searchDocuments } from './rag.js';
import { proposeAction } from './actions.js';
import { STAGES } from './store.js';

export const TOOL_DEFS = [
  {
    name: 'list_candidates',
    description:
      'List candidates from live data. Optional filters: stage, jobTitle, maxNoticeDays (notice period in days, 0 = immediate). Rejected candidates are excluded unless includeRejected is true.',
    input_schema: {
      type: 'object',
      properties: {
        stage: { type: 'string', enum: STAGES },
        jobTitle: { type: 'string' },
        maxNoticeDays: { type: 'number' },
        includeRejected: { type: 'boolean' },
      },
    },
  },
  {
    name: 'get_candidate',
    description: 'Get full details of one candidate by id or by (part of) their name.',
    input_schema: { type: 'object', properties: { idOrName: { type: 'string' } }, required: ['idOrName'] },
  },
  {
    name: 'list_jobs',
    description: 'List jobs with how many candidates are in each stage.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'search_documents',
    description:
      'Search uploaded documents (policies, guidelines). Returns matching passages with refs, or an empty list if nothing relevant exists.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'propose_stage_change',
    description:
      'PROPOSE moving a candidate to a new stage. This does not change anything: the user must confirm it in the UI first.',
    input_schema: {
      type: 'object',
      properties: { candidateId: { type: 'string' }, newStage: { type: 'string', enum: STAGES } },
      required: ['candidateId', 'newStage'],
    },
  },
  {
    name: 'propose_add_note',
    description: 'PROPOSE adding a note to a candidate. Needs user confirmation before it is saved.',
    input_schema: {
      type: 'object',
      properties: { candidateId: { type: 'string' }, text: { type: 'string' } },
      required: ['candidateId', 'text'],
    },
  },
];

const view = (store, c) => ({
  ref: `C:${c.id}`,
  id: c.id,
  name: c.name,
  job: store.getJob(c.jobId)?.title ?? null,
  stage: c.stage,
  noticeDays: c.noticeDays,
  skills: c.skills,
  notes: c.notes,
});

export function findCandidate(store, idOrName) {
  const q = String(idOrName).trim().toLowerCase();
  const all = store.listCandidates();
  return (
    all.find((c) => c.id === idOrName) ||
    all.find((c) => c.name.toLowerCase() === q) ||
    all.find((c) => c.name.toLowerCase().includes(q)) ||
    null
  );
}

// ctx = { store, role, proposals: [], refs: Set<string> }
// Returns plain JSON for the model. Valid citation refs are recorded in ctx.refs.
export function runTool(name, input, ctx) {
  const { store } = ctx;
  const track = (ref) => ctx.refs.add(ref);

  switch (name) {
    case 'list_candidates': {
      let list = store.listCandidates();
      if (!input.includeRejected) list = list.filter((c) => c.stage !== 'Rejected');
      if (input.stage) list = list.filter((c) => c.stage === input.stage);
      if (input.jobTitle) {
        list = list.filter((c) => store.getJob(c.jobId)?.title.toLowerCase().includes(String(input.jobTitle).toLowerCase()));
      }
      if (typeof input.maxNoticeDays === 'number') {
        // unknown notice (null) is NOT treated as "soon": we don't know, so we leave it out
        list = list.filter((c) => c.noticeDays !== null && c.noticeDays <= input.maxNoticeDays);
      }
      const out = list.map((c) => view(store, c));
      out.forEach((c) => track(c.ref));
      return { count: out.length, candidates: out };
    }
    case 'get_candidate': {
      const c = findCandidate(store, input.idOrName);
      if (!c) return { error: `No candidate matches "${input.idOrName}".` };
      track(`C:${c.id}`);
      return view(store, c);
    }
    case 'list_jobs': {
      return store.listJobs().map((j) => {
        const cands = store.listCandidates().filter((c) => c.jobId === j.id);
        const byStage = Object.fromEntries(STAGES.map((s) => [s, cands.filter((c) => c.stage === s).length]));
        return { id: j.id, title: j.title, status: j.status, total: cands.length, byStage };
      });
    }
    case 'search_documents': {
      const hits = searchDocuments(store.listDocuments(), input.query);
      hits.forEach((h) => track(`D:${h.ref}`));
      return hits.length
        ? { count: hits.length, passages: hits.map((h) => ({ ref: `D:${h.ref}`, text: h.text })) }
        : { count: 0, passages: [], note: 'No relevant passage found in uploaded documents.' };
    }
    case 'propose_stage_change':
    case 'propose_add_note': {
      const isMove = name === 'propose_stage_change';
      const res = proposeAction(store, ctx.role, {
        type: isMove ? 'move_stage' : 'add_note',
        candidateId: input.candidateId,
        payload: isMove ? { newStage: input.newStage } : { text: input.text },
      });
      if (res.error) return { error: res.error };
      ctx.proposals.push(res.action);
      return { status: 'proposed', actionId: res.action.id, summary: res.action.summary, note: 'Waiting for the user to confirm. Nothing has changed yet.' };
    }
    default:
      return { error: `Unknown tool ${name}` };
  }
}
