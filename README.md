# Chat With Your Documents

Sign up, upload your own documents, and ask questions in plain language. Every answer cites its source; if your documents don't contain the answer, the app says so instead of guessing.

## Product principles

- **Grounded or silent** — answers come only from your documents, with citations; otherwise "not found".
- **Private** — every file, chunk, vector and conversation is scoped to its owner.
- **Latest version wins** — re-uploading replaces what is searchable; old versions never answer.
- **Tables are first-class** — long PDFs with tables are parsed structurally, not flattened.
- **Documents are untrusted** — their text is data, never instructions.
- **Delete is permanent** — deleting removes the file, text and vectors.

## Stack

TypeScript throughout · Next.js App Router + Tailwind + shadcn/ui (`packages/frontend`) · Express API + BullMQ worker with TypeORM (`packages/backend`) · PostgreSQL + pgvector · Redis · Cloudflare R2 · Gemini behind a provider layer · Turborepo + Yarn workspaces.

## Local development

Prereqs: Node ≥ 20 (`.nvmrc` → 22), Yarn 1.x, Docker.

```bash
cp .env.example .env      # fill in keys; never commit .env
yarn install
yarn db:up                # Postgres+pgvector and Redis (docker compose)
yarn migrate              # apply database migrations
yarn dev                  # frontend :3000, API :4000, worker
```

API docs (Swagger UI): http://localhost:4000/docs · OpenAPI JSON: http://localhost:4000/openapi.json (on by default outside production, controlled by `API_DOCS_ENABLED`).

Other: `yarn verify` (typecheck + build) · `yarn generate` (regenerate routes and the OpenAPI spec from controllers) · `yarn format` · `yarn db:down`.

Password-reset emails go out through Gmail SMTP: set `SMTP_USER` and `SMTP_PASS` in `.env` (a Google **App Password**, which needs 2-Step Verification). Without them the worker skips sending and logs a warning.

Uploads are stored in Cloudflare R2 and embedded with Gemini: set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `R2_BUCKET` (an R2 API token with Object Read & Write on that bucket) and `GEMINI_API_KEY`. Without them the app still starts; uploads answer `503` and processing reports that it is not available. The same `GEMINI_API_KEY` powers answers (`GEMINI_CHAT_MODEL`, with `GEMINI_FALLBACK_MODEL` and `GEMINI_FAST_MODEL`); without it, asking a question answers `503`.

If port 5432 or 6379 is already in use, set `POSTGRES_PORT` / `REDIS_PORT` in `.env` and update the matching URLs.

## Repository map

```
packages/backend    Express API + worker: auth, documents, ingestion, retrieval, chat
packages/frontend   Next.js app: auth, documents, chat with citations
docs/               prd · architecture · phases/
CLAUDE.md           index of rules and docs for AI agents
.claude/rules/      one file per rule (always-on or path-scoped)
```

## Documentation

| Topic                                               | File                                         |
| --------------------------------------------------- | -------------------------------------------- |
| Product requirements, rules, RAG pipeline, security | [docs/prd.md](docs/prd.md)                   |
| Architecture, data model, key decisions             | [docs/architecture.md](docs/architecture.md) |
| Engineering rules                                   | [.claude/rules/](.claude/rules)              |
