"""Document search. Deliberately simple keyword retrieval (TF-IDF style), no embeddings:
for a handful of policy documents it is easy to explain and debug, and it has a clear
"found nothing" outcome, which the chatbot needs in order to say "I don't know"."""
import math
import re

STOP = set("a an and are as at be by can do does for from has have how i if in is it its me my of on or our "
           "should that the their them this to was we what when where which who whom will with you your".split())


def tokenize(text):
    words = re.sub(r"[^a-z0-9\s]", " ", str(text).lower()).split()
    words = [w for w in words if w not in STOP]
    return [w[:-1] if len(w) > 3 and w.endswith("s") else w for w in words]  # crude plural stemming


def chunk_document(doc):
    """Split at markdown headings / blank lines. Each chunk remembers its section for citations."""
    chunks, section, buf = [], "Intro", []

    def flush():
        text = "\n".join(buf).strip()
        if text:
            chunks.append({"source": doc.name, "section": section, "text": text})
        buf.clear()

    for line in doc.text.splitlines():
        h = re.match(r"^#{1,6}\s+(.*)", line)
        if h:
            flush()
            section = h.group(1).strip()
        elif not line.strip():
            flush()
        else:
            buf.append(line)
    flush()
    return chunks


def search_documents(documents, query, limit=3, min_coverage=0.5):
    q_tokens = list(dict.fromkeys(tokenize(query)))
    if not q_tokens:
        return []
    chunks = [c for d in documents for c in chunk_document(d)]
    if not chunks:
        return []
    chunk_tokens = [tokenize(f"{c['section']} {c['text']}") for c in chunks]
    df = {}
    for toks in chunk_tokens:
        for t in set(toks):
            df[t] = df.get(t, 0) + 1

    scored = []
    for chunk, toks in zip(chunks, chunk_tokens):
        score, matched = 0.0, 0
        for q in q_tokens:
            tf = toks.count(q)
            if tf:
                matched += 1
                score += (1 + math.log(tf)) * math.log(1 + len(chunks) / df[q])
        scored.append((chunk, score, matched / len(q_tokens)))

    # Coverage gate: at least half of the meaningful query words must appear in the chunk.
    # Without it, one common word would make unrelated questions "match".
    hits = sorted((s for s in scored if s[2] >= min_coverage), key=lambda s: -s[1])[:limit]
    return [{"ref": f"{c['source']}#{c['section']}", "source": c["source"], "section": c["section"],
             "text": c["text"], "score": round(score, 2)} for c, score, _ in hits]
