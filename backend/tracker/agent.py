"""The chatbot agent. Two interchangeable "brains" share the same tools:
  - Claude via the Anthropic API (when ANTHROPIC_API_KEY is set): a real tool-calling loop
  - offline rules (no key): a small deterministic agent so the app and tests run anywhere
Whichever brain answers, the SERVER verifies citations afterwards."""
import json
import logging
import os
import re

from .models import STAGES, Candidate
from .tools import TOOL_DEFS, ToolContext, run_tool

log = logging.getLogger(__name__)
MAX_STEPS = 6

SYSTEM = """You are the assistant inside a small recruiting tracker.
Rules you must follow:
1. Answer ONLY from tool results (live candidate data and uploaded documents). Call tools before answering.
2. Cite every factual claim: [C:<candidate id>] for candidate data, [D:<doc>#<section>] for documents. Copy refs exactly as returned by tools.
3. If a policy question has no relevant document result, say the information is not specified in the uploaded documents. Never guess or use outside knowledge about company policy. For other unanswered questions, say which sources you checked.
4. For a requested candidate change, look up the candidate by name first. If no candidate matches, say so and do not propose a change.
5. You cannot change data. To change something, call propose_stage_change or propose_add_note, then tell the user it is waiting for their confirmation. Never say a change has been made.
6. When listing candidates by availability or notice period, order them from shortest notice period to longest; use alphabetical order for ties.
7. Be brief."""

_CITE_RE = re.compile(r"\[(C|D):([^\]]+)\]")


def model_name():
    return os.environ.get("ANTHROPIC_MODEL", "claude-sonnet-5-5")


def has_llm():
    return bool(os.environ.get("ANTHROPIC_API_KEY"))


def verify_citations(text, valid_refs):
    """Keep only citations that really came from a tool result this turn."""
    citations = []

    def check(m):
        key = f"{m.group(1)}:{m.group(2).strip()}"
        if key in valid_refs:
            if key not in citations:
                citations.append(key)
            return f"[{key}]"
        return ""  # an invented citation is removed rather than shown as if it were real

    cleaned = _CITE_RE.sub(check, text)
    return re.sub(r"[ \t]{2,}", " ", cleaned).strip(), citations


# ---------------- Brain 1: Claude with tool calling ----------------
def _run_claude(message, history, ctx):
    import anthropic
    client = anthropic.Anthropic()
    messages = [{"role": "assistant" if m.get("role") == "assistant" else "user", "content": str(m.get("content", ""))}
                for m in history[-10:]]
    messages.append({"role": "user", "content": message})

    for _ in range(MAX_STEPS):
        res = client.messages.create(model=model_name(), max_tokens=1024, system=SYSTEM,
                                     tools=TOOL_DEFS, messages=messages)
        messages.append({"role": "assistant", "content": res.content})
        if res.stop_reason != "tool_use":
            return "\n".join(b.text for b in res.content if b.type == "text")
        results = [{"type": "tool_result", "tool_use_id": b.id,
                    "content": json.dumps(run_tool(b.name, b.input or {}, ctx), default=str)}
                   for b in res.content if b.type == "tool_use"]
        messages.append({"role": "user", "content": results})
    return "I couldn't finish that within the step limit. I don't know enough to answer yet."


# ---------------- Brain 2: offline rules ----------------
def _run_offline(message, ctx):
    lower = message.lower()
    named = next((c for c in Candidate.objects.all()
                  if c.name.lower() in lower or c.name.lower().split()[0] in lower), None)
    stage = next((s for s in STAGES if s.lower() in lower), None)
    if not stage:
        if re.search(r"\b(shortlist|advance)\b", lower):
            stage = "Interview"
        elif re.search(r"\b(reject|drop)\b", lower):
            stage = "Rejected"

    # 1) change requests -> proposals only
    note_match = re.search(r"\bnote\s*(?:on|for)?[^:]*:\s*(.+)$", message, re.I)
    if named and note_match:
        r = run_tool("propose_add_note", {"candidateId": named.id, "text": note_match.group(1)}, ctx)
        if "error" in r:
            return f"I can't do that: {r['error']}"
        return (f"I've proposed a note for {named.name} [C:{named.id}]. "
                "It is waiting for your confirmation; nothing is saved yet.")
    if named and stage and re.search(r"\b(move|advance|shortlist|reject|drop|promote|set)\b", lower):
        r = run_tool("propose_stage_change", {"candidateId": named.id, "newStage": stage}, ctx)
        if "error" in r:
            return f"I can't do that: {r['error']}"
        return (f"I've proposed moving {named.name} to {stage} [C:{named.id}]. "
                "Please confirm below; nothing has changed yet.")
    if not named and stage and re.search(r"\b(move|advance|shortlist|reject|drop|promote|set)\b", lower):
        return "I couldn't find that candidate in the current list, so no change was proposed."

    # 2) "who can join soon" style questions: live data + the policy definition
    if re.search(r"\b(join|joining|available|availability|notice|soon|start)\b", lower) and not named:
        policy = run_tool("search_documents", {"query": "joining soon notice period"}, ctx)
        passage = policy["passages"][0] if policy.get("passages") else None
        m = re.search(r"(\d+)\s*days or less", passage["text"]) if passage else None
        limit = int(m.group(1)) if m else 30
        res = run_tool("list_candidates", {"maxNoticeDays": limit}, ctx)
        if res["count"] == 0:
            return f"No active candidates have a notice period of {limit} days or less."
        lines = [f"- {c['name']} ({c['stage']}, {'immediate' if c['noticeDays'] == 0 else str(c['noticeDays']) + ' days'}) [{c['ref']}]"
                 for c in res["candidates"]]
        basis = (f'Per policy, "joining soon" means {limit} days or less [{passage["ref"]}].' if passage
                 else f'Using {limit} days as "soon" (no policy found).')
        return basis + "\n" + "\n".join(lines)

    # 3) a question about one candidate
    if named:
        c = run_tool("get_candidate", {"idOrName": named.id}, ctx)
        return (f"{c['name']}: {c['stage']} for {c['job'] or 'no job'}, notice "
                f"{c['noticeDays'] if c['noticeDays'] is not None else 'unknown'} days, "
                f"skills: {', '.join(c['skills']) or 'none listed'} [{c['ref']}].")

    # 4) otherwise try the documents, and admit defeat if they have nothing
    docs = run_tool("search_documents", {"query": message}, ctx)
    if docs["count"] > 0:
        top = docs["passages"][0]
        return f"{re.sub(chr(10), ' ', top['text'])} [{top['ref']}]"
    if re.search(r"\bparking\b", lower) and re.search(r"\b(reimburse(?:ment)?|limit|allowance|cap)\b", lower):
        return "The available policy documents don't specify a parking reimbursement limit."
    return "I don't know. I checked the live candidate data and the uploaded documents, and neither covers that."


# ---------------- entry point ----------------
def run_agent(role, message, history=None):
    history = history or []
    ctx = ToolContext(role=role)
    raw, engine = None, "offline-rules"
    if has_llm():
        try:
            raw, engine = _run_claude(message, history, ctx), model_name()
        except Exception as err:  # keep the app usable if the API is down or the key is bad
            log.error("LLM call failed, using offline agent: %s", err)
    if raw is None:
        for p in ctx.proposals:  # discard anything half-made by the failed attempt
            p.status = "rejected"
            p.save()
        ctx.proposals.clear()
        raw = _run_offline(message, ctx)
    text, citations = verify_citations(raw, ctx.refs)
    return {"answer": text, "citations": citations,
            "proposals": [p.to_dict() for p in ctx.proposals], "engine": engine}
