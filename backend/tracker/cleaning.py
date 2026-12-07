"""CSV parsing + deliberate cleaning. Every fix is reported, never silent,
so a recruiter can see exactly what changed and why. Pure functions: nothing
here touches the database."""
import csv
import io
import re

from django.conf import settings

from .models import STAGES

HEADER_ALIASES = {  # spreadsheets name the same column ten different ways
    "name": ["name", "full name", "candidate", "candidate name"],
    "email": ["email", "e-mail", "email address", "mail"],
    "phone": ["phone", "mobile", "contact", "phone number", "tel"],
    "job": ["job", "role", "position", "applied for", "job title"],
    "stage": ["stage", "status", "pipeline stage", "hiring stage"],
    "notice": ["notice", "notice period", "notice (days)", "availability"],
    "skills": ["skills", "skill set", "tech"],
    "notes": ["notes", "comments", "remarks"],
}

STAGE_SYNONYMS = {
    "applied": "Applied", "new": "Applied", "new applicant": "Applied", "sourced": "Applied",
    "screen": "Screening", "screening": "Screening", "phone screen": "Screening", "hr screen": "Screening",
    "interview": "Interview", "interviewing": "Interview", "intrvw": "Interview", "tech round": "Interview", "onsite": "Interview",
    "offer": "Offer", "offered": "Offer", "offer sent": "Offer",
    "hired": "Hired", "joined": "Hired", "accepted": "Hired",
    "rejected": "Rejected", "declined": "Rejected", "not selected": "Rejected", "dropped": "Rejected",
}

EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


def parse_csv(text):
    rows = csv.reader(io.StringIO(text.lstrip("﻿")))
    return [r for r in rows if any(f.strip() for f in r)]


def _map_headers(header_row):
    mapping = {}
    for idx, h in enumerate(header_row):
        key = h.strip().lower()
        for field, aliases in HEADER_ALIASES.items():
            if key in aliases and field not in mapping:
                mapping[field] = idx
    return mapping


# ---- field cleaners: each returns (value, issue_or_None) ----

def clean_name(raw):
    s = re.sub(r"\s+", " ", str(raw or "")).strip()
    if not s:
        return None, None
    if "," in s:  # "Sharma, Priya" -> "Priya Sharma"
        last, first = [p.strip() for p in s.split(",", 1)]
        if first and last:
            s = f"{first} {last}"
    titled = re.sub(r"(^|[\s'-])([a-z])", lambda m: m.group(1) + m.group(2).upper(), s.lower())
    return titled, ("name tidied (spacing/case/order)" if titled != str(raw).strip() else None)


def clean_email(raw):
    s = str(raw or "").strip().lower()
    if not s:
        return None, None
    if not EMAIL_RE.match(s):
        return None, f'invalid email "{raw}" removed'
    return s, ("email lowercased/trimmed" if s != str(raw).strip() else None)


def clean_phone(raw):
    original = str(raw or "").strip()
    if not original:
        return None, None
    digits = re.sub(r"\D", "", original)
    cc = settings.DEFAULT_COUNTRY_CODE
    if original.startswith("+"):
        pass  # already has a country code
    elif len(digits) == 11 and digits.startswith("0"):
        digits = cc + digits[1:]
    elif len(digits) == 10:
        digits = cc + digits
    if not 10 <= len(digits) <= 15:
        return None, f'unusable phone "{original}" removed'
    value = f"+{digits}"
    return value, ("phone normalised" if value != original else None)


_ZERO_WORDS = re.compile(r"^(immediate|immediately|asap|now|available|0|none|na|n/a|serving)")
_NOTICE_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(day|days|d|week|weeks|wk|wks|w|month|months|mo|mos|m)?\b")


def parse_notice(raw):
    """'2 weeks', 'immediate', '1 month', '45' -> days. Unreadable -> None with an issue."""
    s = str(raw or "").strip().lower()
    if not s:
        return None, None
    if _ZERO_WORDS.match(s) and not re.search(r"\d{2,}", s):
        return 0, (None if s == "0" else f'"{raw}" read as 0 days')
    m = _NOTICE_RE.search(s)
    if not m:
        return None, f'could not read notice "{raw}"'
    n = float(m.group(1))
    unit = m.group(2) or "days"
    mult = 7 if unit.startswith("w") else 30 if unit.startswith("m") else 1
    days = int(n * mult + 0.5)
    return days, (None if s.isdigit() else f'"{raw}" converted to {days} days')


def _edit_distance(a, b):
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def clean_stage(raw):
    s = str(raw or "").strip().lower()
    if not s:
        return "Applied", "missing stage defaulted to Applied"
    for stage in STAGES:
        if stage.lower() == s:
            return stage, ("stage case fixed" if stage != str(raw).strip() else None)
    if s in STAGE_SYNONYMS:
        return STAGE_SYNONYMS[s], f'stage "{raw}" mapped to {STAGE_SYNONYMS[s]}'
    # Typo tolerance: accept a close spelling (edit distance <= 2) of a known stage word.
    vocabulary = {**{x.lower(): x for x in STAGES}, **STAGE_SYNONYMS}
    best = None
    for word, stage in vocabulary.items():
        d = _edit_distance(s, word)
        if d <= 2 and (best is None or d < best[0]):
            best = (d, stage)
    if best:
        return best[1], f'stage "{raw}" looks like a typo, mapped to {best[1]}'
    return "Applied", f'unknown stage "{raw}" defaulted to Applied'


def clean_skills(raw):
    items = [x.strip().lower() for x in re.split(r"[,;|/]", str(raw or "")) if x.strip()]
    return list(dict.fromkeys(items))  # unique, order kept


def clean_candidates_csv(csv_text, known_job_titles=()):
    """parse -> clean -> dedupe. Returns (rows, report)."""
    report = {"totalRows": 0, "imported": 0, "merged": 0, "skipped": 0, "newJobs": [], "issues": []}
    table = parse_csv(csv_text)
    if len(table) < 2:
        report["issues"].append({"row": 0, "field": "file", "problem": "no data rows found", "action": "nothing imported"})
        return [], report
    cols = _map_headers(table[0])
    if "name" not in cols:
        report["issues"].append({"row": 0, "field": "header", "problem": "no name column found", "action": "nothing imported"})
        return [], report

    def get(row, field):
        idx = cols.get(field)
        return row[idx] if idx is not None and idx < len(row) else ""

    out, by_key = [], {}
    job_titles = {t.lower(): t for t in known_job_titles}

    for i, row in enumerate(table[1:]):
        row_no = i + 2  # spreadsheet row number (the header is row 1)
        report["totalRows"] += 1

        def note(field, problem, action):
            report["issues"].append({"row": row_no, "field": field, "problem": problem, "action": action})

        name, issue = clean_name(get(row, "name"))
        if not name:
            report["skipped"] += 1
            note("name", "missing name", "row skipped")
            continue
        if issue:
            note("name", issue, f"-> {name}")

        email, issue = clean_email(get(row, "email"))
        if issue:
            note("email", issue, f"-> {email}" if email else "cleared")
        phone, issue = clean_phone(get(row, "phone"))
        if issue:
            note("phone", issue, f"-> {phone}" if phone else "cleared")
        notice, issue = parse_notice(get(row, "notice"))
        if issue:
            note("notice", issue, f"-> {notice} days" if notice is not None else "cleared")
        stage, issue = clean_stage(get(row, "stage"))
        if issue:
            note("stage", issue, f"-> {stage}")

        job_title = re.sub(r"\s+", " ", get(row, "job")).strip()
        if job_title:
            known = job_titles.get(job_title.lower())
            if known:
                job_title = known
            else:
                job_titles[job_title.lower()] = job_title
                report["newJobs"].append(job_title)
                note("job", f'job "{job_title}" does not exist yet', "will be created")

        raw_note = get(row, "notes").strip()
        rec = {"name": name, "email": email, "phone": phone, "job_title": job_title or None, "stage": stage,
               "notice_days": notice, "skills": clean_skills(get(row, "skills")), "notes": [raw_note] if raw_note else []}

        # Duplicate detection: same email, else same name + phone.
        key = email or (f"{name.lower()}|{phone}" if phone else None)
        if key and key in by_key:
            first = by_key[key]
            for f in ("phone", "job_title", "notice_days"):
                if first[f] is None and rec[f] is not None:
                    first[f] = rec[f]
            first["skills"] = list(dict.fromkeys(first["skills"] + rec["skills"]))
            first["notes"].extend(rec["notes"])
            first["stage"] = rec["stage"]  # later row wins on stage: it is the more recent update
            report["merged"] += 1
            note("row", f"duplicate of {first['email'] or first['name']}", "merged into the earlier row")
            continue
        if key:
            by_key[key] = rec
        out.append(rec)

    report["imported"] = len(out)
    report["newJobs"] = list(dict.fromkeys(report["newJobs"]))
    return out, report
