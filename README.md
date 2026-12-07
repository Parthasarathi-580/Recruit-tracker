# Recruit Tracker

A small app that replaces messy recruiting spreadsheets: a CRUD tracker for jobs and candidates, a chatbot that answers from live data and uploaded documents (and cites its sources), and safe actions where the bot proposes a change, you confirm it, and the server enforces permissions.

**Stack:** React (Vite) + Node/Express + a JSON file as the data store. Claude (Anthropic API) powers the chatbot when a key is set; otherwise a deterministic offline agent runs so everything works with no key.

## Run it

```bash
npm run install:all
npm run build && npm start        # one process: http://localhost:4000
# or, for development with hot reload:
npm run dev:server                # terminal 1 (port 4000)
npm run dev:client                # terminal 2 (port 5173)
npm test                          # 18 tests, no network or API key needed
```

Optional, for the real LLM: `export ANTHROPIC_API_KEY=...` before starting the server (`ANTHROPIC_MODEL` overrides the model name). Without a key the chat header shows "offline demo agent".

## Try it in 2 minutes

1. **Import** tab → *Load messy sample CSV* → *Preview cleaning* (read the fix report) → *Import*.
2. **Candidates** tab: search, filter, edit, move stages.
3. Chat (right side): try
   - `Who can join soon?` → answers from live data + the policy definition, with source chips.
   - `What is the parking reimbursement limit?` → "I don't know".
   - `Move Divya to Screening` → a proposal card appears; nothing changes until you press **Confirm**.
4. Switch **Acting as** to `viewer` or `recruiter`, then try `Move Divya to Hired`. Offers and hires need `admin`.

## How the three requirements work

**1. CRUD + deliberate cleaning.** `server/src/cleaning.js`. The sample CSV (`server/data/messy_candidates.csv`) has odd headers, mixed-case names, flipped "Last, First", broken emails and phones, "2 weeks"/"immediate" notice periods, stage typos ("Rejcted"), a duplicate person and a row with no name. Each fix is listed in a report rather than applied silently. Import is two-step (preview, then import), duplicates are merged by email, and unknown values are cleared or defaulted *with a reported reason* instead of guessed.

**2. Chatbot that cites and admits ignorance.** `server/src/agent.js`, `tools.js`, `rag.js`.
- The model has tools: list/get candidates, list jobs, search documents. It must answer from tool results.
- Every tool result carries a ref (`C:<candidate id>` or `D:<file>#<section>`). The answer must cite refs, and **the server removes any citation that did not come from a tool result in that turn**, so a made-up citation cannot reach the screen.
- Document search is plain keyword scoring with a coverage gate (at least half the meaningful query words must appear). An unrelated question finds nothing, which is what triggers "I don't know". I chose this over embeddings because it is easy to explain and debug for a few policy files.
- Unknown notice periods are not treated as "soon". Missing data stays missing.

**3. Safe actions.** `server/src/actions.js`, `permissions.js`.
- The chatbot's only write tools are `propose_*`. They create a *pending* action; they cannot touch a candidate.
- A human presses Confirm; the server then applies it, and records it in an audit log.
- Permissions are checked **on the server at proposal time and again at confirm time, using the confirming user's role**. A proposal made by an admin cannot be confirmed by a recruiter. A pending action can only be applied once.
- Roles: `viewer` read-only; `recruiter` edit, import, notes, moves except to Offer/Hired; `admin` everything. The same rules guard the REST API, the CSV import, and the bot.

## Decisions and known limits (plain words)

- **Auth is a demo.** The role comes from an `X-Role` header so you can switch roles in the UI. A real deployment would read it from a verified session; the permission checks would not change.
- **JSON file store** (`server/data/db.json`, git-ignored) instead of a database: simple to inspect and reset. It is not safe for many simultaneous writers.
- **Offline agent** is rule-based, so it only understands a few phrasings (availability questions, "move/reject X", "note for X: ..."). The Claude-backed agent handles free-form questions with the same tools and the same server-side checks.
- Default phone country code is `+91` (change with `DEFAULT_COUNTRY_CODE`).
- Not built on purpose, to keep it small: real login, pagination, file types other than text/Markdown for documents.

## Layout

```
server/src/  store.js  permissions.js  cleaning.js  rag.js  actions.js  tools.js  agent.js  app.js  index.js
server/test/ cleaning.test.js  api.test.js
server/data/ messy_candidates.csv  policy.md
client/src/  App.jsx  Candidates.jsx  Jobs.jsx  ImportCSV.jsx  Documents.jsx  Chat.jsx  api.js
```
