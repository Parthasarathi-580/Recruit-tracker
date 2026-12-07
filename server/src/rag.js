// Document search. Deliberately simple keyword retrieval (TF-IDF style) with no
// embeddings: for a handful of policy documents it is easy to explain and debug,
// and it has a clear "found nothing" outcome, which the chatbot needs for
// saying "I don't know".

const STOP = new Set(
  'a an and are as at be by can do does for from has have how i if in is it its me my of on or our should that the their them this to was we what when where which who whom will with you your'.split(' ')
);

export function tokenize(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !STOP.has(t))
    .map((t) => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t)); // crude plural stemming
}

// Split a document into chunks at markdown headings or blank lines.
// Each chunk remembers its section heading so answers can cite "policy.md > Joining soon".
export function chunkDocument(doc) {
  const chunks = [];
  let section = 'Intro';
  let buf = [];
  const flush = () => {
    const text = buf.join('\n').trim();
    if (text) chunks.push({ docId: doc.id, source: doc.name, section, text });
    buf = [];
  };
  for (const line of doc.text.split(/\r?\n/)) {
    const h = line.match(/^#{1,6}\s+(.*)/);
    if (h) { flush(); section = h[1].trim(); }
    else if (line.trim() === '') flush();
    else buf.push(line);
  }
  flush();
  return chunks;
}

export function searchDocuments(documents, query, { limit = 3, minCoverage = 0.5 } = {}) {
  const qTokens = [...new Set(tokenize(query))];
  if (qTokens.length === 0) return [];
  const chunks = documents.flatMap(chunkDocument);
  if (chunks.length === 0) return [];

  const chunkTokens = chunks.map((c) => tokenize(`${c.section} ${c.text}`));
  const df = new Map();
  for (const toks of chunkTokens) for (const t of new Set(toks)) df.set(t, (df.get(t) || 0) + 1);

  const scored = chunks.map((chunk, i) => {
    const toks = chunkTokens[i];
    let score = 0;
    let matched = 0;
    for (const q of qTokens) {
      const tf = toks.filter((t) => t === q).length;
      if (tf > 0) {
        matched++;
        score += (1 + Math.log(tf)) * Math.log(1 + chunks.length / (df.get(q) || 1));
      }
    }
    return { chunk, score, coverage: matched / qTokens.length };
  });

  // Coverage gate: at least half of the meaningful query words must appear in the
  // chunk. Without it, one common word would make unrelated questions "match".
  return scored
    .filter((s) => s.coverage >= minCoverage)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ chunk, score }) => ({
      ref: `${chunk.source}#${chunk.section}`,
      source: chunk.source,
      section: chunk.section,
      text: chunk.text,
      score: Number(score.toFixed(2)),
    }));
}
