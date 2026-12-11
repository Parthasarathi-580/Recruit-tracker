import secrets

from django.conf import settings
from django.db import models

STAGES = ["Applied", "Screening", "Interview", "Offer", "Hired", "Rejected"]


def _new_id(prefix):
    return f"{prefix}_{secrets.token_hex(4)}"


# Short readable string ids (cand_1a2b3c4d). The chatbot cites these, so they stay human-friendly.
# Named functions (not lambdas) because Django must be able to write them into migrations.
def job_id():
    return _new_id("job")


def cand_id():
    return _new_id("cand")


def doc_id():
    return _new_id("doc")


def act_id():
    return _new_id("act")


class Job(models.Model):
    id = models.CharField(primary_key=True, max_length=20, default=job_id, editable=False)
    title = models.CharField(max_length=200)
    department = models.CharField(max_length=200, blank=True, default="")
    status = models.CharField(max_length=10, default="open")  # open | closed
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at"]

    def to_dict(self):
        return {"id": self.id, "title": self.title, "department": self.department,
                "status": self.status, "createdAt": self.created_at.isoformat()}


class UserRole(models.Model):
    ROLES = [(role, role.title()) for role in ("viewer", "recruiter", "admin")]

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="role_profile")
    role = models.CharField(max_length=20, choices=ROLES, default="recruiter")

    def __str__(self):
        return f"{self.user.username} ({self.role})"


class Candidate(models.Model):
    id = models.CharField(primary_key=True, max_length=20, default=cand_id, editable=False)
    name = models.CharField(max_length=200)
    email = models.EmailField(null=True, blank=True, unique=True)  # NULLs do not collide in a unique column
    phone = models.CharField(max_length=20, null=True, blank=True)
    job = models.ForeignKey(Job, null=True, blank=True, on_delete=models.PROTECT, related_name="candidates")
    stage = models.CharField(max_length=20, default="Applied")
    notice_days = models.PositiveIntegerField(null=True, blank=True)  # null = unknown (NOT "soon")
    skills = models.JSONField(default=list, blank=True)
    notes = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["created_at"]

    def to_dict(self):
        return {"id": self.id, "name": self.name, "email": self.email, "phone": self.phone,
                "jobId": self.job_id, "stage": self.stage, "noticeDays": self.notice_days,
                "skills": self.skills, "notes": self.notes,
                "createdAt": self.created_at.isoformat(), "updatedAt": self.updated_at.isoformat()}


class Document(models.Model):
    id = models.CharField(primary_key=True, max_length=20, default=doc_id, editable=False)
    name = models.CharField(max_length=255, unique=True)  # uploading the same name replaces it
    text = models.TextField()
    uploaded_at = models.DateTimeField(auto_now_add=True)

    def to_dict(self):
        return {"id": self.id, "name": self.name, "chars": len(self.text), "uploadedAt": self.uploaded_at.isoformat()}


class PendingAction(models.Model):
    """A change the chatbot PROPOSED. It does nothing until a human confirms it."""
    id = models.CharField(primary_key=True, max_length=20, default=act_id, editable=False)
    type = models.CharField(max_length=20)  # move_stage | add_note
    candidate = models.ForeignKey(Candidate, on_delete=models.CASCADE, related_name="pending_actions")
    payload = models.JSONField(default=dict)
    summary = models.CharField(max_length=500)
    status = models.CharField(max_length=10, default="pending")  # pending | confirmed | rejected
    proposed_by = models.CharField(max_length=20)
    created_at = models.DateTimeField(auto_now_add=True)
    resolved_at = models.DateTimeField(null=True, blank=True)

    def to_dict(self):
        return {"id": self.id, "type": self.type, "candidateId": self.candidate_id, "payload": self.payload,
                "summary": self.summary, "status": self.status, "proposedBy": self.proposed_by}


class AuditLog(models.Model):
    at = models.DateTimeField(auto_now_add=True)
    action = models.ForeignKey(PendingAction, null=True, on_delete=models.SET_NULL)
    type = models.CharField(max_length=20)
    candidate_id = models.CharField(max_length=20)
    by_role = models.CharField(max_length=20)
    before = models.CharField(max_length=200, null=True, blank=True)
    payload = models.JSONField(default=dict)
    via = models.CharField(max_length=20, default="chatbot")

    class Meta:
        ordering = ["at"]

    def to_dict(self):
        return {"at": self.at.isoformat(), "actionId": self.action_id, "type": self.type,
                "candidateId": self.candidate_id, "by": self.by_role, "before": self.before,
                "payload": self.payload, "via": self.via}
