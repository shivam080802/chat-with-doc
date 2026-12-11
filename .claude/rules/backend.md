---
paths:
  - 'packages/backend/**'
---

# Backend conventions

Express 5 + TypeScript (ESM, `NodeNext`: **relative imports need the `.js` extension**) + tsoa (routes, request validation, OpenAPI) + TypeORM on PostgreSQL/pgvector + BullMQ on Redis. Product rules: `docs/prd.md` §5. Layout and flows: `docs/architecture.md`.

## Request flow

`route → auth / validation / middleware → controller → service`, expressed with tsoa decorators on the controller:

- **Route:** `@Route('documents')` + `@Get()` / `@Post()` on the controller method.
- **Auth:** `@Security('bearer')` runs `expressAuthentication` (`middleware/authentication.ts`) first: it verifies the `Authorization: Bearer` access-token JWT and sets `request.auth`; read it with `getAuth(request)`. Routes that are public simply omit `@Security`.
- **Validation:** the parameter types are the schema (`@Body() body: SignupRequest`, `@Query()`, `@Path()`). tsoa generates and enforces the validation, and extra properties are rejected. Constrain fields with JSDoc (`@minLength`, `@maxLength`, `@pattern`, `@minimum`, `@isInt`). `@format` is documentation only, so use `@pattern` for emails. Mind that validation runs after auth.
- **Extra middleware:** `@Middlewares(rateLimit({...}))` (runs after auth, so per-user limits see the user).
- **Controller:** extends tsoa `Controller`; translates HTTP to one service call and back. Document outcomes with `@Response`/`@SuccessResponse`/`@Tags`; use `this.setStatus()` for non-200. No business logic, no queries.
- **Service:** business logic using TypeORM repositories and providers. No Express types.
- Cookie-authenticated routes (only `/auth/refresh` and `/auth/logout`) also use `requireSameOrigin`. Never read the refresh cookie anywhere else.
- Throw typed `AppError`s (`lib/errors.ts`); one error middleware formats them. tsoa validation failures become `VALIDATION_ERROR` with paths and messages only (never submitted values).

## Adding a module

1. `modules/<name>/<name>.controller.ts`, `<name>.service.ts`, `<name>.entity.ts` (if it has tables). Copy `modules/health` for the shape.
2. Register the controller in `container.ts` (`buildContainer`). Controllers are built per request with their service.
3. Run `yarn generate` (also runs on `yarn dev` and via Turbo before typecheck/build). It writes `src/generated/routes.ts` and `swagger.json`, which are **not committed**.
4. Append entities to `database/entities.ts` and migrations to `database/migrations/index.ts`. Entities extend `AppBaseEntity` and declare explicit column types.

API docs are served at `/docs` and `/openapi.json` (on outside production, `API_DOCS_ENABLED`).

## Adding a document format

1. `modules/ingestion/parsers/<type>.parser.ts` returning a `ParsedDocument` (blocks with `loc`; throw `ParseError(code, user-safe message)` for bad files; never log content).
2. Register it in `parsers/index.ts`, add the format to `DocumentFormat` and the `format` CHECK (migration), and the extension + byte check to `modules/documents/file-type.ts`.
3. Mirror the extension in the frontend's `features/documents/constants.ts`. The chunker needs no change. Bump a parser's id (`pdf@2`) when its output changes.

## Rules

- `user_id` comes from `getAuth(request)` only. Every query on user data includes it in the SQL itself, including vector and keyword search. Foreign ids return `404`.
- API and worker are separate processes (`src/server.ts`, `src/worker.ts`) sharing the same code. The API stays stateless: no local disk or in-memory state another replica needs. Rate limits and caches live in Redis.
- TypeORM `synchronize` stays off. Schema changes are migrations only.
- Outgoing email goes through `EmailSender` and the `email` queue, never directly from a request handler. Never put a token, link or password in a log field.
- LLM, embedding and storage access goes through the interfaces in `src/providers/`. Services never import a vendor SDK directly.
- Prompts live in `modules/chat/prompts.ts` as versioned constants. Retrieved text goes inside `<document>` delimiters only.
- `process.env` is read only in `config/env.ts` (zod). Every variable is listed in `.env.example`. Never log document text, prompts, tokens or keys.
- `strict` TypeScript. No `any`: use `unknown`.
- Commands (repo root): `yarn dev` (API + worker + spec watcher), `yarn generate`, `yarn migrate`, `yarn verify`.
