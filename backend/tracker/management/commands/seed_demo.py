from pathlib import Path

from django.core.management.base import BaseCommand

from tracker.models import Document, Job

DATA = Path(__file__).resolve().parents[2] / "data"


class Command(BaseCommand):
    help = "Seed the sample hiring policy and a few jobs (safe to re-run). Candidates are NOT seeded: loading the messy CSV is part of the demo."

    def handle(self, *args, **opts):
        Document.objects.update_or_create(name="policy.md", defaults={"text": (DATA / "policy.md").read_text(encoding="utf-8")})
        for title in ["Backend Engineer", "Frontend Developer", "Data Analyst", "DevOps Engineer"]:
            Job.objects.get_or_create(title=title, defaults={"department": "Engineering"})
        self.stdout.write(self.style.SUCCESS("Seeded policy.md and sample jobs."))
