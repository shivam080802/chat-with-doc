# Architecture

Product scope, product rules and the RAG pipeline plan live in `docs/prd.md`. This file describes how the system is built.

## Overview

```
 Browser ─────────▶ Next.js (web)       App Router + shadcn/ui, thin client
    │
    │  HTTPS + session cookie, SSE for streamed answers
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
   ▼  Model providers behind interfaces: Groq, Gemini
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
- **Auth**: `@Security('session')` runs `expressAuthentication` first and sets `request.auth`.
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
  middleware/          authentication (tsoa), rateLimit, errorHandler, notFound, requestId
  queue/               BullMQ connection, queues, processors/, register-workers
  container.ts         wires services into controllers (tsoa IoC), one place per phase
  ioc.ts               controller container used by the generated routes
  docs.ts              Swagger UI + OpenAPI endpoints
  generated/           tsoa output: routes.ts, swagger.json (not committed)
  types/               Express request augmentation (req.id, req.auth)
  providers/
    llm/               LlmProvider interface + groq, gemini adapters + fallback chain
    embedding/         EmbeddingProvider interface + gemini adapter
    storage/           FileStorage interface + r2 adapter (S3 API)
  lib/                 AppError, logger, hashing, small pure helpers
  modules/
    health/            reference module: /health (liveness), /ready (Postgres + Redis)
    auth/              *.controller.ts · *.service.ts · *.entity.ts (request/response types live with the controller)
    documents/
    ingestion/         processors, parser, chunker (worker side)
    retrieval/         hybrid search service
    chat/              conversations, prompt builder, answer pipeline
```

TypeORM: `synchronize` is always off; schema changes are migrations only. The pgvector extension, HNSW index and GIN (`tsvector`) index are created in migrations; similarity and hybrid search run as parameterized SQL through the query runner or query builder.

## Frontend layout

```
src/
  app/
    (auth)/signup · login · forgot-password · reset-password
    (app)/documents · chat · chat/[conversationId]
  components/
    ui/                shadcn/ui primitives
    ...                feature components (upload dropzone, document list, chat thread, citation chip)
  lib/
    env.ts             only place process.env is read (NEXT_PUBLIC_* only)
    api.ts             typed fetch client for the API (credentials: 'include')
```

Pages: signup, login, forgot password (and reset), documents (upload + list + versions + delete), chat (thread + upload for direct chatting).

## Data model (core entities)

| Entity               | Key columns                                                                                                                                                                      | Notes                                                                                                          |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `User`               | id, email (unique, citext), passwordHash                                                                                                                                         |                                                                                                                |
| `PasswordResetToken` | id, userId, tokenHash, expiresAt, usedAt                                                                                                                                         | single use                                                                                                     |
| `Document`           | id, userId, title, currentVersionId                                                                                                                                              |                                                                                                                |
| `DocumentVersion`    | id, documentId, userId, versionNo, filename, mime, sizeBytes, storageKey, sha256, status (`uploaded/parsing/embedding/ready/failed`), errorMessage, pageCount, isCurrent         | `userId` denormalized for join-free filtering; at most one current version per document (partial unique index) |
| `Chunk`              | id, versionId, documentId, userId, isCurrent, pageStart, pageEnd, sectionPath, kind (`prose/table`), text, tokenCount, contentHash, embedding `vector(768)`, embeddingModel, tsv | HNSW on embedding, GIN on tsv, index on `(userId, isCurrent)`                                                  |
| `Conversation`       | id, userId, title, documentScope                                                                                                                                                 |                                                                                                                |
| `Message`            | id, conversationId, userId, role, content, citations (ids only), grounded                                                                                                        | no quoted document text, so delete leaves nothing behind                                                       |

Job state lives in BullMQ (Redis); `DocumentVersion.status` is the user-visible source of truth. `ON DELETE CASCADE` from `Document` → `DocumentVersion` → `Chunk` makes hard delete one statement.

## Core flows

**Upload / re-upload** — `POST /documents` (multipart) → validate → store original in R2 (`{userId}/{versionId}`) → insert version(`uploaded`) → enqueue ingestion → `202`. Worker: parse → chunk → embed (reusing vectors by content hash) → insert chunks → one transaction: mark `ready`, set current, retire old version → purge old chunks.

**Ask** — `POST /conversations/:id/messages` → (rewrite if follow-up) → embed query → hybrid search scoped to user + current versions → threshold; abstain without an LLM call if weak → build prompt → stream answer over SSE via the provider chain → validate citations → persist → final event with citations.

**Delete** — `DELETE /documents/:id` → ownership check → one transaction deletes versions, chunks and derived rows → after commit enqueue R2 object removal (retried until confirmed).

## Scaling and reliability

- API is stateless (signed session cookie, no sticky sessions). SSE holds one connection per active answer; size limits and timeouts accordingly.
- Workers scale horizontally with bounded per-queue concurrency and per-user caps so one large upload doesn't starve others. Embedding calls are batched and retried with backoff; poison jobs go to a dead-letter queue with the reason stored on the version.
- Rate limits live in Redis so they hold across replicas.
- Search is always one user's chunks. Read replicas can serve search; if volume demands it, partition `chunks` by `userId` hash first and only then consider a dedicated vector engine behind a `VectorStore` interface.
- Provider calls have timeouts, bounded concurrency, retries with jitter and a fallback chain.
- Jobs are idempotent; graceful shutdown drains requests and jobs; `/health` and `/ready` (Postgres + Redis) endpoints; migrations follow expand → migrate → contract.

## Observability

Structured JSON logs with request/job ids (no document text or PII) · metrics (latency, queue depth and age, ingestion duration/failures, retrieval latency, abstain rate, provider latency/errors/fallbacks) · OpenTelemetry traces API → queue → worker · alerts on queue age, failure rate and provider errors.

## Key decisions

| Decision        | Choice                                                                                                                         | Why / trade-off                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repo shape      | Turborepo + Yarn 1 workspaces, two packages (`backend`, `frontend`)                                                            | One clone/install/`yarn verify`. Types are duplicated until a shared package is justified.                                                                                                                                                                                                                                                                                                                                                                                 |
| Datastore       | One PostgreSQL 16 + pgvector (+ `tsvector`) via TypeORM                                                                        | Delete, version swap and tenant scoping stay single transactions/queries. Search uses raw SQL because TypeORM has no hybrid-search abstraction.                                                                                                                                                                                                                                                                                                                            |
| Queue           | Redis + BullMQ, worker and API as separate processes                                                                           | Shared state for multiple replicas; ingestion load is isolated from request latency.                                                                                                                                                                                                                                                                                                                                                                                       |
| File storage    | Cloudflare R2 (S3 API via `@aws-sdk/client-s3`) behind `FileStorage`                                                           | Private bucket, signed URLs, immediate delete; swappable to any S3-compatible store.                                                                                                                                                                                                                                                                                                                                                                                       |
| Model providers | `LlmProvider` with Groq and Gemini adapters + config-driven fallback; `EmbeddingProvider` with a Gemini adapter (768 dims)     | Provider-agnostic; fallback improves availability. Store `embeddingModel` per chunk; changing the embedder means re-embedding. Document text goes to providers — see PRD §7.                                                                                                                                                                                                                                                                                               |
| Retrieval       | Hybrid vector + keyword in one SQL query with RRF; no LLM rerank by default                                                    | Lowest latency/cost; rerank only if evals justify it.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Versioning      | New row per upload; atomic swap of `isCurrent` after `ready`; purge old chunks                                                 | No window with zero or mixed content; failure leaves the old version current.                                                                                                                                                                                                                                                                                                                                                                                              |
| Delete          | Hard delete via FK cascade; R2 object removal after commit with retry; citations store ids only                                | Matches user expectation; backups/WAL residual risk is documented.                                                                                                                                                                                                                                                                                                                                                                                                         |
| UI              | Next.js App Router + Tailwind + shadcn/ui                                                                                      | Accessible primitives, consistent design, minimal custom CSS.                                                                                                                                                                                                                                                                                                                                                                                                              |
| API contract    | tsoa 6 (stable line) generates Express routes, request validation and the OpenAPI spec from controllers; Swagger UI at `/docs` | One source of truth: TypeScript types are the request schema, the validation and the documentation, so they cannot drift. Cost: generated files must be regenerated (`yarn generate`, automatic in dev and Turbo); tsoa's `@format` is documentation only, so use `@pattern`. Streaming answers (SSE) and multipart uploads are handled in controllers through the raw request/response and tsoa's `@UploadedFile`. tsoa 7 is still a release candidate, so 6.x is pinned. |
