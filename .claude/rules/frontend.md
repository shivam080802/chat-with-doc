---
paths:
  - 'packages/frontend/**'
---

# Frontend conventions

Next.js App Router + Tailwind v4 + shadcn/ui + TypeScript. Product rules: `docs/prd.md` §5. Layout: `docs/architecture.md`.

- **Pages:** signup, login, forgot password (+ reset), documents (upload, list, versions, delete), chat (thread + upload for direct chatting).
- Use shadcn/ui primitives from `src/components/ui/` (add more with `npx shadcn@latest add <name>`; forms use `Field`/`FieldLabel`/`FieldError` with react-hook-form + zod). `cn()` in `src/lib/utils.ts` is clsx + tailwind-merge. Compose feature components from them. Tailwind utilities for the rest; extract a component on the third repetition.
- Thin client: no business logic, DB access or secrets. All of that lives in `@rag/backend`. `process.env` is read only in `src/lib/env.ts` (`NEXT_PUBLIC_*`) and `src/lib/server-env.ts` (server-only values for route handlers; never import it from client components).
- **API calls:** authenticated calls use the axios `api` client (`src/lib/api`), whose interceptors attach the bearer token and, on a 401, refresh once and replay. Auth endpoints use `authHttp`, which is same-origin: `src/app/auth/[...path]/route.ts` forwards `/auth/*` to the API so the refresh cookie stays first-party on any hosting. Nothing else goes through it. Server state goes through React Query hooks (`src/features/<feature>/hooks.ts`). Errors are always `ApiError`. Streaming requests (chat) cannot use the interceptor: call `refreshSession()` first and read the token with `tokenStore.get()`.
- **Tokens:** the access token lives in memory (`src/lib/auth/token-store.ts`) only. Never put tokens in localStorage, cookies set from JS, or the DOM; the refresh token is an httpOnly cookie the browser handles.
- **Public / private pages:** private pages (`(app)/…`) are wrapped by `RequireAuth`; login, signup and forgot-password live under `(auth)/(guest)/` and are wrapped by `GuestOnly`; reset-password is public and unguarded. New private pages go under `(app)`. Guards are UX; the API enforces access.
- Server Components by default. `'use client'` only for interactivity (forms, upload dropzone, chat streaming).
- Every answer renders its citations (document, version, page) as visible, clickable elements. No valid sources means the "not found in your documents" state, never an empty confident bubble.
- Show document status (processing / ready / failed) and the current version. Delete needs explicit confirmation and says it is permanent.
- Render model output as text or sanitized markdown. Never `dangerouslySetInnerHTML` on model or document content.
- Handle loading, empty, error and streaming-interrupted states for every async view. Accessible by default: labelled inputs, focus states, keyboard-submit chat.
- Commands: `yarn workspace @rag/frontend dev|build|typecheck`. Dev server :3000, API expected on :4000.
