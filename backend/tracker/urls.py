from django.urls import path

from . import views

urlpatterns = [
    path("auth/csrf", views.auth_csrf),
    path("auth/register", views.auth_register),
    path("auth/login", views.auth_login),
    path("auth/logout", views.auth_logout),
    path("auth/me", views.auth_me),
    path("meta", views.meta),
    path("jobs", views.jobs),
    path("jobs/<str:job_id>", views.job_detail),
    path("candidates", views.candidates),
    path("candidates/<str:cand_id>", views.candidate_detail),
    path("candidates/<str:cand_id>/stage", views.candidate_stage),
    path("import/sample", views.import_sample),
    path("import/candidates", views.import_candidates),
    path("documents", views.documents),
    path("documents/<str:doc_id>", views.document_detail),
    path("chat", views.chat),
    path("actions/<str:action_id>/confirm", views.action_confirm),
    path("actions/<str:action_id>/reject", views.action_reject),
    path("audit", views.audit),
]
