// CSV parsing + deliberate cleaning. Every fix is reported, never silent,
// so a recruiter can see exactly what changed and why.
import { STAGES } from './store.js';

const DEFAULT_CC = process.env.DEFAULT_COUNTRY_CODE || '91';

// ---- minimal CSV parser (handles quotes, commas and newlines inside quotes) ----
export function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const src = String(text).replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

// ---- header aliases: spreadsheets name the same column ten different ways ----
const HEADER_ALIASES = {
  name: ['name', 'full name', 'candidate', 'candidate name'],
  email: ['email', 'e-mail', 'email address', 'mail'],
  phone: ['phone', 'mobile', 'contact', 'phone number', 'tel'],
  job: ['job', 'role', 'position', 'applied for', 'job title'],
  stage: ['stage', 'status', 'pipeline stage', 'hiring stage'],
  notice: ['notice', 'notice period', 'notice (days)', 'availability'],
  skills: ['skills', 'skill set', 'tech'],
  notes: ['notes', 'comments', 'remarks'],
};

function mapHeaders(headerRow) {
  const map = {};
  headerRow.forEach((h, idx) => {
    const key = h.trim().toLowerCase();
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (aliases.includes(key) && map[field] === undefined) map[field] = idx;
    }
  });
  return map;
}

// ---- field cleaners. Each returns { value, issue? } ----
export function cleanName(raw) {
  let s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return { value: null };
  if (s.includes(',')) { // "Sharma, Priya" -> "Priya Sharma"
    const [last, first] = s.split(',').map((p) => p.trim());
    if (first && last) s = `${first} ${last}`;
  }
  const titled = s
    .toLowerCase()
    .replace(/(^|[\s'-])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase());
  return { value: titled, issue: titled !== String(raw).trim() ? 'name tidied (spacing/case/order)' : undefined };
}

export function cleanEmail(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return { value: null };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return { value: null, issue: `invalid email "${raw}" removed` };
  return { value: s, issue: s !== String(raw).trim() ? 'email lowercased/trimmed' : undefined };
}

export function cleanPhone(raw) {
  const original = String(raw ?? '').trim();
  if (!original) return { value: null };
  let digits = original.replace(/[^\d]/g, '');
  if (original.startsWith('+')) { /* already has country code */ }
  else if (digits.length === 11 && digits.startsWith('0')) digits = DEFAULT_CC + digits.slice(1);
  else if (digits.length === 10) digits = DEFAULT_CC + digits;
  if (digits.length < 10 || digits.length > 15) return { value: null, issue: `unusable phone "${original}" removed` };
  const value = `+${digits}`;
  return { value, issue: value !== original ? 'phone normalised' : undefined };
}

// "2 weeks", "immediate", "1 month", "45", "serving notice" -> days
export function parseNotice(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return { value: null };
  if (/^(immediate|immediately|asap|now|available|0|none|na|n\/a|serving)/.test(s) && !/\d{2,}/.test(s)) {
    return { value: 0, issue: s === '0' ? undefined : `"${raw}" read as 0 days` };
  }
  const m = s.match(/(\d+(?:\.\d+)?)\s*(day|days|d|week|weeks|wk|wks|w|month|months|mo|mos|m)?\b/);
  if (!m) return { value: null, issue: `could not read notice "${raw}"` };
  const n = parseFloat(m[1]);
  const unit = m[2] || 'days';
  const mult = /^w/.test(unit) ? 7 : /^m/.test(unit) ? 30 : 1;
  const days = Math.round(n * mult);
  return { value: days, issue: /^\d+$/.test(s) ? undefined : `"${raw}" converted to ${days} days` };
}

const STAGE_SYNONYMS = {
  applied: 'Applied', new: 'Applied', 'new applicant': 'Applied', sourced: 'Applied',
  screen: 'Screening', screening: 'Screening', 'phone screen': 'Screening', 'hr screen': 'Screening',
  interview: 'Interview', interviewing: 'Interview', intrvw: 'Interview', 'tech round': 'Interview', onsite: 'Interview',
  offer: 'Offer', offered: 'Offer', 'offer sent': 'Offer',
  hired: 'Hired', joined: 'Hired', accepted: 'Hired',
  rejected: 'Rejected', declined: 'Rejected', 'not selected': 'Rejected', dropped: 'Rejected',
};

function editDistance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

export function cleanStage(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return { value: 'Applied', issue: 'missing stage defaulted to Applied' };
  const exact = STAGES.find((x) => x.toLowerCase() === s);
  if (exact) return { value: exact, issue: exact !== String(raw).trim() ? 'stage case fixed' : undefined };
  if (STAGE_SYNONYMS[s]) return { value: STAGE_SYNONYMS[s], issue: `stage "${raw}" mapped to ${STAGE_SYNONYMS[s]}` };
  // Typo tolerance: accept a close spelling (edit distance <= 2) of a known stage word.
  let best = null;
  for (const [word, stage] of Object.entries({ ...Object.fromEntries(STAGES.map((x) => [x.toLowerCase(), x])), ...STAGE_SYNONYMS })) {
    const d = editDistance(s, word);
    if (d <= 2 && (!best || d < best.d)) best = { d, stage };
  }
  if (best) return { value: best.stage, issue: `stage "${raw}" looks like a typo, mapped to ${best.stage}` };
  return { value: 'Applied', issue: `unknown stage "${raw}" defaulted to Applied` };
}

export function cleanSkills(raw) {
  const list = String(raw ?? '').split(/[,;|/]/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  return { value: [...new Set(list)] };
}

// ---- main entry: parse -> clean -> dedupe. Pure: touches no store. ----
export function cleanCandidatesCSV(csvText, { knownJobTitles = [] } = {}) {
  const table = parseCSV(csvText);
  const report = { totalRows: 0, imported: 0, merged: 0, skipped: 0, newJobs: [], issues: [] };
  if (table.length < 2) {
    report.issues.push({ row: 0, field: 'file', problem: 'no data rows found', action: 'nothing imported' });
    return { rows: [], report };
  }
  const cols = mapHeaders(table[0]);
  if (cols.name === undefined) {
    report.issues.push({ row: 0, field: 'header', problem: 'no name column found', action: 'nothing imported' });
    return { rows: [], report };
  }
  const get = (r, f) => (cols[f] === undefined ? '' : r[cols[f]] ?? '');

  const out = [];
  const byKey = new Map();
  const jobTitles = new Map(knownJobTitles.map((t) => [t.toLowerCase(), t]));

  table.slice(1).forEach((r, i) => {
    const rowNo = i + 2; // spreadsheet row number (header is row 1)
    report.totalRows++;
    const note = (field, problem, action) => report.issues.push({ row: rowNo, field, problem, action });

    const name = cleanName(get(r, 'name'));
    if (!name.value) { report.skipped++; note('name', 'missing name', 'row skipped'); return; }
    if (name.issue) note('name', name.issue, `-> ${name.value}`);

    const email = cleanEmail(get(r, 'email'));
    if (email.issue) note('email', email.issue, email.value ? `-> ${email.value}` : 'cleared');
    const phone = cleanPhone(get(r, 'phone'));
    if (phone.issue) note('phone', phone.issue, phone.value ? `-> ${phone.value}` : 'cleared');
    const notice = parseNotice(get(r, 'notice'));
    if (notice.issue) note('notice', notice.issue, notice.value !== null ? `-> ${notice.value} days` : 'cleared');
    const stage = cleanStage(get(r, 'stage'));
    if (stage.issue) note('stage', stage.issue, `-> ${stage.value}`);
    const skills = cleanSkills(get(r, 'skills'));

    let jobTitle = String(get(r, 'job')).replace(/\s+/g, ' ').trim();
    if (jobTitle) {
      const known = jobTitles.get(jobTitle.toLowerCase());
      if (known) jobTitle = known;
      else {
        jobTitles.set(jobTitle.toLowerCase(), jobTitle);
        report.newJobs.push(jobTitle);
        note('job', `job "${jobTitle}" does not exist yet`, 'will be created');
      }
    }

    const rec = {
      name: name.value, email: email.value, phone: phone.value,
      jobTitle: jobTitle || null, stage: stage.value, noticeDays: notice.value,
      skills: skills.value, notes: get(r, 'notes').trim() ? [get(r, 'notes').trim()] : [],
    };

    // Duplicate detection: same email, else same name + phone.
    const key = rec.email || (rec.phone ? `${rec.name.toLowerCase()}|${rec.phone}` : null);
    if (key && byKey.has(key)) {
      const first = byKey.get(key);
      for (const f of ['phone', 'jobTitle', 'noticeDays']) if (first[f] == null && rec[f] != null) first[f] = rec[f];
      first.skills = [...new Set([...first.skills, ...rec.skills])];
      first.notes.push(...rec.notes);
      first.stage = rec.stage; // later row wins on stage: it is the more recent update
      report.merged++;
      note('row', `duplicate of ${first.email || first.name}`, 'merged into the earlier row');
      return;
    }
    if (key) byKey.set(key, rec);
    out.push(rec);
  });

  report.imported = out.length;
  report.newJobs = [...new Set(report.newJobs)];
  return { rows: out, report };
}
