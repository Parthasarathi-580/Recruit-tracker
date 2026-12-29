# Recruit Tracker
![License](https://img.shields.io/badge/license-MIT-blue.svg)

A small app that replaces messy recruiting spreadsheets: a CRUD tracker for jobs and candidates, a chatbot that answers from live data and uploaded documents (and cites its sources), and safe actions where the bot proposes a change, you confirm it, and the server enforces permissions.

**Stack:** React (Vite) frontend + Django backend + SQLite. Claude (Anthropic API) powers the chatbot when a key is set; otherwise a deterministic offline agent runs so everything works with no key.

## Features

- Candidate and job CRUD with stage management
- Deliberate, reportable CSV cleaning and duplicate detection
- Django session authentication and server-enforced recruiter roles
- Offline and Anthropic-backed chat with citation and ignorance safeguards
- Confirm-before-apply actions and audit logs
- Django-served production build

## Run it

### macOS/Linux

```bash
# backend
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python manage.py migrate
python manage.py seed_demo          # sample policy document + 4 jobs
python manage.py test               # tests, no network or API key needed

# frontend (build once, Django then serves it)
cd ../client && npm install && npm run build
cd ../backend && python manage.py runserver     # http://localhost:8000
```

### Windows (PowerShell)

```powershell
cd backend
py -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python manage.py migrate
python manage.py seed_demo
cd ..\client
npm install
npm run build
cd ..\backend
python manage.py runserver
```

Copy `.env.example` values into your shell or deployment environment. The application does not require a `.env` package; Django reads process environment variables directly.

Development with hot reload: run `python manage.py runserver` in `backend/` and `npm run dev` in `client/` (Vite on http://127.0.0.1:8000/  (Demo Login Credentials : Username : Parthasarathi, Password : Krishna@12345) proxies `/api` to Django).

Optional, for the real LLM: `export ANTHROPIC_API_KEY=...` before starting the server (`ANTHROPIC_MODEL` overrides the model name). Without a key the chat header shows "offline demo agent".

## Try it in 2 minutes

1. **Import** tab → *Load messy sample CSV* → *Preview cleaning* (read the fix report) → *Import*.
2. **Candidates** tab: search, filter, edit, move stages.
3. Chat (right side), try:
   - `Who can join soon?` → answers from live data + the policy definition, with source chips.
   - `What is the parking reimbursement limit?` → "I don't know".
   - `Move Divya to Screening` → a proposal card appears; nothing changes until you press **Confirm**.
4. Create an account in the app, or log in. Recruiters can move candidates through Offer and Hired; create a Django superuser with `python manage.py createsuperuser` for admin access.

## How the three requirements work

**1. CRUD + deliberate cleaning** (`tracker/cleaning.py`, `tracker/views.py`). The sample CSV (`tracker/data/messy_candidates.csv`) has odd headers, mixed-case names, flipped "Last, First", broken emails and phones, "2 weeks"/"immediate" notice periods, stage typos ("Rejcted"), a duplicate person and a nameless row. Every fix is listed in a report rather than applied silently. Import is two-step (preview, then import), duplicates are merged, and unknown values are cleared or defaulted *with a reported reason* instead of guessed. Re-importing the same file updates people instead of duplicating them (matched by email, or name + phone when there is no email).

**2. Chatbot that cites and admits ignorance** (`tracker/agent.py`, `tools.py`, `rag.py`).
- The model has tools: list/get candidates, list jobs, search documents. It must answer from tool results.
- Every tool result carries a ref (`C:<candidate id>` or `D:<file>#<section>`). The answer must cite refs, and **the server removes any citation that did not come from a tool result in that turn**, so a made-up citation cannot reach the screen.
- Document search is keyword scoring with a coverage gate (at least half the meaningful query words must appear). An unrelated question finds nothing, which is what triggers "I don't know". Chosen over embeddings because it is easy to explain and debug for a few policy files.
- Unknown notice periods are never treated as "soon". Missing data stays missing.

**3. Safe actions** (`tracker/actions.py`, `permissions.py`).
- The chatbot's only write tools are `propose_*`. They create a *pending* action; they cannot touch a candidate.
- A human presses Confirm; the server then applies it in a transaction and writes an audit-log row.
- Permissions are checked **on the server at proposal time and again at confirm time, using the confirming user's role**. A proposal made by an admin cannot be confirmed by a recruiter, and a pending action can only be applied once.
- Roles: `viewer` read-only; `recruiter` edit, import, notes, and moves through Offer/Hired; `admin` everything, including deletion. The same rules guard the REST API, the CSV import, and the bot.

## Decisions and known limits (plain words)

- **Authentication uses Django sessions.** Registration creates a recruiter account; elevated roles are assigned through Django admin or by creating a superuser. The API requires a logged-in session, validates CSRF tokens on state-changing requests, and ignores client-supplied role headers.
- **Plain Django views, not Django REST Framework**, to keep the dependency list to Django + the Anthropic SDK. The code is small enough to read top to bottom.
- **Offline agent** is rule-based, so it only understands a few phrasings (availability questions, "move/reject X", "note for X: ..."). The Claude-backed agent handles free-form questions with the same tools and the same server-side checks. I tested only the offline path.
- Default phone country code is `+91` (`DEFAULT_COUNTRY_CODE` env var).
- Not built on purpose, to keep it small: password reset, pagination, document types other than text/Markdown.
- Settings read `DJANGO_SECRET_KEY`, `DJANGO_DEBUG`, `DJANGO_ALLOWED_HOSTS` from the environment. The defaults are for local development only.

## Layout

```
backend/config/    settings.py  urls.py
backend/tracker/   models.py  permissions.py  middleware.py  cleaning.py  rag.py
                   actions.py  tools.py  agent.py  views.py  urls.py  tests.py
                   data/ messy_candidates.csv  policy.md   management/commands/seed_demo.py
client/src/        App.jsx  Candidates.jsx  Jobs.jsx  ImportCSV.jsx  Documents.jsx  Chat.jsx  api.js
```

## License

Released under the [MIT License](LICENSE).
