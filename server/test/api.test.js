import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createStore } from '../src/store.js';
import { createApp } from '../src/app.js';
import { searchDocuments } from '../src/rag.js';
import { verifyCitations } from '../src/agent.js';

delete process.env.ANTHROPIC_API_KEY; // tests always use the deterministic offline agent

let server, base, store;
const policy = fs.readFileSync(new URL('../data/policy.md', import.meta.url), 'utf8');
const csv = fs.readFileSync(new URL('../data/messy_candidates.csv', import.meta.url), 'utf8');

async function call(method, path, { role = 'recruiter', body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-role': role },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  store = createStore(':memory:');
  store.addDocument({ name: 'policy.md', text: policy });
  server = createApp({ store }).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const imp = await call('POST', '/api/import/candidates', { role: 'admin', body: { csv } });
  assert.equal(imp.status, 200);
});
after(() => server.close());

const byName = (n) => store.listCandidates().find((c) => c.name === n);

test('import: dry run changes nothing, real run creates jobs and candidates', async () => {
  const fresh = createStore(':memory:');
  const s = createApp({ store: fresh }).listen(0);
  const url = `http://127.0.0.1:${s.address().port}/api/import/candidates`;
  const post = (b) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-role': 'admin' }, body: JSON.stringify(b) }).then((r) => r.json());
  const dry = await post({ csv, dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(fresh.listCandidates().length, 0);
  const real = await post({ csv });
  assert.equal(real.created, 11);
  assert.equal(fresh.listCandidates().length, 11);
  s.close();
});

test('import by a recruiter cannot sneak candidates into Offer/Hired', () => {
  // Meera (Offer) and Kavya (Hired) were imported by an admin in setup; check the rule separately.
  const fresh = createStore(':memory:');
  const s = createApp({ store: fresh }).listen(0);
  return fetch(`http://127.0.0.1:${s.address().port}/api/import/candidates`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-role': 'recruiter' }, body: JSON.stringify({ csv }),
  }).then(() => {
    assert.ok(!fresh.listCandidates().some((c) => ['Offer', 'Hired'].includes(c.stage)));
    s.close();
  });
});

test('CRUD: validation, create, update, delete', async () => {
  assert.equal((await call('POST', '/api/candidates', { body: { name: '' } })).status, 400);
  const jobs = (await call('GET', '/api/jobs')).body;
  const created = await call('POST', '/api/candidates', { body: { name: 'Test Person', email: 'T@x.com', jobId: jobs[0].id } });
  assert.equal(created.status, 201);
  assert.equal(created.body.email, 't@x.com');
  assert.equal((await call('POST', '/api/candidates', { body: { name: 'Dup', email: 't@x.com' } })).status, 409);
  const upd = await call('PUT', `/api/candidates/${created.body.id}`, { body: { noticeDays: 10 } });
  assert.equal(upd.body.noticeDays, 10);
  assert.equal((await call('DELETE', `/api/candidates/${created.body.id}`, { role: 'recruiter' })).status, 403);
  assert.equal((await call('DELETE', `/api/candidates/${created.body.id}`, { role: 'admin' })).status, 204);
});

test('permissions are enforced by the server, not the UI', async () => {
  const c = byName('Priya Sharma');
  assert.equal((await call('PATCH', `/api/candidates/${c.id}/stage`, { role: 'viewer', body: { stage: 'Screening' } })).status, 403);
  assert.equal((await call('PATCH', `/api/candidates/${c.id}/stage`, { role: 'recruiter', body: { stage: 'Hired' } })).status, 403);
  assert.equal(c.stage, 'Interview'); // unchanged
});

test('RAG: finds the right passage, and finds nothing for unrelated questions', () => {
  const hit = searchDocuments(store.listDocuments(), 'what does joining soon mean');
  assert.equal(hit[0].section, 'Joining soon');
  assert.deepEqual(searchDocuments(store.listDocuments(), 'parking reimbursement cryptocurrency'), []);
});

test('chatbot answers "who can join soon" from live data + policy, with valid citations', async () => {
  const { body } = await call('POST', '/api/chat', { body: { message: 'Who can join soon?' } });
  assert.match(body.answer, /Sneha Reddy/);
  assert.match(body.answer, /Priya Sharma/); // 14 days
  assert.doesNotMatch(body.answer, /Ananya/); // 90 days, rejected
  assert.doesNotMatch(body.answer, /Tarun/); // notice unknown -> must not be claimed as soon
  assert.ok(body.citations.some((c) => c.startsWith('D:policy.md#Joining soon')));
  assert.ok(body.citations.some((c) => c === `C:${byName('Priya Sharma').id}`));
});

test('chatbot says "I don\'t know" when nothing covers the question', async () => {
  const { body } = await call('POST', '/api/chat', { body: { message: 'What is the parking reimbursement limit?' } });
  assert.match(body.answer, /I don't know/);
  assert.equal(body.citations.length, 0);
});

test('citation check strips refs the tools never returned', () => {
  const { text, citations } = verifyCitations('Real [C:a1] fake [C:zzz] doc [D:policy.md#X]', new Set(['C:a1']));
  assert.deepEqual(citations, ['C:a1']);
  assert.doesNotMatch(text, /zzz|policy/);
});

test('safe action: proposing changes nothing; confirming applies it once', async () => {
  const c = byName('Arjun Rao');
  assert.equal(c.stage, 'Interview');
  const chat = await call('POST', '/api/chat', { body: { message: 'Please reject Arjun' } });
  assert.equal(chat.body.proposals.length, 1);
  assert.equal(byName('Arjun Rao').stage, 'Interview'); // nothing happened yet
  const id = chat.body.proposals[0].id;

  assert.equal((await call('POST', `/api/actions/${id}/confirm`, { role: 'viewer' })).status, 403);
  assert.equal(byName('Arjun Rao').stage, 'Interview');

  const ok = await call('POST', `/api/actions/${id}/confirm`, { role: 'recruiter' });
  assert.equal(ok.status, 200);
  assert.equal(byName('Arjun Rao').stage, 'Rejected');
  assert.equal((await call('POST', `/api/actions/${id}/confirm`, { role: 'recruiter' })).status, 409); // no double-apply
  assert.equal(store.listAudit().at(-1).candidateId, c.id);
});

test('safe action: chatbot will not even propose what the user may not do', async () => {
  const chat = await call('POST', '/api/chat', { role: 'recruiter', body: { message: 'Move Divya to Hired' } });
  assert.equal(chat.body.proposals.length, 0);
  assert.match(chat.body.answer, /admin/);
  const viewerChat = await call('POST', '/api/chat', { role: 'viewer', body: { message: 'Move Divya to Screening' } });
  assert.equal(viewerChat.body.proposals.length, 0);
});

test('a proposal made by an admin cannot be confirmed by a lower role', async () => {
  const chat = await call('POST', '/api/chat', { role: 'admin', body: { message: 'Move Divya to Hired' } });
  const id = chat.body.proposals[0].id;
  assert.equal((await call('POST', `/api/actions/${id}/confirm`, { role: 'recruiter' })).status, 403);
  assert.equal(byName('Divya Menon').stage, 'Applied');
});
