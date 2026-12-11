"""REST API. Plain Django views returning JSON in the same shape the React client expects.
Every write checks permissions on the server via permissions.py."""
import json
from functools import wraps
from pathlib import Path

from django.conf import settings
from django.contrib.auth import authenticate, get_user_model, login, logout
from django.db import transaction
from django.http import FileResponse, Http404, HttpResponse, JsonResponse
from django.views.decorators.csrf import ensure_csrf_cookie

from . import agent as agent_module
from .actions import confirm_action, reject_action
from .cleaning import EMAIL_RE, clean_candidates_csv
from .forms import RegistrationForm
from .models import STAGES, AuditLog, Candidate, Document, Job, UserRole
from .permissions import ROLES, can, check_stage_move, role_for_user

DATA_DIR = Path(__file__).resolve().parent / "data"


def err(message, status=400):
    return JsonResponse({"error": message}, status=status)


def api(view=None, *, require_auth=True):
    """Parse JSON and require a logged-in user for application endpoints."""
    def decorate(func):
        @wraps(func)
        def wrapper(request, *args, **kwargs):
            if require_auth and not request.user.is_authenticated:
                return err("Authentication required", 401)
            request.json = {}
            if request.body:
                try:
                    body = json.loads(request.body)
                except ValueError:
                    return err("Request body is not valid JSON")
                request.json = body if isinstance(body, dict) else {}
            return func(request, *args, **kwargs)
        return wrapper
    return decorate(view) if view else decorate


def forbid(request, permission):
    """Returns a 403 response if the role lacks the permission, else None."""
    if can(request.role, permission):
        return None
    return err(f'Role "{request.role}" lacks permission: {permission}', 403)


def not_allowed():
    return err("Method not allowed", 405)


def _notice(value):
    return None if value is None or value == "" else int(value)


# ---------------- authentication ----------------
def _auth_user_data(user):
    return {"username": user.get_username(), "role": role_for_user(user)}


@ensure_csrf_cookie
def auth_csrf(request):
    if request.method != "GET":
        return not_allowed()
    return JsonResponse({"ok": True})


@api(require_auth=False)
def auth_register(request):
    if request.method != "POST":
        return not_allowed()
    form = RegistrationForm(request.json)
    if not form.is_valid():
        errors = {
            field: [str(message) for message in messages]
            for field, messages in form.errors.items()
        }
        return JsonResponse({"error": "Please correct the registration details.", "errors": errors}, status=400)
    with transaction.atomic():
        user = form.save()
        UserRole.objects.create(user=user, role="recruiter")
    login(request, user)
    return JsonResponse({"user": _auth_user_data(user)}, status=201)


@api(require_auth=False)
def auth_login(request):
    if request.method != "POST":
        return not_allowed()
    username = str(request.json.get("username", "")).strip()
    password = request.json.get("password", "")
    if not username or not isinstance(password, str) or not password:
        return err("Username and password are required.")
    user = authenticate(request, username=username, password=password)
    if user is None:
        return err("Invalid username or password.", 401)
    login(request, user)
    return JsonResponse({"user": _auth_user_data(user)})


@api(require_auth=False)
def auth_logout(request):
    if request.method != "POST":
        return not_allowed()
    logout(request)
    return JsonResponse({"ok": True})


@api(require_auth=False)
def auth_me(request):
    if request.method != "GET":
        return not_allowed()
    if not request.user.is_authenticated:
        return JsonResponse({"user": None})
    return JsonResponse({"user": _auth_user_data(request.user)})


# ---------------- meta ----------------
@api
def meta(request):
    return JsonResponse({"stages": STAGES, "roles": ROLES, "role": request.role,
                         "llm": "claude" if agent_module.has_llm() else "offline-rules"})


# ---------------- jobs ----------------
@api
def jobs(request):
    if request.method == "GET":
        return JsonResponse([j.to_dict() for j in Job.objects.all()], safe=False)
    if request.method == "POST":
        if (d := forbid(request, "write")):
            return d
        title = str(request.json.get("title", "")).strip()
        if not title:
            return err("title is required")
        if Job.objects.filter(title__iexact=title).exists():
            return err("A job with that title already exists", 409)
        job = Job.objects.create(title=title, department=request.json.get("department") or "",
                                 status=request.json.get("status") or "open")
        return JsonResponse(job.to_dict(), status=201)
    return not_allowed()


@api
def job_detail(request, job_id):
    try:
        job = Job.objects.get(pk=job_id)
    except Job.DoesNotExist:
        return err("Job not found", 404)
    if request.method == "PUT":
        if (d := forbid(request, "write")):
            return d
        for field in ("title", "department", "status"):
            if field in request.json:
                setattr(job, field, request.json[field])
        job.save()
        return JsonResponse(job.to_dict())
    if request.method == "DELETE":
        if (d := forbid(request, "delete")):
            return d
        if job.candidates.exists():
            return err("Job still has candidates; move or delete them first", 409)
        job.delete()
        return HttpResponse(status=204)
    return not_allowed()


# ---------------- candidates ----------------
def validate_candidate(body, partial):
    if not partial and not str(body.get("name") or "").strip():
        return "name is required"
    if "stage" in body and body["stage"] not in STAGES:
        return f"stage must be one of {', '.join(STAGES)}"
    if body.get("email") and not EMAIL_RE.match(body["email"]):
        return "email is not valid"
    if body.get("noticeDays") not in (None, ""):
        try:
            if int(body["noticeDays"]) < 0:
                raise ValueError
        except (TypeError, ValueError):
            return "noticeDays must be 0 or more"
    if body.get("jobId") and not Job.objects.filter(pk=body["jobId"]).exists():
        return "jobId does not exist"
    return None


@api
def candidates(request):
    if request.method == "GET":
        qs = Candidate.objects.all()
        p = request.GET
        if p.get("jobId"):
            qs = qs.filter(job_id=p["jobId"])
        if p.get("stage"):
            qs = qs.filter(stage=p["stage"])
        rows = list(qs)
        if p.get("q"):
            needle = p["q"].lower()
            rows = [c for c in rows if needle in f"{c.name} {c.email or ''} {' '.join(c.skills)}".lower()]
        return JsonResponse([c.to_dict() for c in rows], safe=False)

    if request.method == "POST":
        if (d := forbid(request, "write")):
            return d
        body = request.json
        if (e := validate_candidate(body, partial=False)):
            return err(e)
        if body.get("stage"):
            ok, reason = check_stage_move(request.role, body["stage"])
            if not ok:
                return err(reason, 403)
        email = body["email"].lower() if body.get("email") else None
        if email and Candidate.objects.filter(email=email).exists():
            return err("A candidate with that email already exists", 409)
        c = Candidate.objects.create(
            name=body["name"].strip(), email=email, phone=body.get("phone") or None,
            job_id=body.get("jobId") or None, stage=body.get("stage") or "Applied",
            notice_days=_notice(body.get("noticeDays")), skills=body.get("skills") or [],
            notes=body.get("notes") or [])
        return JsonResponse(c.to_dict(), status=201)
    return not_allowed()


@api
def candidate_detail(request, cand_id):
    try:
        c = Candidate.objects.get(pk=cand_id)
    except Candidate.DoesNotExist:
        return err("Candidate not found", 404)

    if request.method == "GET":
        return JsonResponse(c.to_dict())

    if request.method == "PUT":
        if (d := forbid(request, "write")):
            return d
        body = request.json
        if (e := validate_candidate(body, partial=True)):
            return err(e)
        if "stage" in body and body["stage"] != c.stage:
            ok, reason = check_stage_move(request.role, body["stage"])
            if not ok:
                return err(reason, 403)
        if body.get("email"):
            email = body["email"].lower()
            if Candidate.objects.filter(email=email).exclude(pk=c.pk).exists():
                return err("A candidate with that email already exists", 409)
            c.email = email
        elif "email" in body:
            c.email = None
        for field, attr in (("name", "name"), ("phone", "phone"), ("stage", "stage"),
                            ("skills", "skills"), ("notes", "notes")):
            if field in body:
                setattr(c, attr, body[field])
        if "jobId" in body:
            c.job_id = body["jobId"] or None
        if "noticeDays" in body:
            c.notice_days = _notice(body["noticeDays"])
        c.save()
        return JsonResponse(c.to_dict())

    if request.method == "DELETE":
        if (d := forbid(request, "delete")):
            return d
        c.delete()
        return HttpResponse(status=204)
    return not_allowed()


@api
def candidate_stage(request, cand_id):
    if request.method != "PATCH":
        return not_allowed()
    try:
        c = Candidate.objects.get(pk=cand_id)
    except Candidate.DoesNotExist:
        return err("Candidate not found", 404)
    stage = request.json.get("stage")
    if stage not in STAGES:
        return err(f"stage must be one of {', '.join(STAGES)}")
    ok, reason = check_stage_move(request.role, stage)
    if not ok:
        return err(reason, 403)
    c.stage = stage
    c.save()
    return JsonResponse(c.to_dict())


# ---------------- messy CSV import ----------------
@api
def import_sample(request):
    return HttpResponse((DATA_DIR / "messy_candidates.csv").read_text(encoding="utf-8"), content_type="text/csv")


@api
def import_candidates(request):
    """dryRun=true -> only returns the cleaning report so the user can review it first."""
    if request.method != "POST":
        return not_allowed()
    if (d := forbid(request, "import")):
        return d
    csv_text, dry_run = request.json.get("csv"), request.json.get("dryRun")
    if not csv_text or not isinstance(csv_text, str):
        return err("csv text is required")

    rows, report = clean_candidates_csv(csv_text, known_job_titles=[j.title for j in Job.objects.all()])
    if dry_run:
        return JsonResponse({"dryRun": True, "report": report, "preview": rows})

    # Imported Offer/Hired stages follow the same permission rule as manual moves.
    for r in rows:
        if r["stage"] in ("Offer", "Hired") and not check_stage_move(request.role, r["stage"])[0]:
            report["issues"].append({"row": "-", "field": "stage", "problem": f'{r["name"]}: "{r["stage"]}" needs admin',
                                     "action": "imported as Interview instead"})
            r["stage"] = "Interview"

    created = updated = 0
    with transaction.atomic():
        for r in rows:
            job = None
            if r["job_title"]:
                job = Job.objects.filter(title__iexact=r["job_title"]).first() or Job.objects.create(title=r["job_title"])
            # Match an existing person by email; with no email, fall back to name + phone
            # (same rule the cleaner uses for duplicates inside one file). No key -> treated as new.
            if r["email"]:
                existing = Candidate.objects.filter(email=r["email"]).first()
            elif r["phone"]:
                existing = Candidate.objects.filter(name=r["name"], phone=r["phone"]).first()
            else:
                existing = None
            fields = dict(name=r["name"], email=r["email"], phone=r["phone"], job=job, stage=r["stage"],
                          notice_days=r["notice_days"], skills=r["skills"])
            if existing:
                for k, v in fields.items():
                    setattr(existing, k, v)
                existing.notes = [*existing.notes, *r["notes"]]
                existing.save()
                updated += 1
            else:
                Candidate.objects.create(notes=r["notes"], **fields)
                created += 1
    return JsonResponse({"dryRun": False, "report": report, "created": created, "updated": updated})


# ---------------- documents ----------------
@api
def documents(request):
    if request.method == "GET":
        return JsonResponse([d.to_dict() for d in Document.objects.all()], safe=False)
    if request.method == "POST":
        if (d := forbid(request, "documents")):
            return d
        name, text = str(request.json.get("name") or "").strip(), str(request.json.get("text") or "")
        if not name or not text.strip():
            return err("name and non-empty text are required")
        doc, _ = Document.objects.update_or_create(name=name, defaults={"text": text})
        return JsonResponse({"id": doc.id, "name": doc.name, "chars": len(doc.text)}, status=201)
    return not_allowed()


@api
def document_detail(request, doc_id):
    if request.method != "DELETE":
        return not_allowed()
    if (d := forbid(request, "documents")):
        return d
    deleted, _ = Document.objects.filter(pk=doc_id).delete()
    return HttpResponse(status=204) if deleted else err("Document not found", 404)


# ---------------- chatbot + safe actions ----------------
@api
def chat(request):
    if request.method != "POST":
        return not_allowed()
    message = str(request.json.get("message") or "").strip()
    if not message:
        return err("message is required")
    history = request.json.get("history")
    return JsonResponse(agent_module.run_agent(request.role, message, history if isinstance(history, list) else []))


@api
def action_confirm(request, action_id):
    if request.method != "POST":
        return not_allowed()
    status, body = confirm_action(action_id, request.role)
    return JsonResponse(body, status=status)


@api
def action_reject(request, action_id):
    if request.method != "POST":
        return not_allowed()
    status, body = reject_action(action_id)
    return JsonResponse(body, status=status)


@api
def audit(request):
    if (d := forbid(request, "write")):
        return d
    return JsonResponse([a.to_dict() for a in AuditLog.objects.all()], safe=False)


# ---------------- built React app (single-process deploy) ----------------
def spa(request, path=""):
    index = Path(settings.CLIENT_DIST) / "index.html"
    if not index.exists():
        raise Http404("Frontend not built. Run `npm run build` in client/, or use the Vite dev server.")
    return FileResponse(open(index, "rb"), content_type="text/html")
