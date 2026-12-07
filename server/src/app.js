import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STAGES } from './store.js';
import { ROLES, can, checkStageMove } from './permissions.js';
import { cleanCandidatesCSV } from './cleaning.js';
import { confirmAction, rejectAction } from './actions.js';
import { runAgent, hasLLM } from './agent.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE_CSV = path.join(__dirname, '..', 'data', 'messy_candidates.csv');

export function createApp({ store, agent = runAgent }) {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  // Demo auth: role from header. Unknown/missing role -> least privilege.
  app.use((req, _res, next) => {
    const r = String(req.header('x-role') || 'viewer').toLowerCase();
    req.role = ROLES.includes(r) ? r : 'viewer';
    next();
  });

  const need = (perm) => (req, res, next) =>
    can(req.role, perm) ? next() : res.status(403).json({ error: `Role "${req.role}" lacks permission: ${perm}` });

  const bad = (res, msg) => res.status(400).json({ error: msg });

  app.get('/api/meta', (req, res) =>
    res.json({ stages: STAGES, roles: ROLES, role: req.role, llm: hasLLM() ? 'claude' : 'offline-rules' }));

  // ---------------- jobs ----------------
  app.get('/api/jobs', (_req, res) => res.json(store.listJobs()));
  app.post('/api/jobs', need('write'), (req, res) => {
    const { title, department, status } = req.body || {};
    if (!title || !String(title).trim()) return bad(res, 'title is required');
    if (store.findJobByTitle(title)) return res.status(409).json({ error: 'A job with that title already exists' });
    res.status(201).json(store.createJob({ title: String(title).trim(), department, status }));
  });
  app.put('/api/jobs/:id', need('write'), (req, res) => {
    const job = store.updateJob(req.params.id, req.body || {});
    job ? res.json(job) : res.status(404).json({ error: 'Job not found' });
  });
  app.delete('/api/jobs/:id', need('delete'), (req, res) => {
    if (store.listCandidates().some((c) => c.jobId === req.params.id)) {
      return res.status(409).json({ error: 'Job still has candidates; move or delete them first' });
    }
    store.deleteJob(req.params.id) ? res.status(204).end() : res.status(404).json({ error: 'Job not found' });
  });

  // ---------------- candidates ----------------
  app.get('/api/candidates', (req, res) => {
    let list = store.listCandidates();
    const { jobId, stage, q } = req.query;
    if (jobId) list = list.filter((c) => c.jobId === jobId);
    if (stage) list = list.filter((c) => c.stage === stage);
    if (q) {
      const needle = String(q).toLowerCase();
      list = list.filter((c) => `${c.name} ${c.email ?? ''} ${c.skills.join(' ')}`.toLowerCase().includes(needle));
    }
    res.json(list);
  });
  app.get('/api/candidates/:id', (req, res) => {
    const c = store.getCandidate(req.params.id);
    c ? res.json(c) : res.status(404).json({ error: 'Candidate not found' });
  });

  function validateCandidate(body, { partial }) {
    if (!partial && !String(body.name || '').trim()) return 'name is required';
    if (body.stage !== undefined && !STAGES.includes(body.stage)) return `stage must be one of ${STAGES.join(', ')}`;
    if (body.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)) return 'email is not valid';
    if (body.noticeDays != null && (!Number.isFinite(Number(body.noticeDays)) || Number(body.noticeDays) < 0)) return 'noticeDays must be 0 or more';
    if (body.jobId && !store.getJob(body.jobId)) return 'jobId does not exist';
    return null;
  }

  app.post('/api/candidates', need('write'), (req, res) => {
    const body = req.body || {};
    const err = validateCandidate(body, { partial: false });
    if (err) return bad(res, err);
    const stageCheck = checkStageMove(req.role, body.stage || 'Applied');
    if (body.stage && !stageCheck.ok) return res.status(403).json({ error: stageCheck.reason });
    if (body.email && store.findCandidateByEmail(body.email.toLowerCase())) {
      return res.status(409).json({ error: 'A candidate with that email already exists' });
    }
    res.status(201).json(store.createCandidate({
      ...body, name: body.name.trim(), email: body.email ? body.email.toLowerCase() : null,
      noticeDays: body.noticeDays == null || body.noticeDays === '' ? null : Number(body.noticeDays),
    }));
  });

  app.put('/api/candidates/:id', need('write'), (req, res) => {
    const existing = store.getCandidate(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Candidate not found' });
    const body = req.body || {};
    const err = validateCandidate(body, { partial: true });
    if (err) return bad(res, err);
    if (body.stage !== undefined && body.stage !== existing.stage) {
      const chk = checkStageMove(req.role, body.stage);
      if (!chk.ok) return res.status(403).json({ error: chk.reason });
    }
    const patch = { ...body };
    if (patch.email) patch.email = patch.email.toLowerCase();
    if (patch.noticeDays !== undefined) patch.noticeDays = patch.noticeDays === null || patch.noticeDays === '' ? null : Number(patch.noticeDays);
    res.json(store.updateCandidate(req.params.id, patch));
  });

  app.patch('/api/candidates/:id/stage', (req, res) => {
    const c = store.getCandidate(req.params.id);
    if (!c) return res.status(404).json({ error: 'Candidate not found' });
    const { stage } = req.body || {};
    if (!STAGES.includes(stage)) return bad(res, `stage must be one of ${STAGES.join(', ')}`);
    const chk = checkStageMove(req.role, stage);
    if (!chk.ok) return res.status(403).json({ error: chk.reason });
    res.json(store.updateCandidate(c.id, { stage }));
  });

  app.delete('/api/candidates/:id', need('delete'), (req, res) => {
    store.deleteCandidate(req.params.id) ? res.status(204).end() : res.status(404).json({ error: 'Candidate not found' });
  });

  // ---------------- messy CSV import ----------------
  app.get('/api/import/sample', (_req, res) => res.type('text/csv').send(fs.readFileSync(SAMPLE_CSV, 'utf8')));

  // dryRun=true -> only returns the cleaning report so the user can review it first.
  app.post('/api/import/candidates', need('import'), (req, res) => {
    const { csv, dryRun } = req.body || {};
    if (!csv || typeof csv !== 'string') return bad(res, 'csv text is required');
    const { rows, report } = cleanCandidatesCSV(csv, { knownJobTitles: store.listJobs().map((j) => j.title) });

    if (dryRun) return res.json({ dryRun: true, report, preview: rows });

    // Imported stage values for Offer/Hired follow the same permission rule as manual moves.
    const blocked = rows.filter((r) => !checkStageMove(req.role, r.stage).ok && ['Offer', 'Hired'].includes(r.stage));
    for (const r of blocked) {
      report.issues.push({ row: '-', field: 'stage', problem: `${r.name}: "${r.stage}" needs admin`, action: 'imported as Interview instead' });
      r.stage = 'Interview';
    }

    let created = 0, updated = 0;
    for (const r of rows) {
      let job = r.jobTitle ? store.findJobByTitle(r.jobTitle) : null;
      if (r.jobTitle && !job) job = store.createJob({ title: r.jobTitle });
      const data = { name: r.name, email: r.email, phone: r.phone, jobId: job?.id ?? null, stage: r.stage, noticeDays: r.noticeDays, skills: r.skills, notes: r.notes };
      const existing = store.findCandidateByEmail(r.email);
      if (existing) {
        store.updateCandidate(existing.id, { ...data, notes: [...existing.notes, ...r.notes] });
        updated++;
      } else {
        store.createCandidate(data);
        created++;
      }
    }
    res.json({ dryRun: false, report, created, updated });
  });

  // ---------------- documents ----------------
  app.get('/api/documents', (_req, res) =>
    res.json(store.listDocuments().map(({ id, name, uploadedAt, text }) => ({ id, name, uploadedAt, chars: text.length }))));
  app.post('/api/documents', need('documents'), (req, res) => {
    const { name, text } = req.body || {};
    if (!name || !String(text || '').trim()) return bad(res, 'name and non-empty text are required');
    const d = store.addDocument({ name: String(name).trim(), text: String(text) });
    res.status(201).json({ id: d.id, name: d.name, chars: d.text.length });
  });
  app.delete('/api/documents/:id', need('documents'), (req, res) => {
    store.deleteDocument(req.params.id) ? res.status(204).end() : res.status(404).json({ error: 'Document not found' });
  });

  // ---------------- chatbot + safe actions ----------------
  app.post('/api/chat', async (req, res) => {
    const { message, history } = req.body || {};
    if (!message || !String(message).trim()) return bad(res, 'message is required');
    try {
      res.json(await agent({ store, role: req.role, message: String(message), history: Array.isArray(history) ? history : [] }));
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'The assistant failed. Try again.' });
    }
  });

  app.post('/api/actions/:id/confirm', (req, res) => {
    const r = confirmAction(store, req.params.id, req.role);
    r.error ? res.status(r.status).json({ error: r.error }) : res.json(r);
  });
  app.post('/api/actions/:id/reject', (req, res) => {
    const r = rejectAction(store, req.params.id);
    r.error ? res.status(r.status).json({ error: r.error }) : res.json(r);
  });
  app.get('/api/audit', need('write'), (_req, res) => res.json(store.listAudit()));

  // Serve the built frontend if present (single-process deploy).
  const dist = path.join(__dirname, '..', '..', 'client', 'dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist));
    app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  return app;
}
