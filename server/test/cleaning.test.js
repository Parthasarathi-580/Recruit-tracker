import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cleanName, cleanEmail, cleanPhone, parseNotice, cleanStage, parseCSV, cleanCandidatesCSV } from '../src/cleaning.js';

test('names are trimmed, re-cased and un-flipped', () => {
  assert.equal(cleanName('  priya   SHARMA ').value, 'Priya Sharma');
  assert.equal(cleanName('Rao, Arjun').value, 'Arjun Rao');
  assert.equal(cleanName('   ').value, null);
});

test('emails: lowercased, invalid ones cleared with an issue', () => {
  assert.equal(cleanEmail(' A@B.com ').value, 'a@b.com');
  const bad = cleanEmail('sneha@example');
  assert.equal(bad.value, null);
  assert.match(bad.issue, /invalid/);
});

test('phones are normalised to +<country><number>; junk is cleared', () => {
  assert.equal(cleanPhone('98765 43210').value, '+919876543210');
  assert.equal(cleanPhone('+91-99887-76655').value, '+919988776655');
  assert.equal(cleanPhone('12345').value, null);
});

test('notice periods become days', () => {
  assert.equal(parseNotice('2 weeks').value, 14);
  assert.equal(parseNotice('1 month').value, 30);
  assert.equal(parseNotice('2 months').value, 60);
  assert.equal(parseNotice('immediate').value, 0);
  assert.equal(parseNotice('45').value, 45);
  assert.equal(parseNotice('whenever').value, null);
});

test('stages: synonyms and typos map to real stages', () => {
  assert.equal(cleanStage('Intrvw').value, 'Interview');
  assert.equal(cleanStage('Offered').value, 'Offer');
  assert.equal(cleanStage('Rejcted').value, 'Rejected');
  assert.equal(cleanStage('').value, 'Applied');
});

test('CSV parser handles quoted commas and escaped quotes', () => {
  const rows = parseCSV('a,b\n"x, y","say ""hi"""\n');
  assert.deepEqual(rows[1], ['x, y', 'say "hi"']);
});

test('sample messy file: duplicate merged, nameless row skipped, issues reported', () => {
  const csv = fs.readFileSync(new URL('../data/messy_candidates.csv', import.meta.url), 'utf8');
  const { rows, report } = cleanCandidatesCSV(csv);
  assert.equal(report.totalRows, 13);
  assert.equal(report.skipped, 1);
  assert.equal(report.merged, 1);
  assert.equal(rows.length, 11);
  const vikram = rows.find((r) => r.name === 'Vikram Singh');
  assert.equal(vikram.stage, 'Interview'); // later duplicate row wins on stage
  assert.ok(vikram.notes.some((n) => /phone screen/.test(n)));
  assert.ok(report.issues.length > 10);
});
