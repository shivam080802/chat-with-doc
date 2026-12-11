# Phase 0 — Lay down the structure

## Context

The scaffold from earlier (Turborepo + Yarn workspaces, two packages, PRD, architecture, two rule files) builds and passes `yarn verify`, but the packages are only skeletons. Phase 0 turns them into the structure every later phase plugs into, so Phase 1 (auth) can add one module without touching plumbing.

Decisions from the user for this phase:

- **Scope:** code structure + the `docker-compose.yml` for local infra (Postgres+pgvector, Redis). **No app Dockerfiles, no CI.**
- **Frontend:** app shell + shadcn/ui + placeholder routes for every page.
- Phases are initiated one at a time by the user and pushed when complete.

**Status:** done. Verification results and deviations from the plan are at the end of this file.

## Scope

**In:** backend layers, config, errors, logging, middleware, TypeORM data source + migration runner, BullMQ queue + separate worker process, provider/storage _interfaces_ with the LLM fallback chain, one reference module (`health`) that demonstrates route → middleware → controller → service, frontend shell with shadcn/ui and all page placeholders, compose + env + docs alignment.

**Out (belongs to later phases):** any auth logic or entities beyond a base entity (Phase 1/2); real R2, Gemini and Groq adapters and their SDKs (added by the phase that first uses them: storage and embeddings in Phase 2, LLM in Phase 4); Dockerfiles and CI; ESLint.

## Steps

### 0. Housekeeping

- Update the PRD phase table row 0 to "Code structure and local infra compose" (drop "Docker/CI").
- Remove the `start:all` script from the root `package.json` (there are no app images to build yet) and fix the comment in `docker-compose.yml`.
- `git init` and commit the current scaffold so Phase 0 diffs are reviewable. Ask the user before committing.

### 1. Backend toolchain

- Entries: rename `src/index.ts` → `src/server.ts`; add `src/worker.ts`. Scripts in `packages/backend/package.json`: `dev` (server + worker together via `concurrently`), `dev:server`, `dev:worker`, `start`, `start:worker`, `build`, `typecheck`, `test` (unit only), `test:integration`, `migration:run`, `migration:revert`.
- Add deps: `typeorm`, `pg`, `reflect-metadata`, `ioredis`, `bullmq`, `pino`, `pino-http`, `cookie-parser`, `express-rate-limit`, `rate-limit-redis`, `typeorm-naming-strategies`; dev: `concurrently`, `@types/pg`, `@types/cookie-parser`, `supertest`, `@types/supertest`.
- `tsconfig.json`: `experimentalDecorators: true`, `emitDecoratorMetadata: false` (every column declares its type explicitly), `useDefineForClassFields: false` (required by TypeORM with an ES2022 target).
- Vitest is installed with an empty `test` task. Tests are deferred until the project is complete.

### 2. Config, errors, logging (`config/`, `lib/`)

- `config/env.ts`: `DATABASE_URL` and `REDIS_URL` required; add `TEST_DATABASE_URL`, `LOG_LEVEL`; `JWT_SECRET` stays optional until Phase 1. Keep `.env.example` in sync.
- `lib/errors.ts`: `AppError(code, status, message, details?)` + `NotFoundError`, `UnauthorizedError`, `ForbiddenError`, `ValidationError`, `ConflictError`, `RateLimitedError`.
- `lib/logger.ts`: pino, redacts `authorization`, `cookie`, `password`, `token`; no request/response bodies are ever logged.

### 3. Middleware (`middleware/`)

Order in `app.ts`: `requestId` → `pino-http` → `helmet` → `cors` → `express.json` → `cookie-parser` → routes → `notFound` → `errorHandler`. Express 5 forwards async errors, so no async wrapper is needed.

- `requestId`, `notFound`, `errorHandler` (`AppError` → `{ error: { code, message, details? } }`; unknown errors → generic 500, no stack).
- Request validation comes from tsoa (parameter types and JSDoc constraints); `ValidateError` is mapped to `VALIDATION_ERROR` (400) by the error handler.
- `rateLimit(options)` factory backed by Redis (works across replicas); key by user id when authenticated, else IP.
- `middleware/authentication.ts`: `expressAuthentication` for `@Security('session')` plus `getAuth(request)`, and `types/express.d.ts` augmenting `req.auth`. In Phase 0 protected routes always answer 401; Phase 1 plugs in session verification.

### 4. Database (`database/`)

- `data-source.ts`: TypeORM `DataSource` (postgres, `synchronize: false`, snake_case naming strategy, **explicit entity and migration arrays**, no globs, so it works from both `tsx` and compiled `dist`).
- `base.entity.ts`: abstract entity (`id uuid`, `createdAt`, `updatedAt`) — the first real decorator use, proving the toolchain.
- `migrations/0001-extensions.ts`: `CREATE EXTENSION IF NOT EXISTS vector` and `citext`.
- `migrate.ts`: tiny runner (`run` / `revert`) so we don't depend on the TypeORM CLI under ESM.

### 5. Queue and worker (`queue/`, `worker.ts`)

- `queue/connection.ts`: ioredis with `maxRetriesPerRequest: null` (BullMQ requirement), separate connections for queues and workers.
- `queue/queues.ts`: queue-name constants (`ingestion`, `file-cleanup`, `system`) and typed job payloads; `createQueue()` helper.
- `worker.ts`: boots DB + Redis, registers a processor registry (initially only `system:ping`), graceful shutdown on SIGTERM/SIGINT (close workers, then connections). `system:ping` exists to prove API ↔ Redis ↔ worker end to end; later phases add real processors.

### 6. Provider interfaces (`providers/`)

- `llm/types.ts`: `LlmProvider` (`stream`, `complete`), message and chunk types, `ProviderError { retryable }`.
- `llm/fallback.ts`: `FallbackLlmProvider(chain)` fails over on retryable errors (timeout, 429, 5xx) **only before the first token is emitted**; non-retryable errors propagate; all-failed → aggregate error. Plus a `FakeLlmProvider` test helper.
- `embedding/types.ts`: `EmbeddingProvider` (`embedDocuments`, `embedQuery`, `model`, `dimensions`).
- `storage/types.ts`: `FileStorage` (`put`, `getStream`, `signedUrl`, `delete`).
- No vendor SDKs and no factory yet; the first adapter brings its factory.

### 7. Reference module: `modules/health`

`health.controller.ts` (tsoa decorators) → `health.service.ts`.

- `GET /health` (liveness, no dependencies) and `GET /ready` (Postgres `SELECT 1` + Redis `PING`; 503 with per-dependency status if either fails).
- This is the template every later module copies. Controllers are registered in `container.ts`. Other module folders (`auth`, `documents`, `ingestion`, `retrieval`, `chat`) keep `.gitkeep` until their phase.

### 8. Frontend: shadcn/ui and shell

- Run `npx shadcn@latest init` in `packages/frontend` (Next 16, Tailwind v4, `src/` layout). Confirm only `yarn.lock` changes and the CLI used yarn.
- Add components: `button input label textarea card form badge skeleton scroll-area separator dropdown-menu alert-dialog sonner`; add `react-hook-form`, `@hookform/resolvers`, `zod`.
- `app/layout.tsx`: fonts, `<Toaster />`, metadata. `(auth)/layout.tsx`: centered card layout. `(app)/layout.tsx`: shell with header, nav (Documents, Chat), user-menu placeholder.
- `lib/api.ts`: `apiFetch` (base URL from `lib/env.ts`, `credentials: 'include'`, JSON helpers), `ApiError` parsing `{ error: { code, message } }`. `lib/types.ts`: `Document`, `DocumentVersion` (+ status union), `Conversation`, `Message`, `Citation`, mirroring `docs/architecture.md`.

### 9. Frontend: page placeholders (static, no behavior)

- `(auth)/signup`, `login`, `forgot-password`, `reset-password`: form UI with shadcn components, no submit handlers.
- `(app)/documents`: upload dropzone placeholder, empty-state list, status badge component.
- `(app)/chat` and `chat/[conversationId]`: conversation sidebar, empty thread, composer with an upload button, citation chip component.
- `/` redirects to `/documents` (real auth gating arrives in Phase 1).
- Feature components in `components/documents/` (`upload-dropzone`, `document-list`, `status-badge`) and `components/chat/` (`message-thread`, `composer`, `citation-chip`) take typed props; pages render empty states, no mock data.

### 10. Docs and rules alignment

- Refresh `docs/architecture.md` and `.claude/rules/backend.md` where names changed; update README quick start (`yarn db:up` → `migration:run` → `yarn dev`).
- Update `.env.example`, `env.ts` and compose together.

## Risks and mitigations

| Risk                                                                                           | Mitigation                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TypeScript 7 + `tsx`/esbuild and TypeORM decorators (no `emitDecoratorMetadata` under esbuild) | Explicit column types everywhere; `BaseEntity` is loaded by a test and compiled by `tsc` in step 4 to prove it. If decorators fail, fall back to TypeORM `EntitySchema` (decorator-free) before Phase 1. |
| TypeORM entity globs under ESM/`dist`                                                          | Explicit arrays only.                                                                                                                                                                                    |
| BullMQ and ioredis connection options                                                          | `maxRetriesPerRequest: null`, separate connections; covered by the `system:ping` integration test.                                                                                                       |
| shadcn CLI mutating the lockfile or package manager                                            | Check `git diff`/`yarn.lock` after init; no `package-lock.json`.                                                                                                                                         |
| Compose init script runs only on a fresh volume                                                | Documented: `docker compose down -v` to recreate `rag_test`.                                                                                                                                             |

## Verification

1. `yarn verify` passes (typecheck and build for both packages).
2. `yarn db:up` → both containers healthy; `yarn workspace @rag/backend migration:run` applies `0001`; `psql` shows the `vector` and `citext` extensions and the `rag_test` database.
3. `yarn generate` produces `src/generated/routes.ts` and `swagger.json`; `/docs` and `/openapi.json` respond.
4. `GET /health` and `GET /ready` behave as described below; an unknown route returns the standard 404 error shape.
5. `yarn dev`: `curl localhost:4000/health` → 200; `curl localhost:4000/ready` → 200; stop Redis → `/ready` → 503; logs show request ids and no cookie/password values.
6. Frontend: `/login /signup /forgot-password /reset-password /documents /chat` render in dev; `yarn workspace @rag/frontend build` succeeds; `git status` shows only `yarn.lock` as the lockfile.

## Definition of done

All verification steps pass; no secrets or `.env` committed; `docs/phases/phase-0.md`, PRD, architecture, rules and README agree with the code. Suggested commits (one logical change each): toolchain and tsconfig · config/errors/logging · middleware · database + migration · queue + worker · provider interfaces · health module + app wiring · shadcn init + shell · page placeholders · docs.

## Outcome

Verified on 2026-12-11:

- `yarn verify` passes: typecheck and build for both packages. There are no tests yet by decision; they are added after the project is complete, starting with RAG evaluation.
- Migration `0001` applies and reverts against Postgres; the `vector` and `citext` extensions install and a 768-dimension vector query works.
- Manual smoke with `yarn dev`: `/health` 200, `/ready` 200; with Redis stopped `/ready` 503 while `/health` stays 200; recovers when Redis returns; no cookie, password or authorization values in logs. The worker processed a `system:ping` job.
- tsoa (see below): `/openapi.json` and `/docs` served, spec regenerates on controller changes in `yarn dev`, `@Security` rejects before validation (401), validation errors return paths and messages only and reject extra properties.
- All frontend routes render (`/`, `/login`, `/signup`, `/forgot-password`, `/reset-password`, `/documents`, `/chat`, `/chat/[id]`); production build succeeds; `yarn.lock` is the only lockfile.
- TypeORM decorators work under TypeScript 7 and `tsx` with `emitDecoratorMetadata` off and explicit column types, so the `EntitySchema` fallback was not needed.

## API layer: tsoa (added after the first pass)

Routes, request validation and the OpenAPI spec come from tsoa 6.6 (the stable line; 7.x is a release candidate). tsoa runs its own nested TypeScript 5.x for analysis, so it coexists with TypeScript 7 in the repo.

- `tsoa.json`: controllers in `src/modules/**/*.controller.ts`, output to `src/generated/` (gitignored, regenerated by `yarn generate`, `yarn dev` and a Turbo `generate` task before typecheck/build/test; also on `yarn install` via `postinstall`).
- Request flow is now decorators on the controller: `@Route`/`@Get`/`@Post` → `@Security('session')` → generated validation → `@Middlewares` → controller → service.
- `ioc.ts` + `container.ts`: a per-request controller container so controllers get their services injected (tsoa controllers keep per-request state and must not be shared).
- The earlier hand-written `validate` (zod) middleware, `requireAuth` middleware and `*.routes.ts` files were removed; zod remains for env parsing.
- Swagger UI at `/docs`, spec at `/openapi.json`; on by default outside production, controlled by `API_DOCS_ENABLED`.
- Caveat for Phase 1: tsoa's `@format email` is documentation only; enforce email shape with `@pattern`.

## Deviations from the plan

| Plan                                              | What was done                                                                              | Why                                                                                               |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `typeorm-naming-strategies`                       | Local `SnakeNamingStrategy` in `database/`                                                 | The package only supports TypeORM 0.2/0.3; the installed TypeORM is 1.x                           |
| shadcn `form` component                           | shadcn `field` component with react-hook-form                                              | The current shadcn registry replaced `form` with `field`                                          |
| shadcn default `cn` helper                        | `clsx` + `tailwind-merge` in `src/lib/utils.ts`                                            | The CLI now re-exports `cn` from a small third-party package; the standard pair is widely audited |
| `docker compose`                                  | `scripts/compose.sh` wrapper, `POSTGRES_PORT` / `REDIS_PORT` env vars, `--wait` on `db:up` | Works with either the compose plugin or the standalone binary; avoids host port clashes           |
| zod `validate` middleware and hand-written routes | tsoa-generated routes and validation                                                       | Requested: tsoa for Swagger; one source of truth for types, validation and docs                   |
| Unit and integration tests, test database         | Removed                                                                                    | Requested: tests are discussed after project completion, for RAG evaluation only                  |
| Rate limiter behavior                             | Fails open if Redis errors                                                                 | Availability over strictness; `/ready` reports Redis health separately                            |

## Notes for Phase 1

- `expressAuthentication` currently always rejects; Phase 1 verifies the session cookie (`sid`) and sets `request.auth`.
- Add `JWT_SECRET` (min 32 chars) to the real `.env`; `.env.example` has a placeholder.
- Auth pages are static; Phase 1 wires react-hook-form + zod and `apiFetch`. Frontend request/response types are hand-written in `lib/types.ts`; generating them from `/openapi.json` is an option.
- Password-reset email provider is still undecided.
