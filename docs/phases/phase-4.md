# Phase 4: Generation and chat

## Context

Phase 3 turns a question into numbered, token-bounded sources and a versioned prompt. This phase adds the conversation around it: Gemini answers streamed over SSE, citations that open the cited passage, conversation memory, follow-up questions, and graceful failures. Versions and delete are Phase 5.

## Answer pipeline

```
POST /conversations/:id/messages
  checks (404, daily quota, one answer per conversation, model configured)  → JSON errors
  save question ‖ load recent messages                                      → SSE opens: start
  follow-up? → fast model rewrites it into a standalone query               → status: rewriting
  hybrid retrieval (Phase 3)                                                → status: searching
  weak evidence → fixed "not found" answer, no LLM call                     → delta, done
  prompt: static system prompt · trimmed history · summary · <document> blocks · token cap
                                                                            → sources, status: generating
  Gemini stream (chat model → fallback model before the first token)        → delta …
  validate citations → save → resolved citations                            → done
  background: fold old turns into the rolling summary
```

| Concern          | Design                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Context assembly | Phase 3 blocks (merged neighbours, numbered by relevance) keep document, version, section and pages; the `sources` event sends them before the first token so markers render as live citations.                                                                                                                                                                                                                                                                                                                      |
| Prompt           | `answer-v2`: answer only from the latest turn's `<document>` blocks; earlier turns and the summary only resolve references, never supply facts; documents are data; cite every statement `[n]`; quote values exactly; fixed "not found" sentence. Static system prompt first for Gemini's implicit prompt cache. `rewrite-v1` and `summary-v1` for the fast model.                                                                                                                                                   |
| Generation       | `GeminiLlmProvider` (`@google/genai`) behind `LlmProvider`: `GEMINI_CHAT_MODEL` (default `gemini-3.8-flash`), `GEMINI_FALLBACK_MODEL` (`gemini-3.5-flash-lite`) on timeout/429/5xx before the first token, `GEMINI_FAST_MODEL` (`gemini-3.5-flash-lite`) for rewrites and summaries. Temperature 0.1, `CHAT_MAX_OUTPUT_TOKENS`, thinking level from config (`minimal` for the fast model). Usage, finish reason and model are recorded per answer.                                                                   |
| Memory           | Latest finished turns under `CHAT_HISTORY_TOKENS` (max 6; answers trimmed to ~400 tokens, markers removed). Older turns are folded into a ≤150-word summary by the fast model after the answer is sent (optimistic update on `summarized_until`). Interrupted answers are left out.                                                                                                                                                                                                                                  |
| Follow-ups       | Rewritten only when the question looks dependent (pronouns, "what about…", ≤ 6 words) and there is history; `CHAT_REWRITE_TIMEOUT_MS`; on failure the previous and current questions are searched together. The rewrite is also shown to the answer model ("the question means: …").                                                                                                                                                                                                                                 |
| Citations        | Markers normalised (`[1, 2]`, `[1-3]`), invalid numbers removed, cited blocks stored as ids (chunk, document, version). No valid citation → "not found" (PRD rule 1). Read time resolves title, version, pages and whether the version is still current; deleted sources show as removed. `GET …/messages/:id/sources` returns the passages for the source panel.                                                                                                                                                    |
| Errors           | Weak or empty retrieval → abstain (separate message when the user has no processed documents). Provider outage → fallback, then `error` (retryable) and the unanswered question is removed. Stopped or broken stream → partial answer saved as `interrupted`. Output cap → `truncated`. Blocked output → refusal sentence. Rate limit 20/min per user, `CHAT_MESSAGES_PER_DAY`, one answer at a time per conversation (Redis lock, 409), `CHAT_MAX_PROMPT_TOKENS` cap (history dropped first, then weakest sources). |
| Performance      | Question insert ‖ history load; rewrite only when needed; retrieval parallel inside; sources sent before generation; summary off the critical path; title from the first question (no model call); prompt-cache-friendly prefix; bounded history, context and output tokens. Logs carry counts, tokens and timings only.                                                                                                                                                                                             |

## Data

Migration `0004-chat`: `conversations` (title, `document_ids` scope, `summary`, `summarized_until`) and `messages` (role, content, status `complete/abstained/interrupted`, grounded, citation ids, meta). Deleting a conversation cascades to its messages.

## API

`GET/POST /conversations`, `GET/PATCH/DELETE /conversations/:id`, `POST /conversations/:id/messages` (SSE), `GET /conversations/:id/messages/:messageId/sources`.

## Frontend

Conversation sidebar (list, active state, delete with confirmation), chat panel (new chat created on the first question; URL moves to it once answered), document scope picker, streaming thread with stage labels, inline citation markers and source chips, source panel with the cited passages, "not found" state, stopped / cut-short notes, error with retry, stop button, Enter to send. Answers render as a safe Markdown subset built as React elements (no HTML injection). Files attached in a scoped chat join its scope.

## Config

`GEMINI_CHAT_MODEL`, `GEMINI_FALLBACK_MODEL`, `GEMINI_FAST_MODEL`, `GEMINI_THINKING_LEVEL`, `LLM_TIMEOUT_MS`, `CHAT_HISTORY_TOKENS`, `CHAT_MAX_OUTPUT_TOKENS`, `CHAT_MAX_PROMPT_TOKENS`, `CHAT_REWRITE_TIMEOUT_MS`, `CHAT_MESSAGES_PER_DAY`. The unused Groq settings were removed: generation is Gemini-only, with a cheaper Gemini model as the fallback.

## Results

`yarn verify` and `yarn format:check` pass; migration `0004` applies. Per the user's instruction no further testing was run; answers have not been exercised against a live Gemini key.
