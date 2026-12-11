from django.contrib import admin

from .models import AuditLog, Candidate, Document, Job, PendingAction, UserRole

for model in (Job, Candidate, Document, PendingAction, AuditLog, UserRole):
    admin.site.register(model)
