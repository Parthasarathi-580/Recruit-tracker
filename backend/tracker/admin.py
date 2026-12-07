from django.contrib import admin

from .models import AuditLog, Candidate, Document, Job, PendingAction

for model in (Job, Candidate, Document, PendingAction, AuditLog):
    admin.site.register(model)
