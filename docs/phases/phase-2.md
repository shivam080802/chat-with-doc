# Phase 2 — Documents: upload and ingestion

## Context

Phases 0–1 delivered the structure and auth. Phase 2 lets a signed-in user upload documents and turns each one into searchable, well-formed chunks: **upload → store (R2) → parse → structure-aware chunk → embed → store**. Answering questions (retrieval, chat) stays in Phase 4; re-upload/versions UI and delete are Phase 3. The data model is built version-ready now so Phase 3 only adds behaviour.

The hard part is quality across very different inputs: a two-line TXT, a Markdown README with code and tables, a Word contract with numbered clauses, a 300-page PDF annual report with multi-column pages, running headers and financial tables, a CSV export, a multi-sheet XLSX. Bad parsing or chunking here caps answer quality later, whatever the LLM.

Decisions from the user:

- **Multi-parser architecture:** a dedicated free library per file type, all feeding one normalized structure, then one **structure-aware chunker**.
- **File types:** PDF, DOCX, TXT, Markdown, CSV, XLSX.
- **Scope:** through embeddings (documents end `ready` and searchable).
- **Storage:** real Cloudflare R2 from now on (the user adds R2 keys and a Gemini key to their own `.env`; I never read it).
- Standing: phase plan saved to `docs/phases/phase-2.md`; one commit on `main`, no attribution; push only when asked; no test files (RAG evaluation comes after the project); no paid services without asking.

## Approach at a glance

```
POST /documents (multipart) ─▶ auth ─▶ multer StorageEngine ─▶ streams to R2 while hashing + sniffing type
        │                                                      (no buffering in API memory)
        └─▶ document + version(status=uploaded) ─▶ enqueue `ingestion` job ─▶ 202

worker: load bytes from R2
   └─▶ parse in a sandboxed worker thread (memory cap + timeout)   ← parser chosen by detected type
          PDF  : pdfjs-dist layout analysis (+ ruled-table detection)     → ParsedDocument
          DOCX : mammoth → semantic HTML → blocks                           (normalized blocks,
          MD   : marked lexer (GFM tables, code, lists)                     one shape for all
          TXT  : encoding detection + paragraph/heading heuristics          formats)
          CSV  : papaparse (delimiter + header detection)
          XLSX : exceljs (per sheet, merged cells, cached formula values)
   └─▶ structure-aware chunker (format-agnostic) ─▶ chunks with section path, pages, kind
   └─▶ embed (Gemini, 768d, RETRIEVAL_DOCUMENT; reuse vectors by content hash)
   └─▶ insert chunks ─▶ one transaction: version ready + current
```

## 1. Normalized document model (the contract between parsers and chunker)

Every parser returns the same `ParsedDocument`, so the chunker never knows the file type and a parser can be replaced without touching anything else.

```ts
type Loc = { page?: number; sheet?: string; line?: number }; // where the block came from
type Block =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string; loc: Loc }
  | { kind: 'paragraph'; text: string; loc: Loc }
  | { kind: 'list'; ordered: boolean; items: string[]; loc: Loc }
  | {
      kind: 'table';
      caption?: string;
      header: string[][];
      rows: string[][];
      loc: Loc;
      locEnd?: Loc;
    }
  | { kind: 'code'; lang?: string; text: string; loc: Loc };
interface ParsedDocument {
  format: 'pdf' | 'docx' | 'md' | 'txt' | 'csv' | 'xlsx';
  title?: string; // PDF/DOCX metadata or first H1, else filename
  pageCount?: number;
  blocks: Block[];
  warnings: ParseWarning[]; // e.g. image-only pages, truncated sheet, skipped embedded objects
  parser: string; // "pdf@1" etc., stored on the version for re-ingest decisions
}
```

Text is normalised once in a shared helper: Unicode NFKC (ligatures like `ﬁ`), de-hyphenation across line breaks, whitespace collapse, control characters stripped.

## 2. Parsers (one per type, all free, permissive licences)

| Type         | Library                                                                                                                      | What the parser does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **PDF**      | `pdfjs-dist` (Apache-2.0); `pdf-parse` v2 `getTable` (Apache-2.0) only if the spike shows it beats our ruled-table detection | Per page: text items with position, font size and font name; operator list for lines/rectangles. **Reading order** by XY-cut (detects multi-column pages). **Lines → paragraphs** by vertical gaps and indentation. **Headings** from font size/weight rank vs. the body median (level by size rank). **Lists** from bullet/number prefixes. **Running headers/footers and page numbers** removed (text repeated at the same position on ≥ 50% of pages). **Tables:** (a) ruled tables from line/rectangle grids → cells; (b) borderless tables from column alignment across ≥ 3 consecutive lines; (c) when unsure, a _layout-preserving fallback_: the row stays on one line with cells joined by `\|`, so labels and values are never separated. **Image-only pages** (no text layer) → warning; all pages image-only → `failed: "no selectable text (scanned PDF)"` (OCR stays a non-goal per PRD; `tesseract.js` can be added later behind the same interface). Encrypted → `failed: password-protected`. |
| **DOCX**     | `mammoth` (BSD-2) → HTML, parsed with `htmlparser2` (MIT)                                                                    | Word styles map to headings (Heading 1–6, Title), lists keep numbering, tables keep rows and header row (`<th>` or first row), footnotes appended to the section. Images dropped (alt text kept). No page numbers in DOCX, so `loc` is the heading path + block ordinal.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Markdown** | `marked` lexer (MIT)                                                                                                         | Front matter stripped; headings, paragraphs, lists (nested flattened with indentation), GFM tables, fenced code (kept whole, language kept), blockquotes → paragraphs; raw HTML stripped to text. `loc.line` from the token offsets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **TXT**      | built-in                                                                                                                     | Encoding detection (BOM, UTF-8 validity, fallback windows-1252). Paragraphs on blank lines. Heading heuristics: short line followed by `===`/`---`, numbered section lines (`1.2 Scope`), ALL-CAPS short lines. Long hard-wrapped lines re-flowed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **CSV**      | `papaparse` (MIT)                                                                                                            | Delimiter auto-detect (`,` `;` tab `\|`), quoted fields, header detection (first row is text while later rows are typed), empty rows/columns dropped. One table block.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **XLSX**     | `exceljs` (MIT)                                                                                                              | Each sheet = a section headed by the sheet name. Header row = first non-empty row (or merged title rows above it become the caption). Merged cells filled, formulas use cached values, dates/numbers formatted as displayed, hidden sheets skipped. A sheet may hold several tables separated by empty rows. Caps on cells per file (bounded memory). Legacy `.xls`, `.doc` rejected with a clear message.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

**Type detection** at upload: magic bytes via `file-type` (MIT) for PDF and the OOXML zips (DOCX vs XLSX by content), and a text check (UTF-8/UTF-16 decodable, no NUL bytes) for TXT/MD/CSV. The extension must agree with the sniffed type; mismatch → `415`.

**Sandboxing:** parsing runs in a `worker_threads` worker with `resourceLimits` (heap cap) and a wall-clock timeout; a zip bomb, a pathological PDF or a runaway regex kills the thread, not the worker process, and the version fails with a user-safe reason.

**Spike first (step 0):** run the PDF parser on a small public corpus (report with ruled and borderless tables, two-column paper, slide-export PDF, form) and compare ruled-table output from our detector against `pdf-parse`'s `getTable`. Keep whichever is better; record the result in the phase doc. The `DocumentParser` interface keeps room for a heavier engine (Docling/OpenDataLoader) as one more adapter later if the eval set shows PDF tables still fall short.

## 3. Structure-aware chunking (format-agnostic)

Goal: each chunk is a self-contained, citable unit that embeds well and never cuts a table row, list item or code block in half.

1. **Section tree.** Headings maintain a path stack (`Annual Report › Financials › Revenue`). Sheets and CSV files are sections too.
2. **Boundaries.** A new chunk always starts at a heading of level ≤ 2 (and at a sheet). Deeper headings start a new chunk unless the running chunk is still under the minimum, so tiny subsections merge with their siblings instead of producing fragments.
3. **Prose.** Paragraphs, lists and short code accumulate up to a **target of ~450 tokens (max 700, min 120)**. An oversized paragraph is split on sentence boundaries; an oversized list on item boundaries; oversized code on line boundaries. **Overlap:** the next chunk in the same section starts with the last ~60 tokens of whole sentences from the previous one (no overlap across sections, none for tables).
4. **Tables** (PRD rule 4: tables survive ingestion).
   - Rendered as a Markdown pipe table, header row(s) included.
   - Table ≤ 700 tokens → **one chunk**, preceded by its caption or the lead-in sentence (e.g. "The table below shows revenue by region:").
   - Larger → **row groups of ≤ ~450 tokens with the header repeated in every chunk**, labelled "rows 21–40 of 120".
   - Wide tables (> 8 columns) and spreadsheet rows → **record form**, one row per line: `Region: EMEA · Q1: 1.2M · Q2: 1.4M …`. Header-to-value pairing survives even when columns are many, which embeds and keyword-matches far better than a wide pipe table.
   - Tiny tables (≤ 2 data rows) stay inline with the surrounding prose.
   - Tables spanning pages keep `pageStart`/`pageEnd`.
5. **Context prefix** (contextual chunk header, no LLM cost): `Document: {title} | Section: {path} | Page {n}` (or `Sheet: {name}`). It is prepended to the text **for embedding** and included in the keyword index, but stored separately so citations show the exact source text.
6. **Metadata per chunk:** ordinal, kind (`prose | table | list | code`), section path, page start/end (PDF), sheet name / row range (CSV/XLSX), token count, content hash.
7. **Token counting:** `js-tiktoken` (`o200k_base`), close enough for budgeting; the hard cap stays well under Gemini's 2,048-token input limit.
8. **Determinism:** same input → same chunks and hashes, which is what makes vector reuse and Phase 3's version diffing work.

All numbers (target, max, min, overlap, wide-table threshold) live in one config object, to be tuned against the eval set later.

## 4. Embedding and storage

- `GeminiEmbeddingProvider` (`@google/genai`, Apache-2.0) implementing the existing `EmbeddingProvider`: `gemini-embedding-001`, `outputDimensionality: 768`, task type `RETRIEVAL_DOCUMENT` (and `RETRIEVAL_QUERY` for `embedQuery`, used in Phase 4), vectors L2-normalised (required below 3,072 dims).
- Batches (default 50 texts), bounded concurrency, retry with exponential backoff + jitter on 429/5xx, honouring `retry-after`.
- **Vector reuse:** `content_hash = sha256(embeddingModel | dimensions | prefix + text)`. Before calling the API, look up existing vectors for the same user and hash; only new hashes are embedded. Re-uploads of lightly changed documents (Phase 3) then cost almost nothing.
- Chunks are written with raw parameterised SQL in batches (pgvector literal), not through the ORM.

## 5. Data model (migration `0003-documents`)

| Table               | Columns                                                                                                                                                                                                                                                                                               | Indexes / constraints                                                                                                          |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `documents`         | id, user_id → users (cascade), title, current_version_id (nullable, FK deferred), created/updated                                                                                                                                                                                                     | `(user_id, updated_at desc)`                                                                                                   |
| `document_versions` | id, document_id → documents (cascade), user_id, version_no, filename, mime, format, size_bytes, storage_key, sha256, status (`uploaded/parsing/embedding/ready/failed`, CHECK), error_code, error_message, page_count, chunk_count, warnings jsonb, parser, is_current, timestamps                    | unique `(document_id, version_no)`; partial unique `(document_id) WHERE is_current`; `(user_id, sha256)`                       |
| `chunks`            | id, version_id → versions (cascade), document_id, user_id, is_current, ordinal, kind, section_path, page_start, page_end, location jsonb (sheet/rows/line), text, context_prefix, token_count, content_hash, embedding `vector(768)`, embedding_model, `tsv` generated from prefix + text (`english`) | HNSW `(embedding vector_cosine_ops)`, GIN `(tsv)`, `(user_id, is_current)`, `(version_id, ordinal)`, `(user_id, content_hash)` |

`user_id` is denormalised on versions and chunks so every search filters by it in the SQL itself (PRD rule 2). In Phase 2 each upload creates a new document with version 1; the publish step is already the full atomic swap Phase 3 needs (set `is_current`, retire the previous version, update `current_version_id`, all in one transaction, only after `ready`).

## 6. Upload path

- `POST /documents` (`@Security('bearer')`, tsoa `@UploadedFile('file')`, optional `title`). tsoa is given a custom multer instance (`RegisterRoutes(app, { multer })`) whose **StorageEngine streams the file to R2** via `@aws-sdk/lib-storage` multipart upload while computing sha256, counting bytes and sniffing the first bytes. Size cap `MAX_UPLOAD_MB` (50) enforced on the stream; the object is deleted if validation fails.
- Quotas checked before streaming: documents per user, total storage per user, concurrent processing per user. Rate limit per user and IP.
- Same file (same sha256) already uploaded by this user → `409` with the existing document id instead of re-processing.
- Response `202` with the document and version (`uploaded`); the ingestion job carries ids only.
- `R2FileStorage` implements the existing `FileStorage` interface (`@aws-sdk/client-s3`, endpoint `https://{account}.r2.cloudflarestorage.com`), keys `{userId}/{versionId}`.

## 7. API (tsoa `DocumentsController`, all `@Security('bearer')`, all scoped by `user_id`)

| Route                                     | Result                                                                                                                                             |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /documents`                         | `202` document + version                                                                                                                           |
| `GET /documents`                          | user's documents with current and latest version (status, page/chunk counts, warnings)                                                             |
| `GET /documents/{id}`                     | one document with its versions; foreign/unknown id → `404`                                                                                         |
| `GET /documents/{id}/chunks?offset&limit` | the current version's chunks (text, kind, section, pages): owner-only "how was my document read" view, and our main tool for judging chunk quality |
| `GET /documents/{id}/file`                | `302` to a 5-minute signed R2 URL for the original (owner-only)                                                                                    |

## 8. Worker pipeline (`ingestion` queue, `modules/ingestion/`)

`ingest-version {versionId}` with concurrency `INGESTION_CONCURRENCY` (2), attempts 3 with backoff:

1. Load the version; already `ready` → no-op (idempotent). Delete any partial chunks of this version from an earlier attempt.
2. `parsing`: fetch bytes from R2 → parse in the sandboxed thread → page cap check (`MAX_PAGES`, 1,000) → chunk.
3. `embedding`: reuse-or-embed → insert chunks.
4. Publish transaction (ready + current + chunk counts + warnings).
5. Failure: parse/validation errors are `UnrecoverableError` with a user-safe `error_code`/`error_message`; provider/network errors retry; after the last attempt → `failed`, chunks removed, previous current version untouched. No document text in logs or job payloads.

## 9. Frontend

- `features/documents/` (api + React Query hooks): `useDocuments()` polls every 2 s only while something is processing; `useUploadDocument()` uses axios `onUploadProgress`.
- **Documents page:** working dropzone (drag-and-drop + file picker, multiple files, client-side type/size pre-check with the same rules), per-file progress, list with status badge, page/chunk counts, warnings (e.g. "3 scanned pages were skipped"), user-safe failure reason, "Open original" link. Empty, loading and error states.
- **Document detail** (`/documents/[id]`): metadata and an "extracted content" view listing chunks by section with kind badges (table chunks rendered as tables): lets users and us see exactly what will be searched.
- **Chat page:** the paperclip uploads through the same hook and shows an attachment chip with live status; sending questions stays Phase 4.
- Accepted types and limits shown everywhere from one constant.

## 10. Config (`env.ts` + `.env.example` together)

`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` become required; `GEMINI_API_KEY` required in the worker. New: `MAX_PAGES` (1000), `MAX_DOCUMENTS_PER_USER` (200), `MAX_STORAGE_MB_PER_USER` (1024), `INGESTION_CONCURRENCY` (2), `EMBEDDING_BATCH_SIZE` (50), `PARSE_TIMEOUT_SECONDS` (120), `PARSE_MEMORY_MB` (1024).

## Steps

0. **Spike:** PDF table detection on a public sample corpus (in the scratchpad); pick ruled-table approach; confirm `pdfjs-dist` text extraction and `worker_threads` under `tsx` and compiled `dist`.
1. Deps (backend): `pdfjs-dist`, `mammoth`, `htmlparser2`, `marked`, `papaparse`, `exceljs`, `file-type`, `js-tiktoken`, `@google/genai`, `@aws-sdk/client-s3`, `@aws-sdk/lib-storage`, `multer` (+ types). Only add `pdf-parse` if the spike chooses it.
2. Env + `.env.example`; `R2FileStorage` and `GeminiEmbeddingProvider` adapters in `providers/`.
3. Migration `0003-documents` + entities (`modules/documents/*.entity.ts`).
4. `modules/ingestion/`: `parsed-document.ts` (model), `text-normalize.ts`, `parsers/{pdf,docx,markdown,text,csv,xlsx}.parser.ts` + `parsers/index.ts` (registry by format), `parse-sandbox.ts` (worker thread), `chunker.ts` (+ `table-render.ts`), `embed.ts` (reuse + batching), `chunk-store.ts` (raw SQL), `ingest.service.ts`, `queue/processors/ingestion.processor.ts`.
5. `modules/documents/`: upload StorageEngine, `documents.service.ts`, `documents.controller.ts`; wire multer into `RegisterRoutes`, register in `container.ts`.
6. Frontend: types, `features/documents`, dropzone, list, detail page, chat attachment.
7. Docs: `docs/phases/phase-2.md`; PRD §4 (types), §6.1 (parsers, chunking details), §11 (table spike resolved); architecture (layout, data model, flows, key decisions: multi-parser + normalized model, chunking strategy, streaming upload, parse sandbox); `.claude/rules/backend.md` ("adding a parser"); README (R2 + Gemini keys).

## Risks

| Risk                                                             | Mitigation                                                                                                                                                                             |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Borderless PDF tables are the weakest spot of any pure-JS parser | Ruled + alignment detection, layout-preserving fallback so values never separate from labels, warnings recorded; the parser interface allows a heavier engine later if evals demand it |
| Scanned PDFs have no text                                        | Detected per page, surfaced as a warning or a clear failure (OCR is a PRD non-goal for now)                                                                                            |
| Malicious/huge files (zip bombs, deep PDFs)                      | Size cap on the stream, page/cell caps, sandboxed thread with heap cap and timeout                                                                                                     |
| Gemini rate limits on big documents                              | Batching, backoff with `retry-after`, vector reuse, bounded concurrency; a slow document stays `embedding`, it does not fail                                                           |
| `worker_threads` + `tsx` in dev                                  | Verified in the spike; fallback is a child process with the same contract                                                                                                              |
| tsoa runs multer before `@Middlewares` (rate limit, quota)       | Quota and per-user limits enforced inside the StorageEngine before the first byte is written to R2                                                                                     |
| Real R2 and Gemini keys                                          | User puts them in `.env`; verification uploads only generated or public sample files                                                                                                   |

## Verification

1. `yarn verify` and `yarn format:check` pass; migration `0003` applies and reverts cleanly; indexes exist.
2. **Sample corpus** (scratchpad, generated or public): PDF with headings, ruled table, borderless table, two-column page, running header/footer, a scanned page; DOCX with headings, numbered list, table; Markdown with code and a GFM table; TXT (UTF-8 and windows-1252); CSV (semicolon); XLSX with two sheets, merged title row and formulas.
3. For each file, upload through the API → status walks `uploaded → parsing → embedding → ready`; inspect `GET /documents/{id}/chunks` and check: tables are whole or row groups with repeated headers; no running headers/page numbers in text; section paths and pages correct; no chunk over the max; overlap only within sections.
4. Same file twice → `409`; wrong extension/content → `415`; 51 MB → `413`; `.xls` → clear rejection; encrypted PDF and fully scanned PDF → `failed` with a readable reason; another user's document id → `404` on every route.
5. Re-run ingestion of a ready version → no-op; kill the worker mid-embedding → retry finishes without duplicate chunks; upload a file sharing most content with an earlier one → most vectors reused (embedding calls counted).
6. SQL spot checks: every chunk has `user_id`, a 768-d embedding and a `tsv`; a sample vector query and keyword query filtered by `user_id AND is_current` use the indexes (`EXPLAIN`).
7. Frontend in Chrome: drag-and-drop several files with progress; statuses update live; warnings and failures readable; detail page shows extracted content; chat paperclip upload shows status; empty/loading/error states.
8. Logs contain no document text; `git status` shows no `.env` and one lockfile.

## Definition of done

Verification passes; docs agree with the code; `docs/phases/phase-2.md` records the spike result, verification results and deviations; one commit on `main` (no attribution) when the user asks; push only when asked.

## Results

Status: implemented; verified locally with stand-ins for R2 and Gemini (see below). `yarn verify` and `yarn format:check` pass. No automated tests were added (deferred to the RAG evaluation).

**Spike (step 0).** `pdf-parse` v2 `getTable` was run on the sample corpus and rejected: it only reconstructs fully ruled grids. On booktabs-style tables it returned single-column rows; on borderless financial tables (Federal Reserve H.8) it found nothing; it also emitted empty tables. The PDF parser uses its own detection on top of `pdfjs-dist`, and `pdf-parse` is not a dependency. `worker_threads` parsing works under `tsx` (development) and from compiled `dist` (production).

**Parsers on the sample corpus** (generated report, arXiv papers, IRS form, H.8 release, generated DOCX / Markdown / TXT in UTF-8 and windows-1252 / semicolon CSV / two-sheet XLSX with a merged title, formulas and a hidden sheet):

- PDF: title, heading levels (font size, plus numbered sections such as "3.2.1"), two-column reading order, running headers/footers and page numbers removed, ruled, booktabs and borderless tables including multi-row headers ("2026" over "Q1 … Oct"), wrapped labels joined, footnote markers dropped and exponents kept ("10^19"), figure labels kept as text rather than fake tables, `SCANNED_PAGES` warning, `ENCRYPTED` and `NO_TEXT` failures.
- DOCX headings nest under the Title; lists, tables with header row. Markdown: front matter skipped, code, GFM tables, nested lists. TXT: encodings, setext / numbered / ALL-CAPS headings. CSV: delimiter detection. XLSX: per sheet, title row as caption, separate regions, hidden sheets skipped with a warning.

**Chunker:** no chunk over 700 tokens (largest 619 on H.8); tables never cut mid-row; row groups repeat the header, the table title and units ("billions of dollars") and the current table section ("Assets (continued)"); wide tables use record form with composed labels ("2026 Q1: 7.1").

**Sandbox:** success, `ENCRYPTED`, `TIMEOUT` (50 ms limit), `TOO_COMPLEX` (8 MB heap) and `UNREADABLE` (wrong parser) all come back as user-safe errors, under `tsx` and from `dist`.

**End to end, local** (real app, Postgres, Redis; in-memory file storage and a deterministic fake embedder in place of R2 and Gemini):

- Seven files of all six formats → `202` → `ready` with page/chunk counts and warnings; chunks listed in order with section, pages or sheet/rows.
- Same file again → `409` with the existing document id; content not matching the extension, `.xls`, `.exe` → `415`; empty → `400`; over the size limit → `413`; chunk `limit=999` → `400`.
- Encrypted and scanned PDFs → `failed` with their readable reason.
- A second user gets `404` on every route for the first user's document; a malformed id → `404`; the second user's list is empty; vectors are never reused across users.
- A lightly edited contract re-embedded 1 of 5 chunks (vector reuse); re-running a ready version is a no-op.
- Every chunk has a 768-d vector and a `tsv`. The HNSW and GIN indexes are usable; with the dev data the planner chooses `(user_id, is_current)`.
- Real BullMQ path: the compiled worker registers the `ingestion` queue; enqueuing the same version twice runs once; without storage keys the version ends `failed` ("Document processing is not available right now.") instead of hanging.
- Migration `0003` reverts and re-applies cleanly. Logs carry ids, counts and timings only.

**Not yet verified:** a real upload to R2 and real Gemini embeddings (needs the R2 keys and `GEMINI_API_KEY` in `.env`), and a browser pass over the documents page, the detail page and the chat paperclip.

## Deviations from the plan

- R2 and Gemini keys are not required at boot outside production; they are checked on first use (uploads answer `503`, ingestion fails with a clear reason). Production still requires them.
- `GET /documents/{id}/file` returns `{ url, expiresInSeconds }` instead of a `302`: the API is called with a bearer token, which a plain browser link cannot send.
- The upload rate limit (60 per hour per user) is a Redis counter inside the storage engine, because tsoa runs multer before `@Middlewares`.
- The prefix uses the parsed title when there is one, else the document title.
- pdfjs does not pass font names to the client, so bold detection relies on font flags; numbered section headings are recognised from their numbering instead.
- Row groups are sized at ~600 tokens rather than 450, so dense numeric tables do not explode into tiny chunks.
- Note for Phase 4: at real scale, vector search filtered by `user_id` needs pgvector iterative index scans (`hnsw.iterative_scan`) or equivalent, so filtering does not starve the top-k.
