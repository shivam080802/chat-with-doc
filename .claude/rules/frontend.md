---
paths:
  - 'packages/frontend/**'
---

# Frontend conventions

Next.js App Router + Tailwind v4 + shadcn/ui + TypeScript. Product rules: `docs/prd.md` §5. Layout: `docs/architecture.md`.

- **Pages:** signup, login, forgot password (+ reset), documents (upload, list, versions, delete), chat (thread + upload for direct chatting).
- Use shadcn/ui primitives from `src/components/ui/` (add more with `npx shadcn@latest add <name>`; forms use `Field`/`FieldLabel`/`FieldError` with react-hook-form + zod). `cn()` in `src/lib/utils.ts` is clsx + tailwind-merge. Compose feature components from them. Tailwind utilities for the rest; extract a component on the third repetition.
- Thin client: no business logic, DB access or secrets. All of that lives in `@rag/backend`. `process.env` is read only in `src/lib/env.ts` (`NEXT_PUBLIC_*` only). Backend calls go through `src/lib/api.ts`.
- Server Components by default. `'use client'` only for interactivity (forms, upload dropzone, chat streaming).
- Every answer renders its citations (document, version, page) as visible, clickable elements. No valid sources means the "not found in your documents" state, never an empty confident bubble.
- Show document status (processing / ready / failed) and the current version. Delete needs explicit confirmation and says it is permanent.
- Render model output as text or sanitized markdown. Never `dangerouslySetInnerHTML` on model or document content.
- Handle loading, empty, error and streaming-interrupted states for every async view. Accessible by default: labelled inputs, focus states, keyboard-submit chat.
- Commands: `yarn workspace @rag/frontend dev|build|typecheck`. Dev server :3000, API expected on :4000.
