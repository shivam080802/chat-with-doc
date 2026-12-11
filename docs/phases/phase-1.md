# Phase 1 — Auth

## Context

Phase 0 left auth as a stub: `expressAuthentication` always answers 401, `modules/auth/` is empty, the four auth pages are static forms, and `(app)` has no guard. Phase 1 makes the product multi-user: signup, login, refresh, logout, forgot/reset password (email through Gmail SMTP + Nodemailer), the auth middleware every later phase relies on, and a frontend that talks to it with axios + React Query and an auth interceptor.

**Status:** done. Verification results and deviations from the plan are at the end of this file.

Decisions from the user: access token + refresh token on signup and login; Gmail SMTP + Nodemailer; frontend uses axios + React Query with an interceptor; **private** pages = documents and chat, **public** pages = signup, login, forgot password (reset-password is public too). Phase plan is saved as `docs/phases/phase-1.md`; commit straight to `main`, push only when asked, no Claude attribution, no tests until the user raises them.

**Product rule touched:** PRD §4/§7 said "httpOnly cookie session + CSRF". This phase replaces that with access + refresh tokens (user's call). The PRD, architecture and rules are updated to match (rule 2, tenant isolation, is unchanged: `userId` still comes only from the verified token).

## Design

**Token model**

- **Access token:** short-lived JWT (HS256 via `jose`, `JWT_SECRET`), 15 min, claims `sub` (userId) + `iat`/`exp`. Returned in the JSON body, kept **in memory only** in the browser (never localStorage), sent as `Authorization: Bearer`. Verified statelessly in `expressAuthentication`, which sets `request.auth = { userId }`. Because it carries no ambient credential it is not CSRF-able, so no CSRF token is needed on normal routes.
- **Refresh token:** opaque 256-bit random value, 30 days, only in an `httpOnly`, `SameSite=Strict`, `Secure` (production) cookie `rt` with `Path=/auth`, so it is only ever sent to auth endpoints. Stored **hashed** (sha256) in `refresh_tokens`.
- **Rotation with reuse detection:** every refresh revokes the presented token and issues a new one in the same `family_id`. Presenting a revoked token outside a 10 s grace window revokes the whole family (theft signal). The grace window covers two tabs refreshing at once and lost responses. Logout revokes the family; password reset revokes every family of the user.
- `/auth/refresh` and `/auth/logout` are cookie-authenticated, so they get `SameSite=Strict` plus an `Origin` check against `CORS_ORIGIN` (small middleware) as CSRF defense.
- Trade-off recorded in Key decisions: a stolen access token works until it expires (≤15 min) even after logout; accepted for stateless verification.
- Deployment note: `SameSite=Strict` needs web and API on the same site (e.g. `app.x.com` + `api.x.com`; `localhost:3000`/`:4000` already qualifies).

**Passwords:** argon2id via `@node-rs/argon2` (prebuilt binaries, no node-gyp). Length 8–128 (upper bound stops hash-DoS). Login uses one generic `INVALID_CREDENTIALS` for unknown email and wrong password and verifies against a dummy hash when the user is missing, so timing doesn't reveal accounts. Signup with a taken email returns `409` (the user needs to know; rate-limited); forgot-password always returns the same `202`.

**Password reset:** random 256-bit token, stored hashed in `password_reset_tokens`, 30 min, single use; requesting a new one invalidates older unused ones. Link is `${APP_URL}/reset-password#token=…` (fragment, so it never reaches server logs or Referer). Reset runs in one transaction: lock the row, check unused/unexpired, set the new hash, mark used, revoke all refresh families.

**Email:** `EmailSender` interface in `providers/email/` (same pattern as the other providers) with an SMTP adapter (Nodemailer, `smtp.gmail.com:465` TLS, Gmail App Password). Sending is a BullMQ job (`email` queue, processed in the worker, retries with backoff) so the request returns immediately, response time can't reveal whether an account exists, and an SMTP outage doesn't fail the request. The job payload holds the link (token) briefly in Redis: success jobs are removed immediately, failed jobs after 1 h, and the token expires in 30 min anyway. If SMTP is not configured outside production the worker logs "email skipped" (recipient domain only, never the link). Gmail's daily sending cap is a stated limit; swapping providers means a new adapter only.

**Data model (migration `0002-auth`, hand-written SQL, explicit indexes)**

| Table                   | Columns                                                                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`                 | id, `email citext unique`, `password_hash`, timestamps                                                                                                |
| `refresh_tokens`        | id, `user_id` FK cascade, `family_id`, `token_hash unique`, `expires_at`, `revoked_at`, `created_at`; indexes on `user_id`, `family_id`, `expires_at` |
| `password_reset_tokens` | id, `user_id` FK cascade, `token_hash unique`, `expires_at`, `used_at`, `created_at`; index on `user_id`                                              |

A daily repeatable worker job (`auth:cleanup`) deletes expired/revoked token rows.

**API (tsoa `AuthController`, `@Route('auth')`, `@Tags('Auth')`)**

| Route                                          | Auth                       | Result                                                 | Rate limit (Redis)                      |
| ---------------------------------------------- | -------------------------- | ------------------------------------------------------ | --------------------------------------- |
| `POST /auth/signup` `{email,password}`         | none                       | `201` `{ user, accessToken, expiresIn }` + `rt` cookie | 5 / hour / IP                           |
| `POST /auth/login`                             | none                       | `200` same shape                                       | 10 / 15 min / IP and 5 / 15 min / email |
| `POST /auth/refresh`                           | `rt` cookie + Origin check | `200` new access token + rotated cookie                | 30 / min / IP                           |
| `POST /auth/logout`                            | `rt` cookie + Origin check | `204`, cookie cleared, family revoked                  | 30 / min / IP                           |
| `GET /auth/me`                                 | `@Security('bearer')`      | `{ user }`                                             | default                                 |
| `POST /auth/forgot-password` `{email}`         | none                       | `202` always                                           | 5 / hour / IP and 3 / hour / email      |
| `POST /auth/reset-password` `{token,password}` | none                       | `204`                                                  | 10 / hour / IP                          |

Validation is the tsoa parameter types with JSDoc constraints (`@pattern` for email, `@minLength`/`@maxLength`). Email is trimmed and lower-cased in the service. The `rateLimit` factory gains an optional `key` function so the per-email limits work (the body is parsed by `express.json` before `@Middlewares` runs; the key function coerces defensively).

## Backend steps

1. **Deps** (`yarn workspace @rag/backend add`): `jose`, `@node-rs/argon2`, `nodemailer`; dev `@types/nodemailer`. Cookies are set with Express `res.cookie` (no new package).
2. **Env** (`config/env.ts` + `.env.example` together): `JWT_SECRET` becomes required; add `ACCESS_TOKEN_TTL_SECONDS` (900), `REFRESH_TOKEN_TTL_DAYS` (30), `REFRESH_REUSE_GRACE_SECONDS` (10), `PASSWORD_RESET_TTL_MINUTES` (30), `APP_URL` (`http://localhost:3000`), `SMTP_HOST` (`smtp.gmail.com`), `SMTP_PORT` (465), `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`. In production a refine requires `SMTP_USER`/`SMTP_PASS` and rejects the `change-me` placeholder secret.
3. **Entities + migration:** `modules/auth/{user,refresh-token,password-reset-token}.entity.ts`, register in `database/entities.ts`; `migrations/0002-auth.ts`, register in `migrations/index.ts`.
4. **Auth helpers** in `modules/auth/`: `password.ts` (hash/verify/dummy verify), `tokens.ts` (sign/verify access JWT, `randomToken()`, `sha256()`), `refresh-cookie.ts` (set/clear with the cookie options above).
5. **`AuthService`** (no Express types): signup, login, refresh (transactional rotation + reuse detection + grace), logout, me, forgotPassword (enqueue), resetPassword (transaction). Throws `AppError`s (`INVALID_CREDENTIALS` 401, `CONFLICT` 409, `INVALID_RESET_TOKEN` 400, `UNAUTHORIZED` 401 for bad/missing refresh token).
6. **`AuthController`** per the table; reads `request.cookies.rt`; sets/clears the cookie through the helper; `@Middlewares(rateLimit(...))`, `requireSameOrigin` on refresh/logout.
7. **Middleware:** `authentication.ts` verifies `Authorization: Bearer` for `bearer`, sets `request.auth`, throws `UnauthorizedError` otherwise (expired and invalid are indistinguishable to the caller except a stable `TOKEN_EXPIRED` code the interceptor can use). New `middleware/same-origin.ts`. Update `tsoa.json` security scheme to `bearer` (http/bearer/JWT) so Swagger's Authorize button works.
8. **Email:** `providers/email/types.ts` (`EmailSender`), `providers/email/smtp.ts` (Nodemailer, TLS, pool off, timeouts), `modules/auth/password-reset.email.ts` (plain-text + minimal HTML template), `queue/queues.ts` adds `email` queue + payload type, `queue/processors/email.processor.ts`, registered in `register-workers.ts`. The worker builds the sender from env.
9. **Cleanup job:** repeatable `auth:cleanup` (daily) on the `system` queue, scheduled by the worker at boot (idempotent job id).
10. **Wiring:** `container.ts` registers `AuthController` with `AuthService` (dependencies passed through `AppDeps`: data source, queue producer, clock/random for swap); `logger.ts` redaction adds `*.accessToken`, `*.refreshToken` and `*.link`; `set-cookie` and `authorization` were already redacted and no request body is logged.

## Frontend steps

New deps (`yarn workspace @rag/frontend add`): `axios`, `@tanstack/react-query`.

1. **HTTP client** `lib/api/client.ts`: axios instance (`baseURL` from `lib/env.ts`, `withCredentials: true`). Request interceptor attaches `Authorization` from the in-memory `token-store`. Response interceptor: on `401` (not from an auth route, not already retried) run a **single-flight** `refreshSession()` shared by all concurrent requests, set the new token, replay the request; if refresh fails, clear token, clear the query cache and send the user to `/login?next=…` (callback registered by the provider). `lib/api.ts` is replaced; `ApiError` is kept and built from the `{ error: { code, message } }` shape through an interceptor so callers still get typed errors. Exports `getAccessToken()` and `refreshSession()` for the Phase 4 streaming fetch.
2. **Token store** `lib/auth/token-store.ts` (module variable, never persisted) and a tiny non-secret `rag.session` hint flag in localStorage, set on login/refresh success and cleared on logout/failure, so a signed-out visitor skips the boot refresh call.
3. **Providers** `app/providers.tsx` (`QueryClientProvider`, defaults: no retry on 4xx, sane `staleTime`), mounted in the root layout.
4. **Auth API + hooks** `features/auth/` (`api.ts`, `hooks.ts`): `useSession()` (query `['session']`: restore via refresh if hint set, then `GET /auth/me`), `useLogin`, `useSignup`, `useLogout`, `useForgotPassword`, `useResetPassword`. On login/signup success: set token, seed the session query, navigate to `next` or `/documents`. Logout clears token + hint + `queryClient.clear()`.
5. **Route guards (client-side):** `RequireAuth` wraps `(app)/layout.tsx` (skeleton while resolving, then redirect to `/login?next=`); `GuestOnly` wraps a new nested group `(auth)/(guest)/` containing login, signup, forgot-password (signed-in users go to `/documents`); `reset-password` stays directly under `(auth)` so it works whether or not a session exists. Decision: no Next middleware, because the refresh cookie belongs to the API origin and the access token is memory-only; the pages are thin shells with no server-rendered private data, and the API enforces real authorization. Documents and chat stay placeholders using the guard.
6. **Pages:** wire login, signup, forgot-password, reset-password with react-hook-form + zod resolver, shadcn `Field`s, inline field errors, API error message under the form, loading state on the button, sonner toast on forgot/reset success. Reset page reads the token from `location.hash`, strips it with `history.replaceState`, shows an "invalid or expired link" state with a link to request a new one. Forgot page shows the same neutral confirmation always. Signup/reset share the password schema (8–128 chars) and reset has a confirm field.
7. **Shell:** `user-menu.tsx` shows the signed-in email and a working Log out; `app/page.tsx` still redirects to `/documents` (the guard handles signed-out users).
8. `lib/types.ts` gains `User` and `AuthResponse`.

## Docs and rules

- Save this plan as `docs/phases/phase-1.md` (plan + status + deviations at the end, same shape as phase-0).
- `docs/prd.md`: §4 Auth, §7 Authentication, §10 row 1, §11 (email provider decided).
- `docs/architecture.md`: overview line ("session cookie" → bearer + refresh cookie), auth flow, data model (add the two token tables, `User.email` unchanged), scaling line ("signed session cookie"), Key decisions rows (token model, argon2id, Gmail SMTP behind `EmailSender` + queued sending, client-side route guard).
- `.claude/rules/backend.md`: `@Security('bearer')`, `getAuth`; `.claude/rules/frontend.md`: axios client + React Query, token in memory only, guards.
- `README.md`: one line on SMTP/App Password. `.env.example` is updated with the backend step.

## Risks

| Risk                                                                                               | Mitigation                                                                                                                         |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `@node-rs/argon2` fails to install on the Node/OS in use                                           | Verify on install; fall back to `argon2` (native build) only if needed, and say so                                                 |
| Gmail needs an App Password (2FA) and caps volume; I can't use real credentials                    | The user puts `SMTP_USER`/`SMTP_PASS` in their own `.env` (I never read it); I verify the flow against a local throwaway SMTP sink |
| Two tabs refresh at the same time                                                                  | Server grace window + in-tab single-flight                                                                                         |
| tsoa runs auth before `@Middlewares` and validation; body is unvalidated inside the rate-limit key | Key function coerces to string and falls back to IP                                                                                |
| Access token stays valid up to 15 min after logout                                                 | Documented trade-off; short TTL                                                                                                    |

## Verification

1. `yarn verify` passes (typecheck + build, both packages); `yarn format:check` passes.
2. `yarn db:up` → `yarn migrate` applies `0002`; tables and indexes exist (`psql \d`).
3. Backend smoke with curl against `yarn dev` (no secrets printed, `.env` untouched):
   - signup → 201 with access token + `Set-Cookie: rt=…; HttpOnly; SameSite=Strict; Path=/auth`; duplicate email → 409; weak password / extra field / bad email → 400 with paths only.
   - `GET /auth/me` with token → 200; without/with garbage → 401; Swagger shows the bearer scheme.
   - login right/wrong password and unknown email → 200 / identical 401 bodies.
   - refresh rotates the cookie; replaying the old cookie after the grace window → 401 and the family is revoked; replay inside the grace window works once more.
   - logout → 204, refresh with that cookie → 401; Origin mismatch on refresh → 403.
   - forgot-password for a real and an unknown email → identical `202`; with a local SMTP sink (scratchpad script, env overridden on the command line) the real one receives one email whose link has the `#token=` fragment; reset with it → 204; reuse → 400; old refresh cookie → 401; login with the new password → 200.
   - rate limits return 429 in the standard error shape; logs contain no passwords, tokens or cookies.
4. Frontend with the dev server and a real browser or scripted client: signed-out visit to `/documents` or `/chat` redirects to `/login?next=…`; signup lands on `/documents` showing the email in the user menu; reload keeps the session (silent refresh); signed-in visit to `/login` redirects to `/documents`; expiring the access token (short TTL for the test) triggers one refresh and the replayed request succeeds, and several concurrent requests cause exactly one refresh call; logout returns to `/login` and `/documents` is blocked again; forgot → email → reset → login works end to end; `yarn workspace @rag/frontend build` succeeds.
5. `git status` shows no `.env`, one lockfile.

## Definition of done

Verification passes; no secrets committed; plan, PRD, architecture, rules and README agree with the code; `docs/phases/phase-1.md` records results and deviations. Then one commit on `main` (no attribution trailer) and push only when the user says so.

## Results

`yarn verify` and `yarn format:check` pass. No automated tests were added (the project defers tests). Everything below was checked by hand against the running API, worker and web app; real Gmail delivery was not, because it needs the user's own App Password.

**API (curl, real Postgres and Redis, a local throwaway SMTP sink in place of Gmail):**

- Signup → `201`, access token in the body, `rt` cookie `HttpOnly; SameSite=Strict; Path=/auth`; duplicate email (any letter case) → `409`; bad email, short password and extra property → `400` with paths only.
- Login right / wrong password / unknown email → `200` / identical `401` bodies. `GET /auth/me` → `200` with a token, `401` with none or a garbage token; an expired token → `401 TOKEN_EXPIRED`.
- Refresh rotates the cookie; replaying a rotated token inside the 10 s grace works once more, after it → `401` and every token in the family is revoked. Logout → `204`, cookie cleared, the old cookie no longer refreshes. A foreign `Origin` on refresh → `403`; no cookie → `401`.
- Forgot password answers the same `202` for a real and an unknown email; the real one produced exactly one email whose link carries the token in the `#token=` fragment. Reset → `204`; reuse and bad tokens → `400`; an older link is dead once a newer one is requested; after a reset the old password and every earlier refresh cookie stop working while the new password and a fresh login work.
- Rate limits return `429` in the standard error shape (login by IP, forgot-password by email). Logs show `[redacted]` for cookies and contain no password, access/refresh token or reset token.

**Browser (system Chrome driven by a throwaway script, 28 checks):** signed-out `/documents` and `/chat` → `/login?next=…` with no refresh call; signup lands on `/documents` and the menu shows the email; only the non-secret `rag.session` flag is in localStorage and the `rt` cookie is invisible to JS; reload restores the session with exactly one refresh; signed-in visits to login/signup/forgot-password redirect to `/documents`; `?next=//evil.example` is ignored; logout returns to `/login` and clears cookie and flag; wrong password shows the API message; forgot → email → reset (token stripped from the address bar, confirm mismatch caught) → login with the new password works; a used link and a link without a token show the invalid-link state.

**Interceptor (the real axios client under Node with a cookie-jar stand-in, 6 s access token):** five concurrent calls with an expired token all succeed with exactly one refresh and each replayed once; after the session is revoked the call rejects with `ApiError 401`, the session-expired handler fires once, the token and flag are cleared and there is no retry loop.

## Deviations from the plan

- The two token tables extend the base entity, so they also have `updated_at` (the plan listed `created_at` only). Harmless and consistent with `users`.
- The tsoa security scheme is named `bearer` (not `session`); `@Security('bearer')`.
- Auth endpoints use a second axios instance (`authHttp`) with no token or refresh interceptors, so a failing refresh can never trigger another refresh. Authenticated calls use `api`.
- A refresh that fails with a network error does not sign the user out (only `401`/`403` from refresh ends the session), so a transient outage does not log people out.
- The post-login redirect is done in one place (`GuestOnly`), not in each form.
- Known, accepted: forgot-password for a real account does a little more work than for an unknown one (a few database writes and a queue add), so a very precise timing probe could tell them apart; the queue keeps SMTP out of the request path, which is the large part of the cost.
- Not done, by scope: email verification at signup, account deletion, "sign out everywhere" button, server-side session list.
- Tests, as agreed, are left for after the project is complete.
