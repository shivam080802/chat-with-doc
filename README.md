# Chat With Your Documents

Sign up, upload your documents (PDF, Word, Excel, CSV, Markdown, text) and ask questions in plain language. Every answer cites the document, version and page it came from. If your documents don't contain the answer, the app says so instead of guessing.

**Live:** https://chat-with-doc-3hov.onrender.com (API: https://rag-api-rv8v.onrender.com). The services sleep when idle, so the first request after a quiet period can take about a minute.

## Contents

- [What it does](#what-it-does)
- [Run it locally](#run-it-locally)
- [Deploy (Render)](#deploy-render)
- [How it works](#how-it-works)
- [Decisions and trade-offs](#decisions-and-trade-offs)
- [What we chose not to build](#what-we-chose-not-to-build)
- [Biggest risks](#biggest-risks)
- [AI setup](#ai-setup)
- [Repository map](#repository-map)

## What it does

- **Accounts:** sign up, log in, log out, reset a forgotten password by email.
- **Documents:** upload PDF, DOCX, XLSX, CSV, Markdown and TXT. Each file is processed in the background, and its status (processing / ready / failed, with the reason) updates live. An "extracted content" view shows exactly how a file was read and split. Uploading a file with the same name creates a new version: answers switch to it once it is processed, and older versions stay listed but are never searched. Delete is permanent.
- **Chat:** answers stream word by word, with numbered citations that open the cited passage. Follow-up questions keep the context ("and what about sick leave?"). Files attached in a chat become what that chat searches, and asking waits until they are processed. "Summarize this document" reads the document in order instead of searching it.
- **Grounded or silent:** when retrieval finds nothing strong enough, the app answers "I couldn't find this in your documents" without calling the model. An answer with no valid citation is turned into the same "not found" state.

## Run it locally

Prerequisites: Node ≥ 20 (`.nvmrc` → 22), Yarn 1.x, Docker.

```bash
cp .env.example .env      # then fill in the keys below; never commit .env
yarn install
yarn db:up                # Postgres + pgvector and Redis (docker compose)
yarn migrate              # apply database migrations
yarn dev                  # web :3000, API :4000, worker
```

Keys in `.env`:

| What               | Variables                                                                                  | Without it                                                     |
| ------------------ | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| File storage       | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`                   | Uploads answer `503`                                           |
| Embeddings, models | `GEMINI_API_KEY` (required); `GROQ_API_KEY` + `GROQ_MODEL` (main answers)                  | No processing or answers (`503`); without Groq, Gemini answers |
| Email              | `EMAIL_PROVIDER=smtp` (`SMTP_USER`, `SMTP_PASS`) or `brevo` (`BREVO_API_KEY`, `MAIL_FROM`) | Reset emails are skipped with a warning                        |

Everything else has a working default; [.env.example](.env.example) documents every variable. If ports 5432 or 6379 are taken, set `POSTGRES_PORT` / `REDIS_PORT` and update the URLs.

Other commands: `yarn verify` (typecheck + build) · `yarn generate` (routes and OpenAPI spec from the controllers) · `yarn format` · `yarn db:down`. API docs: http://localhost:4000/docs (on by default outside production, `API_DOCS_ENABLED`).

## Deploy (Render)

Four resources: a PostgreSQL database (pgvector), a Key Value instance (maxmemory policy `noeviction`), and two web services.

| Service | Build                                                | Start                                |
| ------- | ---------------------------------------------------- | ------------------------------------ |
| API     | `yarn install && yarn workspace @rag/backend build`  | `bash scripts/start-backend.sh`      |
| Web     | `yarn install && yarn workspace @rag/frontend build` | `yarn workspace @rag/frontend start` |

[scripts/start-backend.sh](scripts/start-backend.sh) applies migrations, then runs the API and the worker in one service, stops both if either exits and forwards shutdown signals so both drain. Production settings beyond the keys above: `NODE_ENV=production`, `JWT_SECRET`, `CORS_ORIGIN` and `APP_URL` (the web URL), `TRUST_PROXY=3`, `EMAIL_PROVIDER=brevo` (Render blocks SMTP ports), and the same `AUTH_PROXY_SECRET` on both services. The web service needs `NEXT_PUBLIC_API_URL`. Optional: `NODE_HEAP_MB` (heap cap for small instances), `MAX_UPLOAD_MB`.

## How it works

```
Browser (Next.js) ──bearer token──► API (Express + tsoa) ──► PostgreSQL + pgvector
   │  /auth/* via same-origin forwarder      │   enqueue           (documents, chunks, vectors,
   │  (first-party refresh cookie)           ▼                      conversations)
   └──── SSE answer stream ◄──────── Redis (BullMQ) ──► Worker ──► Cloudflare R2 (original files)
                                                          │
                                       Gemini (embeddings, rewrite) · Groq → Gemini (answers)
```

**Upload and ingestion.** The upload streams straight to R2 while it is hashed and its first bytes are checked against the extension (nothing is buffered in API memory). The same file twice returns `409`. A worker job then:

1. **Parses** with one parser per format, all producing the same blocks (heading, paragraph, list, table, code) with page or sheet locations. PDFs use `pdfjs-dist` plus our own layout analysis: reading order across columns, headings from font size, running headers and page numbers removed, hyphenation rejoined, ruled and borderless tables. Parsing runs in a separate thread with a memory cap and a timeout. Scanned pages are flagged; a fully scanned or encrypted PDF fails with a clear reason.
2. **Chunks** by structure: sections start new chunks, prose targets ~450 tokens with overlap only inside a section, and tables are never cut mid-row (whole, or row groups with the header repeated; spreadsheets as `Header: value` records). Each chunk keeps its section path and pages, plus a `Document | Section | Page` prefix that is embedded with it.
3. **Embeds** in batches (Gemini, 768 dimensions), reusing vectors of unchanged chunks from earlier versions.
4. **Publishes** in one transaction: the new version becomes current and the old one stops being searchable at the same moment.

**Asking a question.**

1. Checks before the stream opens: ownership, daily quota, one answer at a time per chat, attached files ready.
2. A follow-up ("what about Q4?") is rewritten into a standalone question by a small model; standalone questions skip this call.
3. Keyword search (Postgres full text) and vector search (HNSW) run in parallel, both filtered by user, current version and the chat's documents in the SQL itself. The two lists are fused and reranked with Reciprocal Rank Fusion over several signals (similarity, keyword rank, term coverage, exact numbers and codes, section match), then near-duplicates are dropped.
4. If the evidence is weak, the app answers "not found" without calling the model.
5. Otherwise the best passages go into the prompt as numbered `<document>` blocks, marked as untrusted data. The answer streams over SSE from Groq (`openai/gpt-oss-120b`), with Gemini taking over if Groq fails before the first word.
6. Citations are validated against the passages that were sent; invalid ones are removed, and an answer left without any becomes "not found". The answer is stored with citation ids, never copied text.

More detail: [docs/prd.md](docs/prd.md) (product rules, pipeline) and [docs/architecture.md](docs/architecture.md) (layout, data model, flows, every key decision).

## Decisions and trade-offs

- **One PostgreSQL for everything (pgvector + full-text search).** Documents, vectors, keyword index and chats share one database, so a version swap or a delete is one transaction and every search filters by `user_id` in the same SQL statement. A dedicated vector database would add a second source of truth to keep in sync. Trade-off: very large tenants would eventually need partitioning.
- **Our own parsers per format instead of a generic text extractor.** Tables and layout are where document Q&A usually fails: a flattened table separates labels from values. Owning the parsers costs code, but tables survive, page numbers are right and running headers don't pollute search.
- **Hybrid search with rank-based reranking, no LLM reranker.** Keyword search catches exact numbers, clause ids and names that embeddings blur; vectors catch paraphrases. RRF needs no score calibration and runs in under a millisecond. Trade-off: a cross-encoder could rank subtle passages better, at extra latency and cost on every question.
- **Abstain before the model.** Weak retrieval returns "not found" without an LLM call: no made-up answer, no cost, about a second. Trade-off: a fixed similarity threshold can occasionally refuse an answerable question; it was set by hand.
- **Groq first, Gemini behind it.** Groq streams fast and caches a repeated prompt start automatically. Gemini covers Groq outages, rate limits and prompts over Groq's per-request token limit, but only before the first word (a half-written answer can't be resumed on another model). Embeddings stay on Gemini, so one Gemini key is always required.
- **Streaming over SSE with `fetch`.** `EventSource` can't send a bearer token or a body. Gemini sends large chunks, so the server splits each into word-sized events a few milliseconds apart; the model keeps generating meanwhile, so this adds well under a second.
- **Attachments define a chat's scope, and asking waits for them.** Answering while an attached file is still processing would silently leave it out. Blocking (in the UI and with a `409`) is simpler and more honest than queuing the question.
- **Route questions by intent instead of sending large context.** Long-context models could take whole documents with every question, but then every question costs tens of thousands of input tokens, the first word arrives later, prompts exceed Groq's per-request token limit, models get worse at finding one fact in a long prompt, and citations become coarse. Instead, a deterministic check on the wording (no model call, microseconds) picks the context:
  - a **lookup** ("what was West revenue in Q3?") gets the ~8 most relevant passages, at most 6,000 tokens;
  - a **whole-document request** ("summarize this document", "analyze the report", "review this contract", "key points") in a chat limited to 1–3 documents gets those documents in reading order within 10,000 tokens: the whole document if it fits, otherwise the opening of each section. Similarity search would return arbitrary chunks here, because such a request matches no passage in particular.

  Every statement stays citable to real passages either way. Trade-off: wording outside the patterns ("tell me everything in here") takes the normal search path and may get a partial answer or "not found"; a model-based classifier would catch more at the cost of a call per question. Very long documents are summarized from section openings, not every page.

- **Sessions: short-lived access token in memory, rotating refresh cookie.** Tokens never touch `localStorage`; a reused refresh token revokes its session family. The web and API live on two `*.onrender.com` hosts, which browsers treat as separate sites, so `/auth/*` goes through a same-origin forwarder in the web app to keep the refresh cookie first-party. Trade-off: a stolen access token works for up to 15 minutes.
- **API and worker in one service on Render.** They are separate processes in the code and scale separately anywhere else; on Render one service runs both through a start script. Trade-off: a heavy ingestion competes with answers for the same small instance.

## What we chose not to build

- **OCR for scanned pages.** Scanned pages are detected and reported instead. OCR is slow and CPU-heavy on small instances and its errors look like real text; it can be added later as one more parser adapter.
- **An automated evaluation set and test suite.** The parsers and chunker were checked against a generated corpus of edge cases (two-column papers, tables spanning pages, scanned and encrypted PDFs, Windows-1252 text, semicolon CSVs, hidden sheets, prompt injection, versions). Measuring answer accuracy and citation precision on a fixed question set, and tuning thresholds against it, is the next step.
- **LLM or cross-encoder reranking, and an answer cache.** Extra latency and cost on every question without measurements showing they pay off; a cached answer is hard to keep correct across conversations.
- **Explicit prompt caching.** The prompt is ordered for the providers' automatic caching (fixed instructions first), but the fixed part is too short to meet their minimum size, so explicit caching would cost more than it saves.
- **Images and charts inside documents, legacy `.doc`/`.xls`, PowerPoint.** Legacy formats are rejected with a clear message.
- **Metrics, tracing and alerts.** Structured logs with request and job ids carry the numbers today (one line per answer and per ingested document); dashboards come later.
- **Database row-level security.** Isolation is enforced by `user_id` in every query and `404` for other users' ids; RLS would be a second layer.

## Biggest risks

1. **Retrieval quality on unseen documents is not measured.** Thresholds and chunk sizes were tuned by hand on a small corpus. On very different documents the app may refuse answerable questions or pick weaker passages. Mitigation: citations on every answer and the "extracted content" view; next, an evaluation set.
2. **Misread layouts.** Unusual PDFs (complex tables, forms, rotated pages) can be read wrongly, and a wrong passage produces a confident, cited, wrong answer. Citations let users check, but only if they do.
3. **Dependence on model providers.** Document text is sent to Gemini (embeddings) and Groq or Gemini (answers). Outages, rate limits and per-request token limits fall back to Gemini, but if Gemini is down nothing can be processed or answered.
4. **Small infrastructure.** One small instance runs API and worker, the Redis instance keeps nothing across restarts (queued jobs are lost; a sweep marks their documents failed so users can re-upload), and deleted data survives in database backups until they rotate.

## AI setup

Built with Claude Code. The AI works from documents in the repo, not from chat history:

- [CLAUDE.md](CLAUDE.md): an index of where everything is, plus working rules (work phase by phase, product rules are non-negotiable, run `yarn verify` before reporting work done, record decisions, never commit secrets).
- [.claude/rules/](.claude/rules): backend and frontend conventions, loaded automatically when working in each package.
- [docs/prd.md](docs/prd.md) and [docs/architecture.md](docs/architecture.md): what to build and how; [docs/phases/](docs/phases): the plan agreed before each phase, with what was verified.
- The app's own model prompts are versioned constants in [prompts.ts](packages/backend/src/modules/chat/prompts.ts).

## Repository map

```
packages/backend    Express API + worker: auth, documents, ingestion, retrieval, chat
packages/frontend   Next.js app: auth, documents, chat with citations
scripts/            start-backend.sh (migrations + API + worker), compose helper
docs/               prd · architecture · phases/
CLAUDE.md           index of rules and docs for the AI
.claude/rules/      backend and frontend conventions
```
