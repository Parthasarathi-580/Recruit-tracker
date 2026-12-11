"""The chatbot's tools. Read tools return live data; propose_* tools only create a pending
action. Nothing here can change a candidate directly.

Every result carries `ref` ids. The agent must cite them as [C:<id>] (candidate) or
[D:<doc>#<section>] (document), and the server later checks each citation really came
from a tool result (see agent.verify_citations).
"""
from dataclasses import dataclass, field

from .actions import propose_action
from .models import STAGES, Candidate, Document, Job
from .rag import search_documents


@dataclass
class ToolContext:
    role: str
    proposals: list = field(default_factory=list)   # PendingAction objects created this turn
    refs: set = field(default_factory=set)          # citation refs that tools actually returned


TOOL_DEFS = [
    {
        "name": "list_candidates",
        "description": "List candidates from live data. Optional filters: stage, jobTitle, maxNoticeDays "
                       "(notice period in days, 0 = immediate). Rejected candidates are excluded unless includeRejected is true.",
        "input_schema": {"type": "object", "properties": {
            "stage": {"type": "string", "enum": STAGES}, "jobTitle": {"type": "string"},
            "maxNoticeDays": {"type": "number"}, "includeRejected": {"type": "boolean"}}},
    },
    {
        "name": "get_candidate",
        "description": "Get full details of one candidate by id or by (part of) their name.",
        "input_schema": {"type": "object", "properties": {"idOrName": {"type": "string"}}, "required": ["idOrName"]},
    },
    {
        "name": "list_jobs",
        "description": "List jobs with how many candidates are in each stage.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "search_documents",
        "description": "Search uploaded documents (policies, guidelines). Returns matching passages with refs, "
                       "or an empty list if nothing relevant exists.",
        "input_schema": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]},
    },
    {
        "name": "propose_stage_change",
        "description": "PROPOSE moving a candidate to a new stage. This does not change anything: "
                       "the user must confirm it in the UI first.",
        "input_schema": {"type": "object", "properties": {
            "candidateId": {"type": "string"}, "newStage": {"type": "string", "enum": STAGES}},
            "required": ["candidateId", "newStage"]},
    },
    {
        "name": "propose_add_note",
        "description": "PROPOSE adding a note to a candidate. Needs user confirmation before it is saved.",
        "input_schema": {"type": "object", "properties": {
            "candidateId": {"type": "string"}, "text": {"type": "string"}}, "required": ["candidateId", "text"]},
    },
]


def _view(c):
    return {"ref": f"C:{c.id}", "id": c.id, "name": c.name, "job": c.job.title if c.job else None,
            "stage": c.stage, "noticeDays": c.notice_days, "skills": c.skills, "notes": c.notes}


def find_candidate(id_or_name):
    q = str(id_or_name).strip().lower()
    cands = list(Candidate.objects.select_related("job"))
    return (next((c for c in cands if c.id == id_or_name), None)
            or next((c for c in cands if c.name.lower() == q), None)
            or next((c for c in cands if q in c.name.lower()), None))


def run_tool(name, args, ctx):
    """Returns plain JSON-able data for the model. Valid citation refs are recorded in ctx.refs."""
    if name == "list_candidates":
        qs = Candidate.objects.select_related("job")
        if not args.get("includeRejected"):
            qs = qs.exclude(stage="Rejected")
        if args.get("stage"):
            qs = qs.filter(stage=args["stage"])
        if args.get("jobTitle"):
            qs = qs.filter(job__title__icontains=args["jobTitle"])
        if isinstance(args.get("maxNoticeDays"), (int, float)):
            # unknown notice (NULL) is NOT treated as "soon": we don't know, so we leave it out
            qs = qs.filter(notice_days__isnull=False, notice_days__lte=args["maxNoticeDays"])
            qs = qs.order_by("notice_days", "name")
        out = [_view(c) for c in qs]
        ctx.refs.update(c["ref"] for c in out)
        return {"count": len(out), "candidates": out}

    if name == "get_candidate":
        c = find_candidate(args.get("idOrName", ""))
        if not c:
            return {"error": f'No candidate matches "{args.get("idOrName")}".'}
        ctx.refs.add(f"C:{c.id}")
        return _view(c)

    if name == "list_jobs":
        result = []
        for j in Job.objects.all():
            cands = list(j.candidates.all())
            result.append({"id": j.id, "title": j.title, "status": j.status, "total": len(cands),
                           "byStage": {s: sum(1 for c in cands if c.stage == s) for s in STAGES}})
        return result

    if name == "search_documents":
        hits = search_documents(list(Document.objects.all()), args.get("query", ""))
        ctx.refs.update(f"D:{h['ref']}" for h in hits)
        if not hits:
            return {"count": 0, "passages": [], "note": "No relevant passage found in uploaded documents."}
        return {"count": len(hits), "passages": [{"ref": f"D:{h['ref']}", "text": h["text"]} for h in hits]}

    if name in ("propose_stage_change", "propose_add_note"):
        is_move = name == "propose_stage_change"
        action, error = propose_action(
            ctx.role, "move_stage" if is_move else "add_note", args.get("candidateId"),
            {"newStage": args.get("newStage")} if is_move else {"text": args.get("text", "")})
        if error:
            return {"error": error}
        ctx.proposals.append(action)
        return {"status": "proposed", "actionId": action.id, "summary": action.summary,
                "note": "Waiting for the user to confirm. Nothing has changed yet."}

    return {"error": f"Unknown tool {name}"}
