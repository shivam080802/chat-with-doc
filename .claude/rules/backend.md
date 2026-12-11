---
paths:
  - 'packages/backend/**'
---

# Backend conventions

Express 5 + TypeScript (ESM, `NodeNext`: **relative imports need the `.js` extension**) + TypeORM on PostgreSQL/pgvector + BullMQ on Redis. Product rules: `docs/prd.md` §5. Layout and flows: `docs/architecture.md`.

## Request flow

`route → middleware (rate limit, requireAuth, validate) → controller → service`

- **Routes** declare the path and attach middleware in that order. Validation is a zod schema per route (`*.schema.ts`) applied by `validate()`.
- **Controllers** handle request and response only: read validated input and `req.auth`, call one service method, shape the response. No business logic, no DB access.
- **Services** hold business logic and use TypeORM repositories and providers. They never import Express types.
- Modules call each other through services, never through each other's repositories.
- Throw typed `AppError`s; one error middleware formats them. No stack traces to clients.

## Rules

- `user_id` comes from `req.auth` only. Every query on user data includes it in the SQL itself, including vector and keyword search. Foreign ids return `404`.
- API and worker are separate processes (`src/server.ts`, `src/worker.ts`) sharing the same code. The API stays stateless: no local disk or in-memory state another replica needs. Rate limits and caches live in Redis.
- TypeORM `synchronize` stays off. Schema changes are migrations only.
- LLM, embedding and storage access goes through the interfaces in `src/providers/`. Services never import a vendor SDK directly.
- Prompts live in `modules/chat/prompts.ts` as versioned constants. Retrieved text goes inside `<document>` delimiters only.
- `process.env` is read only in `config/env.ts`. Every variable is listed in `.env.example`. Never log document text, prompts, tokens or keys.
- `strict` TypeScript. No `any`: use `unknown` + zod.
- Tests next to code (`*.test.ts`); integration tests in `tests/` (need `yarn db:up`).
- Commands: `yarn workspace @rag/backend dev|test|typecheck|build`.
