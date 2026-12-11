import json
import os
from pathlib import Path
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import Client
from django.test import SimpleTestCase, TestCase

from .agent import verify_citations
from .cleaning import (clean_candidates_csv, clean_email, clean_name, clean_phone, clean_stage,
                       parse_csv, parse_notice)
from .models import AuditLog, Candidate, Document, Job, UserRole
from .rag import search_documents

DATA = Path(__file__).resolve().parent / "data"
CSV = (DATA / "messy_candidates.csv").read_text(encoding="utf-8")
POLICY = (DATA / "policy.md").read_text(encoding="utf-8")


class CleaningTests(SimpleTestCase):
    def test_names_are_trimmed_recased_and_unflipped(self):
        self.assertEqual(clean_name("  priya   SHARMA ")[0], "Priya Sharma")
        self.assertEqual(clean_name("Rao, Arjun")[0], "Arjun Rao")
        self.assertIsNone(clean_name("   ")[0])

    def test_emails_lowercased_and_invalid_cleared(self):
        self.assertEqual(clean_email(" A@B.com ")[0], "a@b.com")
        value, issue = clean_email("sneha@example")
        self.assertIsNone(value)
        self.assertIn("invalid", issue)

    def test_phones_normalised_and_junk_cleared(self):
        self.assertEqual(clean_phone("98765 43210")[0], "+919876543210")
        self.assertEqual(clean_phone("+91-99887-76655")[0], "+919988776655")
        self.assertIsNone(clean_phone("12345")[0])

    def test_notice_periods_become_days(self):
        self.assertEqual(parse_notice("2 weeks")[0], 14)
        self.assertEqual(parse_notice("1 month")[0], 30)
        self.assertEqual(parse_notice("2 months")[0], 60)
        self.assertEqual(parse_notice("immediate")[0], 0)
        self.assertEqual(parse_notice("45")[0], 45)
        self.assertIsNone(parse_notice("whenever")[0])

    def test_stage_synonyms_and_typos(self):
        self.assertEqual(clean_stage("Intrvw")[0], "Interview")
        self.assertEqual(clean_stage("Offered")[0], "Offer")
        self.assertEqual(clean_stage("Rejcted")[0], "Rejected")
        self.assertEqual(clean_stage("")[0], "Applied")

    def test_csv_parser_handles_quotes(self):
        rows = parse_csv('a,b\n"x, y","say ""hi"""\n')
        self.assertEqual(rows[1], ["x, y", 'say "hi"'])

    def test_sample_file_duplicate_merged_and_issues_reported(self):
        rows, report = clean_candidates_csv(CSV)
        self.assertEqual((report["totalRows"], report["skipped"], report["merged"], len(rows)), (13, 1, 1, 11))
        vikram = next(r for r in rows if r["name"] == "Vikram Singh")
        self.assertEqual(vikram["stage"], "Interview")  # later duplicate row wins on stage
        self.assertTrue(any("phone screen" in n for n in vikram["notes"]))
        self.assertGreater(len(report["issues"]), 10)


class RagTests(TestCase):
    def setUp(self):
        Document.objects.create(name="policy.md", text=POLICY)

    def test_finds_right_passage_and_nothing_for_unrelated(self):
        docs = list(Document.objects.all())
        self.assertEqual(search_documents(docs, "what does joining soon mean")[0]["section"], "Joining soon")
        retention = search_documents(docs, "What happens to rejected candidates data?")
        self.assertEqual(retention[0]["section"], "Data retention")
        self.assertIn("6 months", retention[0]["text"])
        self.assertEqual(search_documents(docs, "parking reimbursement cryptocurrency"), [])


class CitationTests(SimpleTestCase):
    def test_strips_refs_the_tools_never_returned(self):
        text, cites = verify_citations("Real [C:a1] fake [C:zzz] doc [D:policy.md#X]", {"C:a1"})
        self.assertEqual(cites, ["C:a1"])
        self.assertNotIn("zzz", text)
        self.assertNotIn("policy", text)


class ApiTests(TestCase):
    """Runs against the real URL routing with the offline agent (no network, no API key)."""

    @classmethod
    def setUpTestData(cls):
        Document.objects.create(name="policy.md", text=POLICY)
        for t in ("Backend Engineer", "Frontend Developer"):
            Job.objects.create(title=t)
        cls.role_users = {}
        for role in ("viewer", "recruiter", "admin"):
            user = get_user_model().objects.create_user(username=role, password="StrongPass!934")
            UserRole.objects.create(user=user, role=role)
            cls.role_users[role] = user

    def setUp(self):
        patcher = mock.patch.dict(os.environ)
        patcher.start()
        os.environ.pop("ANTHROPIC_API_KEY", None)
        self.addCleanup(patcher.stop)
        r = self.call("POST", "/api/import/candidates", role="admin", body={"csv": CSV})
        self.assertEqual(r.status_code, 200)

    def call(self, method, path, role="recruiter", body=None):
        user = self.role_users.get(role, self.role_users["viewer"])
        self.client.force_login(user)
        return self.client.generic(method, path, json.dumps(body) if body is not None else "",
                                   content_type="application/json")

    def cand(self, name):
        return Candidate.objects.get(name=name)

    def test_api_requires_session_and_ignores_role_header(self):
        self.client.logout()
        response = self.client.get("/api/candidates", HTTP_X_ROLE="admin")
        self.assertEqual(response.status_code, 401)

    def test_existing_account_without_role_profile_is_read_only(self):
        user = get_user_model().objects.create_user(username="legacy-user", password="StrongPass!934")
        self.client.force_login(user)
        self.assertEqual(self.client.get("/api/auth/me").json()["user"]["role"], "viewer")
        self.assertEqual(self.client.get("/api/candidates").status_code, 200)

    def test_registration_creates_recruiter_session_and_logout(self):
        response = self.client.post(
            "/api/auth/register",
            data=json.dumps({
                "username": "new-hire",
                "email": "new-hire@example.com",
                "password1": "StrongPass!934",
                "password2": "StrongPass!934",
            }),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response.json()["user"]["role"], "recruiter")
        user = get_user_model().objects.get(username="new-hire")
        self.assertTrue(user.check_password("StrongPass!934"))
        self.assertEqual(self.client.get("/api/auth/me").json()["user"]["username"], "new-hire")
        self.assertEqual(self.client.get("/api/candidates").status_code, 200)

        self.client.post("/api/auth/logout", data="{}", content_type="application/json")
        self.assertEqual(self.client.get("/api/candidates").status_code, 401)

    def test_login_rejects_invalid_credentials(self):
        response = self.client.post(
            "/api/auth/login",
            data=json.dumps({"username": "recruiter", "password": "wrong"}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 401)

    def test_login_establishes_authenticated_session(self):
        self.client.logout()
        response = self.client.post(
            "/api/auth/login",
            data=json.dumps({"username": "recruiter", "password": "StrongPass!934"}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["user"]["role"], "recruiter")
        self.assertEqual(self.client.get("/api/auth/me").json()["user"]["username"], "recruiter")

    def test_registration_returns_password_validation_errors(self):
        response = self.client.post(
            "/api/auth/register",
            data=json.dumps({
                "username": "weak-user",
                "email": "weak@example.com",
                "password1": "password",
                "password2": "password",
            }),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("password2", response.json()["errors"])
        self.assertFalse(get_user_model().objects.filter(username="weak-user").exists())

    def test_auth_mutations_require_csrf_token(self):
        client = Client(enforce_csrf_checks=True)
        registration = {
            "username": "csrf-user",
            "email": "csrf@example.com",
            "password1": "StrongPass!934",
            "password2": "StrongPass!934",
        }
        rejected = client.post("/api/auth/register", data=json.dumps(registration),
                               content_type="application/json")
        self.assertEqual(rejected.status_code, 403)

        client.get("/api/auth/csrf")
        token = client.cookies["csrftoken"].value
        accepted = client.post("/api/auth/register", data=json.dumps(registration),
                               content_type="application/json", HTTP_X_CSRFTOKEN=token)
        self.assertEqual(accepted.status_code, 201, accepted.content)

    def test_import_dry_run_changes_nothing_real_run_creates(self):
        Candidate.objects.all().delete()
        dry = self.call("POST", "/api/import/candidates", role="admin", body={"csv": CSV, "dryRun": True}).json()
        self.assertTrue(dry["dryRun"])
        self.assertEqual(Candidate.objects.count(), 0)
        real = self.call("POST", "/api/import/candidates", role="admin", body={"csv": CSV}).json()
        self.assertEqual((real["created"], Candidate.objects.count()), (11, 11))
        again = self.call("POST", "/api/import/candidates", role="admin", body={"csv": CSV}).json()
        self.assertEqual((again["created"], again["updated"]), (0, 11))  # re-import updates, never duplicates

    def test_recruiter_import_accepts_offer_and_hired_stages(self):
        Candidate.objects.all().delete()
        self.call("POST", "/api/import/candidates", role="recruiter", body={"csv": CSV})
        self.assertTrue(Candidate.objects.filter(stage__in=["Offer", "Hired"]).exists())

    def test_crud_validation_create_update_delete(self):
        self.assertEqual(self.call("POST", "/api/candidates", body={"name": ""}).status_code, 400)
        job = Job.objects.first()
        r = self.call("POST", "/api/candidates", body={"name": "Test Person", "email": "T@x.com", "jobId": job.id})
        self.assertEqual(r.status_code, 201)
        self.assertEqual(r.json()["email"], "t@x.com")
        cid = r.json()["id"]
        self.assertEqual(self.call("POST", "/api/candidates", body={"name": "Dup", "email": "t@x.com"}).status_code, 409)
        self.assertEqual(self.call("PUT", f"/api/candidates/{cid}", body={"noticeDays": 10}).json()["noticeDays"], 10)
        self.assertEqual(self.call("DELETE", f"/api/candidates/{cid}", role="recruiter").status_code, 403)
        self.assertEqual(self.call("DELETE", f"/api/candidates/{cid}", role="admin").status_code, 204)

    def test_job_with_candidates_cannot_be_deleted(self):
        job = Job.objects.get(title="Backend Engineer")
        self.assertEqual(self.call("DELETE", f"/api/jobs/{job.id}", role="admin").status_code, 409)

    def test_permissions_enforced_by_server(self):
        c = self.cand("Priya Sharma")
        self.assertEqual(self.call("PATCH", f"/api/candidates/{c.id}/stage", role="viewer", body={"stage": "Screening"}).status_code, 403)
        self.assertEqual(self.call("PATCH", f"/api/candidates/{c.id}/stage", role="recruiter", body={"stage": "Offer"}).status_code, 200)
        self.assertEqual(self.call("PATCH", f"/api/candidates/{c.id}/stage", role="recruiter", body={"stage": "Hired"}).status_code, 200)
        self.assertEqual(self.call("PATCH", f"/api/candidates/{c.id}/stage", role="nonsense", body={"stage": "Screening"}).status_code, 403)
        c.refresh_from_db()
        self.assertEqual(c.stage, "Hired")

    def test_chat_joining_soon_uses_live_data_policy_and_valid_citations(self):
        body = self.call("POST", "/api/chat", body={"message": "Who can join soon?"}).json()
        self.assertIn("Sneha Reddy", body["answer"])
        self.assertIn("Priya Sharma", body["answer"])          # 14 days
        self.assertNotIn("Ananya", body["answer"])             # 90 days and rejected
        self.assertNotIn("Tarun", body["answer"])              # unknown notice must not be claimed as soon
        self.assertLess(body["answer"].index("Sneha Reddy"), body["answer"].index("Priya Sharma"))
        self.assertLess(body["answer"].index("Priya Sharma"), body["answer"].index("Divya Menon"))
        self.assertLess(body["answer"].index("Arjun Rao"), body["answer"].index("Meera Iyer"))
        self.assertTrue(any(c.startswith("D:policy.md#Joining soon") for c in body["citations"]))
        self.assertIn(f"C:{self.cand('Priya Sharma').id}", body["citations"])

    def test_chat_reports_missing_parking_limit(self):
        body = self.call("POST", "/api/chat", body={"message": "What is the parking reimbursement limit?"}).json()
        self.assertIn("don't specify a parking reimbursement limit", body["answer"])
        self.assertEqual(body["citations"], [])

    def test_chat_answers_rejected_candidate_retention_from_policy(self):
        body = self.call("POST", "/api/chat", body={"message": "What happens to rejected candidates data?"}).json()
        self.assertIn("6 months", body["answer"])
        self.assertIn("D:policy.md#Data retention", body["citations"])

    def test_propose_changes_nothing_confirm_applies_once(self):
        self.assertEqual(self.cand("Arjun Rao").stage, "Interview")
        chat = self.call("POST", "/api/chat", body={"message": "Please reject Arjun"}).json()
        self.assertEqual(len(chat["proposals"]), 1)
        self.assertEqual(self.cand("Arjun Rao").stage, "Interview")  # nothing happened yet
        aid = chat["proposals"][0]["id"]

        self.assertEqual(self.call("POST", f"/api/actions/{aid}/confirm", role="viewer").status_code, 403)
        self.assertEqual(self.cand("Arjun Rao").stage, "Interview")
        self.assertEqual(self.call("POST", f"/api/actions/{aid}/confirm", role="recruiter").status_code, 200)
        self.assertEqual(self.cand("Arjun Rao").stage, "Rejected")
        self.assertEqual(self.call("POST", f"/api/actions/{aid}/confirm", role="recruiter").status_code, 409)  # no double apply
        self.assertEqual(AuditLog.objects.last().candidate_id, self.cand("Arjun Rao").id)

    def test_rejected_proposal_never_applies(self):
        chat = self.call("POST", "/api/chat", body={"message": "Move Divya to Screening"}).json()
        aid = chat["proposals"][0]["id"]
        self.assertEqual(self.call("POST", f"/api/actions/{aid}/reject").status_code, 200)
        self.assertEqual(self.call("POST", f"/api/actions/{aid}/confirm").status_code, 409)
        self.assertEqual(self.cand("Divya Menon").stage, "Applied")

    def test_chat_does_not_propose_change_for_missing_candidate(self):
        self.cand("Divya Menon").delete()
        chat = self.call("POST", "/api/chat", body={"message": "Move Divya to Screening"}).json()
        self.assertEqual(chat["proposals"], [])
        self.assertIn("couldn't find that candidate", chat["answer"])
        self.assertIn("no change was proposed", chat["answer"])

    def test_chatbot_respects_recruiter_hire_permission(self):
        chat = self.call("POST", "/api/chat", role="recruiter", body={"message": "Move Divya to Hired"}).json()
        self.assertEqual(len(chat["proposals"]), 1)
        action_id = chat["proposals"][0]["id"]
        self.assertEqual(self.cand("Divya Menon").stage, "Applied")
        confirmed = self.call("POST", f"/api/actions/{action_id}/confirm", role="recruiter")
        self.assertEqual(confirmed.status_code, 200)
        self.assertEqual(self.cand("Divya Menon").stage, "Hired")

        viewer = self.call("POST", "/api/chat", role="viewer", body={"message": "Move Divya to Screening"}).json()
        self.assertEqual(viewer["proposals"], [])

    def test_admin_proposal_cannot_be_confirmed_by_viewer(self):
        chat = self.call("POST", "/api/chat", role="admin", body={"message": "Move Divya to Hired"}).json()
        aid = chat["proposals"][0]["id"]
        self.assertEqual(self.call("POST", f"/api/actions/{aid}/confirm", role="viewer").status_code, 403)
        self.assertEqual(self.cand("Divya Menon").stage, "Applied")

    def test_bad_json_returns_400_not_500(self):
        r = self.client.generic("POST", "/api/chat", "{not json", content_type="application/json", HTTP_X_ROLE="admin")
        self.assertEqual(r.status_code, 400)
