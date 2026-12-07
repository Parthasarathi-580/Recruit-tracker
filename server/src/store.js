// A tiny JSON-file data store. Chosen on purpose: the whole dataset is a few
// hundred rows, so a file is easier to inspect and reset than a database.
// Pass ":memory:" (used by tests) to skip the disk entirely.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const STAGES = ['Applied', 'Screening', 'Interview', 'Offer', 'Hired', 'Rejected'];

const EMPTY = () => ({ jobs: [], candidates: [], documents: [], pendingActions: [], audit: [] });

export function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

export function createStore(file = ':memory:') {
  let db = EMPTY();
  if (file !== ':memory:' && fs.existsSync(file)) {
    db = { ...EMPTY(), ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  }

  function save() {
    if (file === ':memory:') return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, file); // atomic swap so a crash never leaves half a file
  }

  const now = () => new Date().toISOString();

  return {
    // ---- jobs ----
    listJobs: () => db.jobs,
    getJob: (id) => db.jobs.find((j) => j.id === id) || null,
    findJobByTitle: (title) =>
      db.jobs.find((j) => j.title.toLowerCase() === String(title).trim().toLowerCase()) || null,
    createJob({ title, department = '', status = 'open' }) {
      const job = { id: newId('job'), title, department, status, createdAt: now() };
      db.jobs.push(job);
      save();
      return job;
    },
    updateJob(id, patch) {
      const job = db.jobs.find((j) => j.id === id);
      if (!job) return null;
      for (const k of ['title', 'department', 'status']) if (patch[k] !== undefined) job[k] = patch[k];
      save();
      return job;
    },
    deleteJob(id) {
      const i = db.jobs.findIndex((j) => j.id === id);
      if (i < 0) return false;
      db.jobs.splice(i, 1);
      save();
      return true;
    },

    // ---- candidates ----
    listCandidates: () => db.candidates,
    getCandidate: (id) => db.candidates.find((c) => c.id === id) || null,
    findCandidateByEmail: (email) =>
      email ? db.candidates.find((c) => c.email === email) || null : null,
    createCandidate(data) {
      const c = {
        id: newId('cand'),
        name: data.name,
        email: data.email || null,
        phone: data.phone || null,
        jobId: data.jobId || null,
        stage: data.stage || 'Applied',
        noticeDays: data.noticeDays ?? null,
        skills: data.skills || [],
        notes: data.notes || [],
        createdAt: now(),
        updatedAt: now(),
      };
      db.candidates.push(c);
      save();
      return c;
    },
    updateCandidate(id, patch) {
      const c = db.candidates.find((x) => x.id === id);
      if (!c) return null;
      for (const k of ['name', 'email', 'phone', 'jobId', 'stage', 'noticeDays', 'skills', 'notes']) {
        if (patch[k] !== undefined) c[k] = patch[k];
      }
      c.updatedAt = now();
      save();
      return c;
    },
    deleteCandidate(id) {
      const i = db.candidates.findIndex((c) => c.id === id);
      if (i < 0) return false;
      db.candidates.splice(i, 1);
      save();
      return true;
    },

    // ---- documents (uploaded text, kept whole; chunked at search time) ----
    listDocuments: () => db.documents,
    addDocument({ name, text }) {
      db.documents = db.documents.filter((d) => d.name !== name); // same name replaces
      const doc = { id: newId('doc'), name, text, uploadedAt: now() };
      db.documents.push(doc);
      save();
      return doc;
    },
    deleteDocument(id) {
      const i = db.documents.findIndex((d) => d.id === id);
      if (i < 0) return false;
      db.documents.splice(i, 1);
      save();
      return true;
    },

    // ---- pending actions proposed by the chatbot ----
    addPending(action) {
      const a = { id: newId('act'), status: 'pending', createdAt: now(), ...action };
      db.pendingActions.push(a);
      save();
      return a;
    },
    getPending: (id) => db.pendingActions.find((a) => a.id === id) || null,
    setPendingStatus(id, status) {
      const a = db.pendingActions.find((x) => x.id === id);
      if (a) {
        a.status = status;
        a.resolvedAt = now();
        save();
      }
      return a;
    },

    // ---- audit log: every change from a confirmed action is recorded ----
    audit(entry) {
      db.audit.push({ at: now(), ...entry });
      save();
    },
    listAudit: () => db.audit,

    isEmpty: () => db.jobs.length === 0 && db.candidates.length === 0 && db.documents.length === 0,
  };
}
