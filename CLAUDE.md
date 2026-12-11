# CLAUDE.md

Multi-user "chat with your documents" RAG service. Yarn workspaces + Turborepo; `packages/backend` (Express API + BullMQ worker, TypeORM, PostgreSQL/pgvector, Redis) and `packages/frontend` (Next.js App Router, Tailwind, shadcn/ui). TypeScript throughout.

This file is an index. Read the doc that matches your task **before** editing.

| When you need…                                                    | Read                        |
| ----------------------------------------------------------------- | --------------------------- |
| What we are building, product rules, RAG pipeline, security       | `docs/prd.md`               |
| How it is built: flow, layout, data model, scaling, decisions     | `docs/architecture.md`      |
| Backend conventions (loads automatically in `packages/backend`)   | `.claude/rules/backend.md`  |
| Frontend conventions (loads automatically in `packages/frontend`) | `.claude/rules/frontend.md` |
| Phase plans (one file per phase, created when a phase starts)     | `docs/phases/`              |

Working agreements:

- Work phase by phase. Do only the phase the user has initiated, following its plan in `docs/phases/`.
- Product rules in `docs/prd.md` §5 are non-negotiable.
- Run `yarn verify` before reporting work done; report failures honestly.
- Record non-trivial design choices in "Key decisions" in `docs/architecture.md`.
- Ask before adding paid services, changing a product rule, force-pushing, or touching real API keys.
- Use `yarn`, never `npm install`; never commit a second lockfile or `.env`.

Commands (repo root): `yarn dev` · `yarn verify` (typecheck + test + build) · `yarn db:up` (Postgres, Redis) · `yarn format`.
