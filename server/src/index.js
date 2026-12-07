import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.js';
import { createApp } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataFile = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'db.json');
const store = createStore(dataFile);

// First run only: seed the sample hiring policy so the chatbot has a document
// to search. Candidates are NOT seeded: loading the messy CSV is part of the demo.
if (store.isEmpty()) {
  store.addDocument({ name: 'policy.md', text: fs.readFileSync(path.join(__dirname, '..', 'data', 'policy.md'), 'utf8') });
  for (const t of ['Backend Engineer', 'Frontend Developer', 'Data Analyst', 'DevOps Engineer']) store.createJob({ title: t, department: 'Engineering' });
}

const port = Number(process.env.PORT || 4000);
createApp({ store }).listen(port, () => console.log(`API on http://localhost:${port}`));
