# Recruit Tracker

A small app that replaces messy recruiting spreadsheets: a CRUD tracker for jobs and candidates, a chatbot that answers from live data and uploaded documents (and cites its sources), and safe actions where the bot proposes a change, you confirm it, and the server enforces permissions.

**Stack:** React (Vite) frontend + Django backend + SQLite. Claude (Anthropic API) powers the chatbot when a key is set; otherwise a deterministic offline agent runs so everything works with no key.

## Run it

```bash
# backend
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python manage.py migrate
python manage.py seed_demo          # sample policy document + 4 jobs
python manage.py test               # 21 tests, no network or API key needed

# frontend (build once, Django then serves it)
cd ../client && npm install && npm run build
cd ../backend && python manage.py runserver     # http://localhost:8000
```

Development with hot reload: run `python manage.py runserver` in `backend/` and `npm run dev` in `client/` (Vite on http://localhost:5173 proxies `/api` to Django).

Optional, for the real LLM: `export ANTHROPIC_API_KEY=...` before starting the server (`ANTHROPIC_MODEL` overrides the model name). Without a key the chat header shows "offline demo agent".

## Try it in 2 minutes

1. **Import** tab → *Load messy sample CSV* → *Preview cleaning* (read the fix report) → *Import*.
2. **Candidates** tab: search, filter, edit, move stages.
3. Chat (right side), try:
   - `Who can join soon?` → answers from live data + the policy definition, with source chips.
   - `What is the parking reimbursement limit?` → "I don't know".
   - `Move Divya to Screening` → a proposal card appears; nothing changes until you press **Confirm**.
4. Switch **Acting as** to `viewer` or `recruiter`, then try `Move Divya to Hired`. Offers and hires need `admin`.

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
- Roles: `viewer` read-only; `recruiter` edit, import, notes, moves except to Offer/Hired; `admin` everything. The same rules guard the REST API, the CSV import, and the bot.

## Decisions and known limits (plain words)

- **Auth is a demo.** The role comes from an `X-Role` header so you can switch roles in the UI. A real deployment would use verified sessions/tokens; the permission checks would not change. For the same reason CSRF middleware is off: the API uses no cookies, so there is no ambient credential to abuse. Turn it back on if you add cookie sessions.
- **Plain Django views, not Django REST Framework**, to keep the dependency list to Django + the Anthropic SDK. The code is small enough to read top to bottom.
- **Offline agent** is rule-based, so it only understands a few phrasings (availability questions, "move/reject X", "note for X: ..."). The Claude-backed agent handles free-form questions with the same tools and the same server-side checks. I tested only the offline path.
- Default phone country code is `+91` (`DEFAULT_COUNTRY_CODE` env var).
- Not built on purpose, to keep it small: real login, pagination, document types other than text/Markdown.
- Settings read `DJANGO_SECRET_KEY`, `DJANGO_DEBUG`, `DJANGO_ALLOWED_HOSTS` from the environment. The defaults are for local development only.

## Layout

```
backend/config/    settings.py  urls.py
backend/tracker/   models.py  permissions.py  middleware.py  cleaning.py  rag.py
                   actions.py  tools.py  agent.py  views.py  urls.py  tests.py
                   data/ messy_candidates.csv  policy.md   management/commands/seed_demo.py
client/src/        App.jsx  Candidates.jsx  Jobs.jsx  ImportCSV.jsx  Documents.jsx  Chat.jsx  api.js
```
