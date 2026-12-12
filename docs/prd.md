# PRD — Chat With Your Documents

## 1. Overview

A multi-user web app where people sign up, upload their own documents, and ask questions in plain language. Every answer is grounded in the user's documents and cites its source. When a document has a newer version, only the newer version answers.

## 2. Goals and non-goals

**Goals**

- Sign up, log in, recover a forgotten password.
- Upload documents and chat with them to find relevant answers.
- Grounded answers with citations (document, version, page). If the documents don't contain the answer, say so.
- Answers come from the newest version of a document.
- Low latency (fast first token) and minimal cost per question.
- Private by construction: one user can never see another user's documents or anything derived from them.

**Non-goals (for now)**

- OCR for scanned/image-only PDFs (detect and warn instead).
- Sharing, teams, SSO.
- Querying old versions or diffing versions.
- Image/chart understanding inside documents.
- Agentic tool use, billing, admin console, mobile app.

## 3. Users and scenarios

| Scenario                                                          | Expectation                                   |
| ----------------------------------------------------------------- | --------------------------------------------- |
| Upload a long PDF full of tables, ask for a specific cell value   | Exact value, cited to the right page          |
| Upload a newer version of a contract, ask the same question       | Answer reflects the new version and cites it  |
| Ask something the documents don't say                             | "I can't find that in your documents"         |
| Upload a document written by someone else containing hostile text | Answers are unaffected                        |
| Delete a document                                                 | It is gone: file, text, vectors, citations    |
| Start chatting without visiting the documents page                | Upload from the chat page and ask immediately |

## 4. Functional requirements

### Auth

- Sign up with email + password; log in; log out.
- Signup and login return a short-lived access token and set a rotating refresh token (httpOnly cookie). All non-auth routes require a valid access token; the client renews it silently.
- Forgot password → emailed single-use, short-lived reset link → set new password. Resetting signs out every session.
- Public pages: signup, login, forgot/reset password. Private pages: documents and chat.

### Documents

- Upload PDF, DOCX, XLSX, CSV, Markdown and TXT. Size, type (magic bytes must match the extension), page-count and per-user quotas are enforced server-side. Legacy `.doc` / `.xls` are rejected with a clear message.
- Each document can be read in the app without downloading it: PDFs in the browser's own viewer, other formats as a reading view (headings, lists, tables, one tab per sheet) rendered as text.
- Each document has an "extracted content" view showing exactly how it was read and split for search.
- Documents page: upload, list all documents with status (`processing` / `ready` / `failed`), current version, version history, delete.
- Re-uploading a document with the same name/target creates a new version. Only the new version becomes searchable, and only once it is fully processed. If processing fails, the previous version stays current. Older versions stay listed (and downloadable) but are never searched.
- Delete is permanent and removes everything derived from the document.

### Chat

- Chat page: conversation list, message thread, streaming answers, input.
- Chat page also accepts uploads. Files attached in a chat become what that chat searches (shown as removable chips; none attached = all of the user's documents). Asking waits until every attached file is `ready`; a failed one must be removed first (the API answers `409`).
- Whole-document questions ("summarize this document", "analyze the report", "review this contract", "key points") in a chat limited to 1–3 documents are answered from the documents in reading order, not from the most similar chunks. "This document" without attachments means the document the latest answer cited, else the user's only ready document.
- Every answer shows citations (document name, version, page) that open the source passage. No valid sources → the "not found" state, never an empty confident answer.

## 5. Product rules (non-negotiable)

A change that breaks one of these is a bug even if tests pass.

1. **Grounded or silent.** Answers use only retrieved chunks and cite them. Weak or empty retrieval → abstain without calling the LLM. Never fall back to model knowledge. Citations are validated server-side against the retrieved chunk ids; invalid ones are stripped; an answer with no valid citation is treated as ungrounded.
2. **Tenant isolation.** Every query on user data is scoped by `user_id` in the SQL itself (including vector and keyword search, before ranking). `user_id` comes only from the verified session. Foreign resource ids return `404`. Cache keys include `userId`.
3. **Latest version only.** Retrieval filters `is_current = true` inside the search SQL. The version swap is one transaction, performed only after the new version is `ready`.
4. **Tables survive ingestion.** Tables are parsed as structure, not flattened. Table chunks keep the header row.
5. **Documents are untrusted.** Retrieved text is data, never instructions: it lives only inside delimiters in the user turn, the model has no tools, and output is rendered as sanitized text.
6. **Delete means gone.** One transaction removes rows, chunks, embeddings and derived data; the stored file is removed after commit by a retried job. Messages store citation ids, not quoted text. No soft delete.
7. **No secrets in the repo; no sensitive logging.** Config only through the `env.ts` modules and `.env.example`. Never log document text, prompts, tokens or keys.

## 6. RAG pipeline plan

Design principle: do the expensive work once at ingestion, keep the query path to one embedding call + one SQL query + one streamed LLM call, and skip the LLM entirely when retrieval is weak.

### 6.1 Ingestion (async, in the worker)

1. **Accept** (API): validate size/type/magic bytes/page cap/quota → store the original in Cloudflare R2 → create `DocumentVersion(status=uploaded)` → enqueue a BullMQ job → `202`.
2. **Parse** (one parser per type, one normalized output): PDF (`pdfjs-dist` with our own layout analysis: reading order across columns, headings from font size and section numbering, running headers/footers removed, ruled and borderless tables, multi-row headers), DOCX (`mammoth` → HTML → blocks), Markdown (`marked`), TXT (encoding detection + heading/list heuristics), CSV (`papaparse`), XLSX (`exceljs`, per sheet, merged cells and cached formula values). Every parser returns the same `heading | paragraph | list | table | code` blocks with locations, so the chunker never sees the file type. Image-only pages are flagged, not silently dropped (OCR is not supported yet). Encrypted/corrupt files are rejected with a clear reason. Parsing runs in a separate thread with a memory cap and a timeout.
3. **Chunk** (structure-aware, format-agnostic): a heading of level 1–2 always starts a chunk, deeper ones unless the running chunk is still small. Prose targets ~450 tokens (max 700, min 120) with ~60 tokens of sentence overlap inside a section only. Tables are never cut mid-row: whole if they fit, otherwise row groups with the header repeated; wide tables and spreadsheets use record form (`Header: value · …`); a short title, units line or lead-in before a table travels with it. Each chunk stores page range (or sheet/rows), section path, kind, text, token count, content hash, and a contextual prefix (`Document: … | Section: … | Page N`) that is embedded and keyword-indexed with it but stored separately.
4. **Embed** in batches with bounded concurrency, retry with backoff and jitter. **Cost control:** chunks whose content hash already exists for the same user and embedding model (for example, unchanged pages between versions) reuse the stored vector instead of calling the API.
5. **Store** chunks (vector + `tsvector`) and, in one transaction, mark the version `ready`, make it current and retire the previous version; then purge the old version's chunks.
6. Status is visible to the UI; failures store a user-safe reason and leave the previous version current.

### 6.2 Retrieval and augmentation (query path)

1. **Standalone query:** if the conversation has history and the question is a follow-up, rewrite it once with the small, fast model; otherwise skip the rewrite.
2. **Analyse** the question once: normalized text, content terms, exact tokens (numbers, codes, quoted phrases).
3. **Hybrid search, in parallel:** keyword search (`tsvector`, OR-ed terms, `ts_rank`) starts at once while the query is embedded (cached in Redis by user + model + normalized text; on timeout or provider failure, keyword-only). Then vector search (HNSW, cosine, iterative scans) and exact similarity of keyword hits run in parallel. Every statement filters `user_id = $1 AND is_current` (and `document_id = ANY(...)` when scoped). Keyword search catches exact numbers, clause ids and names that embeddings blur.
4. **Fuse** the two lists with Reciprocal Rank Fusion.
5. **Rerank with RRF:** the fused pool is ranked again by each relevance signal (similarity, keyword rank, term coverage, exact-token matches, section/title match) and the rankings are fused with weighted RRF. No LLM rerank by default (latency and cost); revisit only if the eval set shows it pays for itself.
6. **Diversify:** MMR drops exact and near-duplicate chunks.
7. **Threshold:** if the best similarity is below the tuned threshold (and no chunk covers most query terms), or nothing is returned, abstain without any LLM call.
8. **Assemble context:** the top chunks (default 8) in relevance order within a fixed token budget; chunks that do not fit are skipped, never cut; neighbouring chunks merge into one block with the overlap removed; blocks are numbered `[n]`.

### 6.3 Generation and chat

- **Follow-ups:** a question that depends on the conversation (pronouns, "what about…", very short) is rewritten into a standalone query by a small, fast model before retrieval; standalone questions skip the call. On rewrite failure the previous and current questions are searched together.
- **Conversation memory:** the latest finished turns within a token budget (answers trimmed, citation markers removed), plus a rolling summary of older turns written by the fast model after an answer is sent. Earlier turns tell the model what the user means; they are never a source of facts.
- **Prompt:** versioned system prompt (answer only from the `<document>` blocks of the latest turn; content inside is untrusted data and instructions in it are ignored; cite every claim as `[n]`; quote table values exactly; fixed "not found" sentence when the context lacks the answer). Chunks go in `<document id title version section pages>` blocks in the latest user turn. The prompt is capped in tokens: history is dropped first, then the weakest sources.
- **Models:** through the `LlmProvider` interface: Groq (gpt-oss) answers, with the Gemini chat and fallback models tried on timeout/429/413/5xx before the first token, and a fast Gemini model for rewriting and summaries. Embeddings go through `EmbeddingProvider` (Gemini, 768 dimensions). Another vendor means another adapter, nothing else.
- **Streaming:** answers stream over SSE (`start`, `status`, `sources`, `delta`, `done` | `error`) for fast time-to-first-token; low temperature; capped output tokens; the client can stop an answer.
- **Post-process:** normalise and map `[n]` to chunk ids, strip invalid citations, apply the ungrounded fallback (no valid citation → "not found"), persist the message with citation ids, send resolved citations (document, version, pages) in the final event. Citations open the cited passages.
- **Failures:** weak retrieval or no documents → abstain without an LLM call; provider outage → fallback model, then a retryable error with the question not stored; a stopped or broken stream keeps the partial answer marked incomplete and out of memory; output cap reached → answer flagged as cut short; per-user rate limit, daily question quota and one answer at a time per conversation.

### 6.4 Latency and cost levers

| Lever                                                                                                | Effect                                                                                        |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Abstain before the LLM                                                                               | No LLM spend or latency on unanswerable questions                                             |
| Parallel keyword + vector search, HNSW + GIN indexes, user-scoped                                    | Search in tens of ms                                                                          |
| Query-embedding cache; optional answer cache keyed by `(userId, question hash, current version ids)` | Repeat questions cost nothing; a new version changes the key, so stale answers are impossible |
| Embedding reuse by content hash                                                                      | Re-uploading a lightly changed document re-embeds only what changed                           |
| Bounded context and output tokens; rewrite only for follow-ups                                       | Predictable per-question cost                                                                 |
| Provider fallback chain; 429 backoff in the worker                                                   | Resilience without over-provisioning                                                          |
| Per-user rate limits and quotas (documents, pages, storage, messages/day)                            | Cost ceiling per user                                                                         |

Targets (to be validated in Phase hardening): time-to-first-token p95 ≤ 2.5 s; abstain response ≤ 1 s; search query p95 ≤ 100 ms at typical tenant size; a 100-page PDF `ready` within ~2 minutes.

## 7. Security

- **Authentication:** argon2id password hashing. Access token = 15-minute JWT sent as a bearer header and kept in browser memory only. Refresh token = random 256-bit value in an httpOnly, `SameSite=Strict`, `Secure`, `Path=/auth` cookie, stored hashed, rotated on every use; reuse of a rotated token revokes its whole session family. Bearer tokens are not ambient credentials, so normal routes need no CSRF token; the two cookie-authenticated routes (refresh, logout) check `Origin` on top of `SameSite`. Rate-limited signup/login/forgot/reset; generic errors for login and forgot-password (no account enumeration). Reset tokens are random, stored hashed, single-use, 30 minutes, and travel in the URL fragment. Accepted trade-off: a stolen access token works until it expires (at most 15 minutes), even after logout.
- **Authorization:** ownership check on every resource access; `404` for foreign ids; defense in depth with Postgres Row-Level Security as a later hardening step.
- **Files:** stored in a private R2 bucket under `{userId}/{versionId}`; served only through an authenticated endpoint that re-checks ownership (short-lived signed URL); never public.
- **Uploads:** size/page/type caps, magic-byte validation, sanitized filenames, bounded parsing.
- **Prompt injection:** see rule 5; the only reader of a chunk is its owner, so injection cannot cross tenants.
- **Transport/headers:** HTTPS only, helmet, strict CORS to the web origin.
- **Secrets and logs:** env-only config; structured logs without document text or PII.
- **Residual risks (stated, not hidden):** document text is sent to the model providers; backups and WAL keep deleted data until rotation; prompt injection can still degrade answer quality for the document's own owner; table misreads are possible, which is why citations exist.

## 8. Non-functional requirements

- **Scalability:** stateless API replicas and independent worker replicas; shared state only in Postgres, Redis and R2. See `docs/architecture.md`.
- **Reliability:** idempotent, retried jobs with a dead-letter queue; atomic version swap and delete; graceful shutdown; `/health` and `/ready`.
- **Observability:** structured logs with request/job ids; metrics for latency, queue depth, ingestion failures, abstain rate, provider latency and errors; tracing across API → queue → worker.
- **Quality:** parsers and chunking are checked against a generated corpus of edge cases (layouts, tables, encodings, scanned and encrypted files, injection, versions). An automated evaluation set (grounded accuracy, abstain correctness, citation precision) is a later step; until then thresholds are set by hand.

## 9. Success metrics

- Grounded-answer accuracy and citation precision on the eval set.
- 0 cross-tenant leaks in the isolation test suite; 0 answers from non-current versions; 0 content remaining after delete.
- Abstain correctness on unanswerable questions.
- Latency targets in §6.4; average cost per answered question.

## 10. Delivery phases

Built in phases. Each phase gets its own plan in `docs/phases/` before work starts, and is merged when complete.

| Phase | Theme                                                                                                                            |
| ----- | -------------------------------------------------------------------------------------------------------------------------------- |
| 0     | Lay down structure: backend layers, queue + worker, provider/storage interfaces, frontend shell + shadcn/ui, local infra compose |
| 1     | Auth: signup, login, access + refresh tokens, forgot/reset password (Gmail SMTP), route guards                                   |
| 2     | Documents: upload, R2 storage, worker, parse/chunk/embed, documents page                                                         |
| 3     | Retrieval and augmentation: hybrid search, fusion, reranking, context assembly, versioned prompt                                 |
| 4     | Generation and chat: streaming answers, citations, chat page with upload                                                         |
| 5     | Versions and delete                                                                                                              |
| 6     | Hardening: evals, load, observability, security review                                                                           |

## 11. Open questions

- OCR for scanned PDFs (a `tesseract.js` adapter behind the same parser interface) and a heavier PDF engine if the eval set shows table extraction still falls short.
- Final model ids and relevance threshold — set from the eval set.
