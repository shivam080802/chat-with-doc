# Architecture

Product scope, product rules and the RAG pipeline plan live in `docs/prd.md`. This file describes how the system is built.

## Overview

```
 Browser ─────────▶ Next.js (web)       App Router + shadcn/ui, thin client
    │
    │  HTTPS + bearer access token (+ refresh cookie), SSE for streamed answers
    ▼
┌─────────────────────┐   enqueue    ┌───────────────────┐
│ API server          │ ───────────▶ │ Redis             │  BullMQ queues, rate limits, caches
│ Express, stateless  │              └─────────┬─────────┘
│ (N replicas)        │                        │ consume
└──┬────────┬─────────┘                        ▼
   │        │ originals             ┌─────────────────────┐
   │        └────────────────────▶  │ Worker (N replicas) │  parse → chunk → embed → store
   │                                │ separate process    │
   │        ┌───────────────┐       └───┬──────────┬──────┘
   │        │ Cloudflare R2 │ ◀─────────┘          │
   │        │ (private)     │                      │
   ▼        └───────────────┘                      ▼
┌──────────────────────────────────────────────────────────┐
│ PostgreSQL 16 + pgvector  (TypeORM; raw SQL for search)  │
└──────────────────────────────────────────────────────────┘
   │
   ▼  Model providers behind interfaces: Gemini (chat, fallback, fast; embeddings)
```

## Deployables

| Unit     | Package                                   | Notes                                                                                                    |
| -------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `web`    | `packages/frontend`                       | Next.js App Router. No business logic, no secrets.                                                       |
| `api`    | `packages/backend`, entry `src/server.ts` | Stateless HTTP server. Auth, uploads, retrieval, chat.                                                   |
| `worker` | `packages/backend`, entry `src/worker.ts` | Separate process, same codebase. Runs BullMQ processors (ingestion, file cleanup). Scales independently. |

Stateful dependencies: PostgreSQL (+ pgvector), Redis, Cloudflare R2. Nothing is kept on local disk or in process memory that another replica would need.

## Backend request flow

```
route  →  auth / validation / middleware  →  controller  →  service  →  TypeORM repository / provider
```

- **Route** (tsoa): `@Route` + `@Get`/`@Post` on the controller method. tsoa generates the Express routes and the OpenAPI spec from the controllers.
- **Auth**: `@Security('bearer')` runs `expressAuthentication` first: it verifies the access-token JWT and sets `request.auth`.
- **Validation**: the parameter types are the schema (`@Body()`, `@Query()`, `@Path()`, JSDoc constraints). Generated validation rejects bad input and extra properties; failures become `VALIDATION_ERROR` (paths and messages only).
- **Middleware**: `@Middlewares(rateLimit(...))` after auth, so per-user limits see the user.
- **Controller**: extends tsoa `Controller`; translates HTTP to one service call and back. No business logic, no queries.
- **Service**: business logic and orchestration. Uses TypeORM repositories and providers. Knows nothing about Express.
- Errors are typed `AppError`s thrown anywhere and formatted by one error middleware.
- API docs: Swagger UI at `/docs`, OpenAPI at `/openapi.json` (on outside production, `API_DOCS_ENABLED`). The spec and routes are generated (`yarn generate`), not committed.

## Backend layout

```
src/
  server.ts            API entry (listen only)
  worker.ts            worker entry (BullMQ processors)
  app.ts               createApp() factory, no side effects
  config/env.ts        the only place process.env is read (zod)
  database/            data-source, base entity, entities registry, migrations/, migrate runner
  middleware/          authentication (tsoa), rateLimit, sameOrigin, errorHandler, notFound, requestId
  queue/               BullMQ connection, queues, processors/, register-workers
  container.ts         wires services into controllers (tsoa IoC), one place per phase
  ioc.ts               controller container used by the generated routes
  docs.ts              Swagger UI + OpenAPI endpoints
  generated/           tsoa output: routes.ts, swagger.json (not committed)
  types/               Express request augmentation (req.id, req.auth)
  providers/
    llm/               LlmProvider interface + gemini adapter + fallback chain
    email/             EmailSender interface + SMTP (Nodemailer) adapter
    embedding/         EmbeddingProvider interface + gemini adapter
    storage/           FileStorage interface + r2 adapter (S3 API)
  lib/                 AppError, logger, hashing, small pure helpers
  modules/
    health/            reference module: /health (liveness), /ready (Postgres + Redis)
    auth/              controller, service, entities, password hashing, tokens, refresh cookie, reset email template
    documents/         controller, service, entities, upload storage engine (streams to R2), file-type check
    ingestion/         parsers/ (one per type) → ParsedDocument, parse sandbox (worker thread), chunker,
                       table rendering, embedding with vector reuse, chunk store (raw SQL), ingest service
    retrieval/         query analysis, keyword + vector search (raw SQL), query-embedding cache, RRF fusion,
                       RRF reranker, MMR, context assembly, retrieval service + POST /retrieval/search
    chat/              conversations + SSE answer endpoint, chat service (memory, follow-up rewrite,
                       grounded generation, citation validation), versioned prompts
```

TypeORM: `synchronize` is always off; schema changes are migrations only. The pgvector extension, HNSW index and GIN (`tsvector`) index are created in migrations; similarity and hybrid search run as parameterized SQL through the query runner or query builder.

## Frontend layout

```
src/
  app/
    providers.tsx      React Query provider + session-expired handler
    (auth)/(guest)/    login · signup · forgot-password   (public, signed-in users are redirected away)
    (auth)/            reset-password                     (public, always reachable)
    (app)/             documents · documents/[id] · chat · chat/[conversationId]   (private, guarded by RequireAuth)
  components/
    ui/                shadcn/ui primitives
    auth/              forms, RequireAuth, GuestOnly
    documents/         dropzone, upload progress, document list, detail view, chunk card
    ...                other feature components (chat thread, citation chip)
  features/auth/       API calls, React Query hooks, zod schemas
  features/documents/  API calls, hooks (polling while processing, upload queue), accepted types and limits
  lib/
    env.ts             only place process.env is read (NEXT_PUBLIC_* only)
    api/               axios client with the token + refresh interceptors; ApiError
    auth/              in-memory access token, single-flight refresh
```

Pages: signup, login, forgot password (and reset), documents (upload + list + versions + delete), chat (thread + upload for direct chatting).

## Data model (core entities)

| Entity               | Key columns                                                                                                                                                                                                                                                                   | Notes                                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `User`               | id, email (unique, citext), passwordHash                                                                                                                                                                                                                                      |                                                                                                                  |
| `RefreshToken`       | id, userId, familyId, tokenHash, expiresAt, revokedAt                                                                                                                                                                                                                         | rotated on every refresh; one family per login; expired rows pruned daily                                        |
| `PasswordResetToken` | id, userId, tokenHash, expiresAt, usedAt                                                                                                                                                                                                                                      | single use                                                                                                       |
| `Document`           | id, userId, title, currentVersionId                                                                                                                                                                                                                                           |                                                                                                                  |
| `DocumentVersion`    | id, documentId, userId, versionNo, filename, mime, format, sizeBytes, storageKey, sha256, status (`uploaded/parsing/embedding/ready/failed`), errorCode, errorMessage, pageCount, chunkCount, warnings, parser, isCurrent                                                     | `userId` denormalized for join-free filtering; at most one current version per document (partial unique index)   |
| `Chunk`              | id, versionId, documentId, userId, isCurrent, ordinal, kind (`prose/table/list/code`), sectionPath, pageStart, pageEnd, location (sheet/rows/line), text, contextPrefix, tokenCount, contentHash, embedding `vector(768)`, embeddingModel, tsv (generated from prefix + text) | HNSW on embedding, GIN on tsv, index on `(userId, isCurrent)`                                                    |
| `Conversation`       | id, userId, title, documentIds (scope, null = all), summary, summarizedUntil                                                                                                                                                                                                  | rolling summary of turns older than the history window                                                           |
| `Message`            | id, conversationId, userId, role, content, status (`complete/abstained/interrupted`), grounded, citations (ids only), meta (model, prompt version, usage, timings)                                                                                                            | no quoted document text; citation details are resolved from chunks at read time, so delete leaves nothing behind |

Job state lives in BullMQ (Redis); `DocumentVersion.status` is the user-visible source of truth. `ON DELETE CASCADE` from `Document` → `DocumentVersion` → `Chunk` makes hard delete one statement.

## Core flows

**Sign in / stay signed in** — `POST /auth/signup|login` → argon2id check → 15-minute access token in the body + rotating refresh token in an httpOnly cookie (`Path=/auth`). The browser keeps the access token in memory and sends it as a bearer header. On a `401` the axios interceptor calls `POST /auth/refresh` once (shared by concurrent requests), stores the new token and replays the request. After a reload the token is gone, so the first load restores it through the refresh cookie. Presenting an already-rotated refresh token after a 10-second grace window revokes the whole family.

**Forgot password** — `POST /auth/forgot-password` always answers `202`; for a real account a single-use token (stored hashed, 30 minutes) is created and a job on the `email` queue sends `APP_URL/reset-password#token=…` through SMTP in the worker. `POST /auth/reset-password` sets the new hash, marks the token used and revokes every refresh token of the user.

**Upload / re-upload** — `POST /documents` (multipart). tsoa runs auth, then a custom multer storage engine that checks the extension, the per-user upload rate and quotas, then streams the file to R2 (`{userId}/{versionId}`) while hashing it, counting bytes and checking the first bytes against the extension (nothing is buffered in API memory or written to disk). Same sha256 for the same user → `409` with the existing document. Then insert document + version(`uploaded`) → enqueue `ingest-version` (job id = version id) → `202`. Worker: fetch from R2 → parse in a worker thread (heap cap, timeout) → chunk → embed (reusing vectors by content hash) → insert chunks → one transaction: mark `ready`, set current, retire the old version. File problems fail at once with a user-safe reason; network and provider errors retry, and only the last attempt marks the version failed.

**Ask** — `POST /conversations/:id/messages` → checks before the stream opens (ownership, daily quota, one answer at a time per conversation via a Redis lock, model configured) → save the question ‖ load recent messages → open SSE → rewrite the question with the fast model if it is a follow-up → retrieval: keyword search ‖ query embedding (Redis cache, timeout, keyword-only fallback), then vector search ‖ similarity of keyword hits → RRF fusion → RRF rerank → MMR → sufficiency check; abstain without an LLM call if weak → `sources` event → prompt (static system prompt, trimmed history, summary, numbered `<document>` blocks, token cap) → stream the answer via the model chain → validate citations → persist → `done` with resolved citations → update the rolling summary in the background. Retrieval alone is exposed as `POST /retrieval/search`.

**Delete** — `DELETE /documents/:id` → ownership check → one transaction deletes versions, chunks and derived rows → after commit enqueue R2 object removal (retried until confirmed).

## Scaling and reliability

- API is stateless (JWT access tokens verified without a lookup; refresh tokens in Postgres; no sticky sessions). SSE holds one connection per active answer; size limits and timeouts accordingly.
- Workers scale horizontally with bounded per-queue concurrency and per-user caps so one large upload doesn't starve others. Embedding calls are batched and retried with backoff; poison jobs go to a dead-letter queue with the reason stored on the version.
- Rate limits live in Redis so they hold across replicas.
- Search is always one user's chunks. Read replicas can serve search; if volume demands it, partition `chunks` by `userId` hash first and only then consider a dedicated vector engine behind a `VectorStore` interface.
- Provider calls have timeouts, bounded concurrency, retries with jitter and a fallback chain.
- Jobs are idempotent; graceful shutdown drains requests and jobs; `/health` and `/ready` (Postgres + Redis) endpoints; migrations follow expand → migrate → contract.

## Observability

Structured JSON logs with request/job ids (no document text or PII) · metrics (latency, queue depth and age, ingestion duration/failures, retrieval latency, abstain rate, provider latency/errors/fallbacks) · OpenTelemetry traces API → queue → worker · alerts on queue age, failure rate and provider errors.

## Key decisions

| Decision            | Choice                                                                                                                                                                                                             | Why / trade-off                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repo shape          | Turborepo + Yarn 1 workspaces, two packages (`backend`, `frontend`)                                                                                                                                                | One clone/install/`yarn verify`. Types are duplicated until a shared package is justified.                                                                                                                                                                                                                                                                                                                                                                                 |
| Datastore           | One PostgreSQL 16 + pgvector (+ `tsvector`) via TypeORM                                                                                                                                                            | Delete, version swap and tenant scoping stay single transactions/queries. Search uses raw SQL because TypeORM has no hybrid-search abstraction.                                                                                                                                                                                                                                                                                                                            |
| Queue               | Redis + BullMQ, worker and API as separate processes                                                                                                                                                               | Shared state for multiple replicas; ingestion load is isolated from request latency.                                                                                                                                                                                                                                                                                                                                                                                       |
| File storage        | Cloudflare R2 (S3 API via `@aws-sdk/client-s3`) behind `FileStorage`                                                                                                                                               | Private bucket, signed URLs, immediate delete; swappable to any S3-compatible store.                                                                                                                                                                                                                                                                                                                                                                                       |
| Model providers     | `LlmProvider` with a Gemini adapter: chat model + fallback model (failover before the first token) + fast model for rewrites and summaries; `EmbeddingProvider` with a Gemini adapter (768 dims)                   | One vendor key; a cheaper model absorbs outages and rate limits. Store `embeddingModel` per chunk; changing the embedder means re-embedding. Document text goes to the provider — see PRD §7.                                                                                                                                                                                                                                                                              |
| Retrieval           | Keyword and vector search as two parallel user-scoped SQL queries, fused with weighted RRF; the keyword query starts while the question is embedded                                                                | Latency is max(keyword, embedding + vector), not the sum; each query runs read-only with a statement timeout on its own pool connection. One combined SQL statement would serialize behind the embedding call.                                                                                                                                                                                                                                                             |
| Reranking           | RRF over per-signal rankings (exact similarity, `ts_rank`, term coverage, exact tokens, section/title), then MMR de-duplication; no LLM or cross-encoder rerank by default                                         | No extra dependency, network call or cost, under a millisecond; rank-based, so signals on different scales need no calibration. `Reranker` interface leaves room for a model reranker if evals justify it.                                                                                                                                                                                                                                                                 |
| Vector index scans  | HNSW with `hnsw.iterative_scan = relaxed_order` and `ef_search` from config, re-sorted by exact distance                                                                                                           | Per-user and current-version filters no longer starve the top-k in a shared index; no per-tenant indexes needed.                                                                                                                                                                                                                                                                                                                                                           |
| Query embedding     | Redis cache per user + model + dimensions + text hash; hard timeout; keyword-only fallback                                                                                                                         | Repeat and retried questions skip the provider; a provider outage degrades answers instead of failing them.                                                                                                                                                                                                                                                                                                                                                                |
| Context assembly    | Greedy fill in relevance order under a token budget and chunk cap; skip (never cut) what does not fit; merge neighbouring chunks and drop chunker overlap; number blocks by rank                                   | Bounded cost, no half tables or clauses, no duplicated text; strongest evidence first.                                                                                                                                                                                                                                                                                                                                                                                     |
| Document parsing    | One parser per type (`pdfjs-dist` + own layout analysis, `mammoth`, `marked`, built-in TXT, `papaparse`, `exceljs`), all returning one `ParsedDocument` of blocks                                                  | The chunker never sees the file type; a parser can be replaced (or OCR / a heavier PDF engine added) without touching anything else. `pdf-parse` `getTable` was evaluated and rejected: it only handles fully ruled grids.                                                                                                                                                                                                                                                 |
| Chunking            | Structure-aware: heading boundaries, ~450-token prose with in-section overlap, tables whole or row groups with the header repeated, record form for wide tables and spreadsheets, context prefix stored separately | Chunks are citable units that never split a row, list item or code block; numbers stay next to their labels and units. Deterministic, so vectors can be reused across versions.                                                                                                                                                                                                                                                                                            |
| Parse isolation     | Parsing runs in a `worker_threads` thread with `resourceLimits` and a timeout                                                                                                                                      | A zip bomb or pathological PDF kills the thread, not the worker; thread output is discarded so library logs cannot leak document text.                                                                                                                                                                                                                                                                                                                                     |
| Upload path         | Custom multer storage engine streaming to R2 with hashing and type sniffing; quotas checked inside it                                                                                                              | tsoa runs multer before `@Middlewares`, so limits must be enforced in the engine before any byte is stored.                                                                                                                                                                                                                                                                                                                                                                |
| Answer streaming    | `POST` + SSE read with `fetch` (bearer header, one refresh-and-replay on 401); events `start/status/sources/delta/done/error`; heartbeat comments; client disconnect aborts the model call                         | `EventSource` cannot send a bearer token or a body. Checks run before the stream opens, so they still answer with normal JSON errors.                                                                                                                                                                                                                                                                                                                                      |
| Conversation memory | Recent finished turns under a token budget + a rolling summary by the fast model, written after the answer is sent; follow-ups rewritten only when they look dependent                                             | Bounded prompt size and cost per question; summarising adds no latency; standalone questions skip the rewrite call.                                                                                                                                                                                                                                                                                                                                                        |
| Grounding checks    | Abstain before the LLM on weak retrieval; citations normalised and validated against the context; no valid citation → "not found"; stored as ids and resolved at read time                                         | Rule 1 holds even when the model drifts; old answers never keep text of deleted documents.                                                                                                                                                                                                                                                                                                                                                                                 |
| Failure semantics   | Nothing answered → the question is removed and the client offers a retry; partial answer → kept as `interrupted`, left out of memory; output cap → flagged                                                         | No duplicate questions on retry; memory never contains half answers.                                                                                                                                                                                                                                                                                                                                                                                                       |
| Versioning          | New row per upload; atomic swap of `isCurrent` after `ready`; purge old chunks                                                                                                                                     | No window with zero or mixed content; failure leaves the old version current.                                                                                                                                                                                                                                                                                                                                                                                              |
| Delete              | Hard delete via FK cascade; R2 object removal after commit with retry; citations store ids only                                                                                                                    | Matches user expectation; backups/WAL residual risk is documented.                                                                                                                                                                                                                                                                                                                                                                                                         |
| UI                  | Next.js App Router + Tailwind + shadcn/ui                                                                                                                                                                          | Accessible primitives, consistent design, minimal custom CSS.                                                                                                                                                                                                                                                                                                                                                                                                              |
| API contract        | tsoa 6 (stable line) generates Express routes, request validation and the OpenAPI spec from controllers; Swagger UI at `/docs`                                                                                     | One source of truth: TypeScript types are the request schema, the validation and the documentation, so they cannot drift. Cost: generated files must be regenerated (`yarn generate`, automatic in dev and Turbo); tsoa's `@format` is documentation only, so use `@pattern`. Streaming answers (SSE) and multipart uploads are handled in controllers through the raw request/response and tsoa's `@UploadedFile`. tsoa 7 is still a release candidate, so 6.x is pinned. |
| Sessions            | Short-lived JWT access token (bearer, memory only) + rotating opaque refresh token (httpOnly `SameSite=Strict` cookie scoped to `/auth`, stored hashed, reuse detection with a 10 s grace)                         | Access checks need no database lookup, and a stolen refresh token is detected on reuse. No CSRF token is needed on normal routes because nothing is sent automatically; refresh/logout also check `Origin`. Trade-offs: a stolen access token lives up to 15 minutes after logout; `SameSite=Strict` needs web and API on the same site (`app.x.com` + `api.x.com`).                                                                                                       |
| Passwords and reset | argon2id (`@node-rs/argon2`), 8-128 characters; reset tokens random, hashed, single use, 30 minutes, in the URL fragment                                                                                           | Fragment keeps the token out of server logs and Referer headers. Login uses one generic error and a dummy hash check; forgot-password always answers `202`. Signup says when an email is taken (the user must know; rate-limited).                                                                                                                                                                                                                                         |
| Email               | `EmailSender` interface with a Nodemailer SMTP adapter (Gmail + App Password); sending is a job on the `email` queue handled by the worker                                                                         | Request time does not reveal whether an account exists, an SMTP outage does not fail requests, and jobs retry. The link sits in Redis briefly (removed on success, 1 h after failure; the token expires in 30 min). Gmail caps daily volume; moving to a transactional provider means a new adapter.                                                                                                                                                                       |
| Route guards        | Client-side `RequireAuth` / `GuestOnly`, no Next middleware                                                                                                                                                        | The refresh cookie belongs to the API origin and the access token is memory-only, so the Next server cannot see a session. Pages are thin shells with no server-rendered private data; the API enforces access on every request.                                                                                                                                                                                                                                           |
