import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { DataSource } from 'typeorm';
import { env } from '../../config/env.js';
import { AppError, NotFoundError, ValidationError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { LlmProvider, LlmUsage } from '../../providers/llm/types.js';
import { countTokens } from '../ingestion/chunker.js';
import type { ContextBlock } from '../retrieval/context.js';
import type { RetrievalResult, RetrievalService } from '../retrieval/retrieval.service.js';
import { processAnswer } from './citations.js';
import { Conversation } from './conversation.entity.js';
import { isWholeDocumentRequest, refersToOneDocument } from './intent.js';
import { sendPaced } from './pacing.js';
import {
  cleanRewrite,
  historyWindow,
  MEMORY,
  needsRewrite,
  pairTurns,
  rewriteContext,
  type Turn,
} from './memory.js';
import {
  Message,
  type MessageMeta,
  type MessageStatus,
  type StoredCitation,
} from './message.entity.js';
import {
  ANSWER_PROMPT_VERSION,
  buildAnswerMessages,
  buildRewriteMessages,
  buildSummaryMessages,
  NOT_FOUND_ANSWER,
  type HistoryTurn,
} from './prompts.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_TITLE = 'New chat';
const MAX_QUESTION_CHARS = 4000;
/** Messages loaded for memory: far more than the window needs. */
const RECENT_MESSAGES = 40;
const DETAIL_MESSAGES = 200;
const LOCK_MS = 180_000;

const NO_DOCUMENTS_ANSWER =
  "You don't have any processed documents to search yet. Upload a document and ask again once it is ready.";
const BLOCKED_ANSWER = "I can't answer this question from your documents.";
const SCOPE_EMPTY_ANSWER =
  'The documents attached to this chat have been deleted. Clear the attachments to search all your documents.';
/** A whole-document question over more documents than this uses the normal search. */
const MAX_READING_ORDER_DOCUMENTS = 3;

/** Retrieval result for a conversation whose scoped documents were all deleted. */
const EMPTY_RETRIEVAL: RetrievalResult = {
  sufficient: false,
  bestSimilarity: null,
  degraded: false,
  results: [],
  context: { blocks: [], tokenCount: 0, omitted: 0 },
  stats: {
    vectorHits: 0,
    keywordHits: 0,
    fusedCandidates: 0,
    duplicatesRemoved: 0,
    embeddingCached: false,
    reranker: 'none',
  },
  timingsMs: {},
};

// ---------- DTOs ----------

export interface ConversationDto {
  id: string;
  title: string;
  /** Documents the conversation searches; null means all of the user's documents. */
  documentIds: string[] | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CitationDto {
  /** The `[n]` marker in the answer text. */
  n: number;
  documentId: string;
  versionId: string;
  chunkIds: string[];
  /** Null when the source no longer exists (document deleted or version purged). */
  documentTitle: string | null;
  versionNo: number | null;
  /** False when a newer version of the document has replaced the cited one. */
  isCurrentVersion: boolean;
  pageStart: number | null;
  pageEnd: number | null;
  sectionPath: string | null;
  available: boolean;
}

export interface MessageDto {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: MessageStatus;
  /** True only for answers backed by at least one valid citation. */
  grounded: boolean;
  citations: CitationDto[];
  /** The answer hit the output token limit. */
  truncated: boolean;
  createdAt: Date;
}

export interface ConversationDetailDto extends ConversationDto {
  messages: MessageDto[];
}

export interface PassageDto {
  chunkId: string;
  kind: string;
  text: string;
  pageStart: number | null;
  pageEnd: number | null;
}

export interface MessageSourceDto extends CitationDto {
  passages: PassageDto[];
}

/** Server-sent events of one answer, in order: start, status*, sources?, delta*, done | error. */
export type ChatEvent =
  | {
      type: 'start';
      conversation: ConversationDto;
      userMessage: MessageDto;
      assistantMessageId: string;
    }
  | { type: 'status'; stage: 'rewriting' | 'searching' | 'generating' }
  | { type: 'sources'; standaloneQuery: string | null; sources: CitationDto[] }
  | { type: 'delta'; text: string }
  | { type: 'done'; conversation: ConversationDto; message: MessageDto }
  | { type: 'error'; code: string; message: string; retryable: boolean };

/** Where an answer is written. The controller adapts it to SSE; the service never sees HTTP. */
export interface AnswerSink {
  /** Fires when the client goes away or presses stop. */
  signal: AbortSignal;
  /** Called once all checks passed; from here on errors become `error` events. */
  open(): void;
  send(event: ChatEvent): void;
}

export interface ChatDeps {
  dataSource: DataSource;
  redis: () => Redis;
  retrieval: RetrievalService;
  /** The answer model chain; resolved on first use (503 without a key). */
  chatLlm: () => LlmProvider;
  /** The fast model for rewriting and summaries. */
  fastLlm: () => LlmProvider;
}

// ---------- helpers ----------

const toConversationDto = (c: Conversation): ConversationDto => ({
  id: c.id,
  title: c.title,
  documentIds: c.documentIds,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

const round = (ms: number) => Math.round(ms);

/** A title from the first question: no model call, cut at a word boundary. */
function titleFrom(question: string): string {
  const text = question.replace(/\s+/g, ' ').trim();
  if (text.length <= 60) return text;
  const cut = text.slice(0, 60).lastIndexOf(' ');
  return `${text.slice(0, cut > 30 ? cut : 60)}…`;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const errMessage = (err: unknown) => (err instanceof Error ? err.message : 'unknown');

/** A user-safe description of a failure after the stream opened. */
function streamError(err: unknown): { code: string; message: string; retryable: boolean } {
  if (err instanceof AppError) {
    if (err.code === 'LLM_UNAVAILABLE') {
      return {
        code: err.code,
        message: 'The answer service is busy right now. Please try again in a moment.',
        retryable: true,
      };
    }
    if (err.code === 'SERVICE_NOT_CONFIGURED') {
      return {
        code: 'NOT_AVAILABLE',
        message: 'Answering is not available right now.',
        retryable: false,
      };
    }
  }
  return {
    code: 'ANSWER_FAILED',
    message: 'Something went wrong while answering. Please try again.',
    retryable: true,
  };
}

interface ChunkRow {
  id: string;
  version_id: string;
  document_id: string;
  kind: string;
  page_start: number | null;
  page_end: number | null;
  section_path: string;
  ordinal: number;
  text?: string;
  version_no: number;
  is_current: boolean;
  title: string;
}

// ---------- service ----------

export function createChatService(deps: ChatDeps) {
  const conversations = () => deps.dataSource.getRepository(Conversation);
  const messages = () => deps.dataSource.getRepository(Message);

  async function findConversation(userId: string, id: string): Promise<Conversation> {
    if (!UUID.test(id)) throw new NotFoundError('Conversation not found');
    const conversation = await conversations().findOneBy({ id, userId });
    if (!conversation) throw new NotFoundError('Conversation not found');
    return conversation;
  }

  /** Scope ids must be the user's own documents; anything else is a 404 (no probing). */
  async function checkDocumentIds(userId: string, ids: string[] | null | undefined) {
    if (!ids?.length) return null;
    const unique = [...new Set(ids)];
    if (unique.some((id) => !UUID.test(id))) throw new NotFoundError('Document not found');
    const [{ count }] = (await deps.dataSource.query(
      'SELECT count(*)::int AS count FROM documents WHERE user_id = $1 AND id = ANY($2::uuid[])',
      [userId, unique],
    )) as [{ count: number }];
    if (count !== unique.length) throw new NotFoundError('Document not found');
    return unique;
  }

  /** Chunk metadata (and optionally text) for citations, scoped to the user in the SQL. */
  async function loadChunks(userId: string, chunkIds: string[], withText: boolean) {
    if (chunkIds.length === 0) return new Map<string, ChunkRow>();
    const rows = (await deps.dataSource.query(
      `SELECT c.id, c.version_id, c.document_id, c.kind, c.page_start, c.page_end, c.section_path,
              c.ordinal, ${withText ? 'c.text,' : ''} v.version_no, v.is_current, d.title
         FROM chunks c
         JOIN document_versions v ON v.id = c.version_id
         JOIN documents d ON d.id = c.document_id
        WHERE c.user_id = $1 AND c.id = ANY($2::uuid[])`,
      [userId, [...new Set(chunkIds)]],
    )) as ChunkRow[];
    return new Map(rows.map((r) => [r.id, r]));
  }

  function resolveCitation(c: StoredCitation, chunks: Map<string, ChunkRow>): CitationDto {
    const rows = c.chunkIds
      .map((id) => chunks.get(id))
      .filter((r): r is ChunkRow => r !== undefined)
      .sort((a, b) => a.ordinal - b.ordinal);
    const first = rows[0];
    const pages = rows
      .flatMap((r) => [r.page_start, r.page_end])
      .filter((p): p is number => p != null);
    return {
      n: c.n,
      documentId: c.documentId,
      versionId: c.versionId,
      chunkIds: c.chunkIds,
      documentTitle: first?.title ?? null,
      versionNo: first?.version_no ?? null,
      isCurrentVersion: first?.is_current ?? false,
      pageStart: pages.length ? Math.min(...pages) : null,
      pageEnd: pages.length ? Math.max(...pages) : null,
      sectionPath: first?.section_path ?? null,
      available: rows.length > 0,
    };
  }

  async function toMessageDtos(userId: string, list: Message[]): Promise<MessageDto[]> {
    const chunks = await loadChunks(
      userId,
      list.flatMap((m) => m.citations.flatMap((c) => c.chunkIds)),
      false,
    );
    return list.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      status: m.status,
      grounded: m.grounded,
      citations: m.citations.map((c) => resolveCitation(c, chunks)),
      truncated: m.meta?.truncated ?? false,
      createdAt: m.createdAt,
    }));
  }

  /** Citations straight from the context blocks (used while streaming and for `done`). */
  const blockCitation = (b: ContextBlock): CitationDto => ({
    n: b.n,
    documentId: b.documentId,
    versionId: b.versionId,
    chunkIds: b.chunkIds,
    documentTitle: b.documentTitle,
    versionNo: b.versionNo,
    isCurrentVersion: true,
    pageStart: b.pageStart,
    pageEnd: b.pageEnd,
    sectionPath: b.sectionPath,
    available: true,
  });

  /** Daily question quota per user, in Redis (fails open). */
  async function checkQuota(userId: string) {
    try {
      const day = new Date().toISOString().slice(0, 10);
      const key = `quota:chat:${userId}:${day}`;
      const redis = deps.redis();
      const count = await redis.incr(key);
      if (count === 1) await redis.expire(key, 2 * 86_400);
      if (count > env.CHAT_MESSAGES_PER_DAY) {
        throw new AppError(
          'QUOTA_EXCEEDED',
          429,
          `You can ask up to ${env.CHAT_MESSAGES_PER_DAY} questions a day. Please try again tomorrow.`,
        );
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.warn({ err: errMessage(err) }, 'chat quota check skipped (Redis unavailable)');
    }
  }

  /** One answer at a time per conversation, across API replicas. Returns the release. */
  async function lock(userId: string, conversationId: string): Promise<() => Promise<void>> {
    const key = `chat:busy:${userId}:${conversationId}`;
    const token = randomUUID();
    try {
      const ok = await deps.redis().set(key, token, 'PX', LOCK_MS, 'NX');
      if (ok !== 'OK') {
        throw new AppError(
          'ANSWER_IN_PROGRESS',
          409,
          'An answer is already being written in this conversation.',
        );
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.warn({ err: errMessage(err) }, 'chat lock skipped (Redis unavailable)');
      return async () => undefined;
    }
    return async () => {
      await deps
        .redis()
        .eval(
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
          1,
          key,
          token,
        )
        .catch(() => undefined);
    };
  }

  async function recentMessages(conversationId: string, userId: string): Promise<Message[]> {
    const rows = await messages().find({
      where: { conversationId, userId },
      order: { createdAt: 'DESC', id: 'DESC' },
      take: RECENT_MESSAGES,
    });
    return rows.reverse();
  }

  /** Rewrites a follow-up into a standalone query; falls back to "previous + current". */
  async function standaloneQuery(turns: Turn[], question: string): Promise<string> {
    const fallback = `${turns.at(-1)!.question} ${question}`;
    try {
      const completion = await withTimeout(
        deps.fastLlm().complete({
          messages: buildRewriteMessages(rewriteContext(turns), question),
          temperature: 0,
          maxOutputTokens: 200,
          thinking: 'minimal',
        }),
        env.CHAT_REWRITE_TIMEOUT_MS,
      );
      return cleanRewrite(completion.text, question) ?? fallback;
    } catch (err) {
      logger.warn(
        { err: errMessage(err) },
        'follow-up rewrite failed; using the combined question',
      );
      return fallback;
    }
  }

  /** Folds turns that fell out of the history window into the rolling summary. Best effort. */
  async function summarize(conversationId: string, userId: string): Promise<void> {
    const conversation = await conversations().findOneBy({ id: conversationId, userId });
    if (!conversation) return;
    const recent = await recentMessages(conversationId, userId);
    const turns = pairTurns(recent);
    const window = historyWindow(turns, env.CHAT_HISTORY_TOKENS, conversation.summarizedUntil);
    const since = conversation.summarizedUntil;
    const fold = turns.filter(
      (t) =>
        (!since || t.askedAt > since) &&
        window.oldestAskedAt !== null &&
        t.askedAt < window.oldestAskedAt,
    );
    if (fold.length < MEMORY.summarizeBatch) return;

    const completion = await deps.fastLlm().complete({
      messages: buildSummaryMessages(conversation.summary, fold),
      temperature: 0.2,
      maxOutputTokens: 400,
      thinking: 'minimal',
    });
    const summary = completion.text.trim();
    if (!summary) return;
    // Optimistic: a concurrent summary of the same turns wins once.
    await deps.dataSource.query(
      `UPDATE conversations SET summary = $1, summarized_until = $2
        WHERE id = $3 AND user_id = $4 AND summarized_until IS NOT DISTINCT FROM $5`,
      [summary, fold.at(-1)!.answeredAt, conversationId, userId, since],
    );
  }

  async function insertAssistant(params: {
    id: string;
    conversation: Conversation;
    content: string;
    status: MessageStatus;
    grounded: boolean;
    citations: StoredCitation[];
    meta: MessageMeta;
    title?: string;
  }): Promise<Message> {
    return deps.dataSource.transaction(async (manager) => {
      const message = await manager.getRepository(Message).save(
        manager.getRepository(Message).create({
          id: params.id,
          conversationId: params.conversation.id,
          userId: params.conversation.userId,
          role: 'assistant',
          content: params.content,
          status: params.status,
          grounded: params.grounded,
          citations: params.citations,
          meta: params.meta,
        }),
      );
      params.conversation.updatedAt = new Date();
      if (params.title) params.conversation.title = params.title;
      await manager
        .getRepository(Conversation)
        .update(
          { id: params.conversation.id, userId: params.conversation.userId },
          { updatedAt: params.conversation.updatedAt, title: params.conversation.title },
        );
      return message;
    });
  }

  return {
    async list(userId: string, offset = 0, limit = 50): Promise<ConversationDto[]> {
      const rows = await conversations().find({
        where: { userId },
        order: { updatedAt: 'DESC', id: 'DESC' },
        skip: offset,
        take: limit,
      });
      return rows.map(toConversationDto);
    },

    async create(userId: string, input: { title?: string; documentIds?: string[] | null }) {
      const documentIds = await checkDocumentIds(userId, input.documentIds);
      const title = input.title?.trim() || DEFAULT_TITLE;
      const saved = await conversations().save(
        conversations().create({ userId, title, documentIds }),
      );
      return toConversationDto(saved);
    },

    async get(userId: string, id: string): Promise<ConversationDetailDto> {
      const conversation = await findConversation(userId, id);
      const rows = await messages().find({
        where: { conversationId: id, userId },
        order: { createdAt: 'DESC', id: 'DESC' },
        take: DETAIL_MESSAGES,
      });
      return {
        ...toConversationDto(conversation),
        messages: await toMessageDtos(userId, rows.reverse()),
      };
    },

    async update(
      userId: string,
      id: string,
      input: { title?: string; documentIds?: string[] | null },
    ) {
      const conversation = await findConversation(userId, id);
      if (input.title !== undefined) {
        const title = input.title.trim();
        if (!title) {
          throw new ValidationError('Request validation failed', [
            { path: 'title', message: 'Title is empty' },
          ]);
        }
        conversation.title = title;
      }
      if (input.documentIds !== undefined) {
        conversation.documentIds = await checkDocumentIds(userId, input.documentIds);
      }
      const saved = await conversations().save(conversation);
      return toConversationDto(saved);
    },

    async remove(userId: string, id: string): Promise<void> {
      if (!UUID.test(id)) throw new NotFoundError('Conversation not found');
      const result = await conversations().delete({ id, userId });
      if (!result.affected) throw new NotFoundError('Conversation not found');
    },

    /** The cited passages of one answer, with their text, for the "open source" view. */
    async sources(
      userId: string,
      conversationId: string,
      messageId: string,
    ): Promise<MessageSourceDto[]> {
      if (!UUID.test(conversationId) || !UUID.test(messageId))
        throw new NotFoundError('Message not found');
      const message = await messages().findOneBy({ id: messageId, conversationId, userId });
      if (!message) throw new NotFoundError('Message not found');
      const chunks = await loadChunks(
        userId,
        message.citations.flatMap((c) => c.chunkIds),
        true,
      );
      return message.citations.map((c) => ({
        ...resolveCitation(c, chunks),
        passages: c.chunkIds
          .map((id) => chunks.get(id))
          .filter((r): r is ChunkRow => r !== undefined)
          .sort((a, b) => a.ordinal - b.ordinal)
          .map((r) => ({
            chunkId: r.id,
            kind: r.kind,
            text: r.text ?? '',
            pageStart: r.page_start,
            pageEnd: r.page_end,
          })),
      }));
    },

    /**
     * Answers one question, streaming events to `sink`:
     *
     *  checks (404, quota, one answer at a time, model configured)
     *  → save the question ‖ load recent messages
     *  → rewrite a follow-up into a standalone query (fast model, only when needed)
     *  → hybrid retrieval → abstain without an LLM call when the evidence is weak
     *  → prompt (static system prompt, trimmed history, summary, numbered documents)
     *  → stream the answer → validate citations → save → done
     *  → fold old turns into the summary in the background.
     */
    async ask(
      userId: string,
      conversationId: string,
      rawQuestion: string,
      sink: AnswerSink,
    ): Promise<void> {
      const started = performance.now();
      const timings: Record<string, number> = {};
      const question = rawQuestion.replace(/\r\n/g, '\n').trim();
      if (!question || question.length > MAX_QUESTION_CHARS) {
        throw new ValidationError('Request validation failed', [
          { path: 'content', message: `Between 1 and ${MAX_QUESTION_CHARS} characters` },
        ]);
      }

      const conversation = await findConversation(userId, conversationId);
      const llm = deps.chatLlm(); // 503 now, before anything is stored, if not configured
      await checkAttachmentsReady(userId, conversation);
      // Lock before quota, so a rejected duplicate request does not cost a question.
      const release = await lock(userId, conversationId);
      try {
        await checkQuota(userId);
      } catch (err) {
        await release();
        throw err;
      }

      let userMessage: Message | undefined;
      let opened = false;
      let answer = '';
      let model: string | undefined;
      let promptBlocks: ContextBlock[] = [];
      const assistantId = randomUUID();

      try {
        const [earlier, saved] = await Promise.all([
          recentMessages(conversation.id, userId),
          messages().save(
            messages().create({
              conversationId: conversation.id,
              userId,
              role: 'user',
              content: question,
            }),
          ),
        ]);
        userMessage = saved;
        // The insert runs alongside the read, so the read may already see the new question.
        const recent = earlier.filter((m) => m.id !== saved.id);
        const isFirst = recent.length === 0;
        const title =
          isFirst && conversation.title === DEFAULT_TITLE ? titleFrom(question) : undefined;

        sink.open();
        opened = true;
        const [userDto] = await toMessageDtos(userId, [saved]);
        sink.send({
          type: 'start',
          conversation: toConversationDto(conversation),
          userMessage: userDto!,
          assistantMessageId: assistantId,
        });

        // Memory and follow-ups.
        const turns = pairTurns(recent);
        const window = historyWindow(turns, env.CHAT_HISTORY_TOKENS, conversation.summarizedUntil);
        let standalone: string | null = null;
        if (needsRewrite(question, turns.length > 0)) {
          sink.send({ type: 'status', stage: 'rewriting' });
          const t = performance.now();
          standalone = await standaloneQuery(turns, question);
          timings.rewrite = round(performance.now() - t);
        }

        // Retrieval (parallel inside: keyword ‖ embedding, then vector ‖ similarity).
        sink.send({ type: 'status', stage: 'searching' });
        const t1 = performance.now();
        // The chat's attachments, or the one document "this document" points at, or all.
        const focus =
          conversation.documentIds ??
          (refersToOneDocument(question) ? await thisDocument(userId, recent) : null);
        // An empty scope (its documents were deleted) searches nothing, not everything.
        const scopeEmpty = focus !== null && focus.length === 0;
        const wholeDocument =
          focus !== null &&
          focus.length > 0 &&
          focus.length <= MAX_READING_ORDER_DOCUMENTS &&
          isWholeDocumentRequest(question);
        const retrieval = scopeEmpty
          ? EMPTY_RETRIEVAL
          : wholeDocument
            ? await deps.retrieval.readingOrder({
                userId,
                documentIds: focus,
                maxTokens: env.CHAT_SUMMARY_CONTEXT_TOKENS,
              })
            : await deps.retrieval.search({
                userId,
                query: standalone ?? question,
                documentIds: focus ?? undefined,
              });
        timings.retrieval = round(performance.now() - t1);
        sink.signal.throwIfAborted();
        // Tell the model which document "this document" means when it was not named.
        const named =
          focus?.length === 1 && refersToOneDocument(question)
            ? `${question} ("this document" is the document the sources come from)`
            : null;

        const retrievalMeta = {
          mode: wholeDocument ? ('reading-order' as const) : ('search' as const),
          sufficient: retrieval.sufficient,
          bestSimilarity: retrieval.bestSimilarity,
          blocks: retrieval.context.blocks.length,
          degraded: retrieval.degraded,
          // Ids only, in prompt order: lets evaluation replay what the model was shown.
          chunkIds: retrieval.context.blocks.map((b) => b.chunkIds),
        };

        // Grounded or silent: weak evidence → abstain without calling the model.
        if (!retrieval.sufficient) {
          const content = await abstainText(userId, conversation, retrieval);
          sink.send({ type: 'delta', text: content });
          timings.total = round(performance.now() - started);
          const message = await insertAssistant({
            id: assistantId,
            conversation,
            content,
            status: 'abstained',
            grounded: false,
            citations: [],
            meta: {
              standaloneQuery: standalone ?? undefined,
              retrieval: retrievalMeta,
              timingsMs: timings,
            },
            title,
          });
          const [dto] = await toMessageDtos(userId, [message]);
          sink.send({ type: 'done', conversation: toConversationDto(conversation), message: dto! });
          logAnswer('abstained', timings, retrievalMeta, undefined);
          return;
        }

        const blocks = retrieval.context.blocks;
        sink.send({
          type: 'sources',
          standaloneQuery: standalone,
          sources: blocks.map(blockCitation),
        });

        const prompt = fitPrompt({
          question,
          standaloneQuestion: standalone ?? named,
          history: window.turns,
          summary: conversation.summary,
          blocks,
        });
        promptBlocks = prompt.blocks;

        sink.send({ type: 'status', stage: 'generating' });
        const t2 = performance.now();
        let usage: LlmUsage | undefined;
        let finishReason: string | undefined;
        for await (const chunk of llm.stream({
          messages: prompt.messages,
          temperature: 0.1,
          maxOutputTokens: env.CHAT_MAX_OUTPUT_TOKENS,
          thinking: env.GEMINI_THINKING_LEVEL,
          signal: sink.signal,
        })) {
          if (chunk.text) {
            if (timings.firstToken === undefined)
              timings.firstToken = round(performance.now() - started);
            answer += chunk.text;
            await sendPaced(chunk.text, (text) => sink.send({ type: 'delta', text }), sink.signal);
          }
          model = chunk.model ?? model;
          if (chunk.usage) usage = chunk.usage;
          if (chunk.finishReason) finishReason = chunk.finishReason;
        }
        timings.generation = round(performance.now() - t2);

        const blocked = finishReason === 'blocked';
        const processed = blocked
          ? { content: BLOCKED_ANSWER, citations: [], grounded: false, abstained: true }
          : processAnswer(answer, prompt.blocks);
        timings.total = round(performance.now() - started);
        const message = await insertAssistant({
          id: assistantId,
          conversation,
          content: processed.content,
          status: processed.abstained ? 'abstained' : 'complete',
          grounded: processed.grounded,
          citations: processed.citations,
          meta: {
            model,
            promptVersion: ANSWER_PROMPT_VERSION,
            standaloneQuery: standalone ?? undefined,
            usage,
            finishReason,
            truncated: finishReason === 'length',
            errorCode: blocked ? 'BLOCKED' : undefined,
            retrieval: retrievalMeta,
            timingsMs: timings,
          },
          title,
        });
        const byN = new Map(prompt.blocks.map((b) => [b.n, b]));
        sink.send({
          type: 'done',
          conversation: toConversationDto(conversation),
          message: {
            id: message.id,
            role: 'assistant',
            content: message.content,
            status: message.status,
            grounded: message.grounded,
            citations: message.citations.map((c) => blockCitation(byN.get(c.n)!)),
            truncated: finishReason === 'length',
            createdAt: message.createdAt,
          },
        });
        logAnswer(message.status, timings, retrievalMeta, usage, prompt.tokens, model);

        // Off the critical path: keep the rolling summary up to date.
        void summarize(conversation.id, userId).catch((err: unknown) =>
          logger.warn({ err: errMessage(err) }, 'conversation summary skipped'),
        );
      } catch (err) {
        if (!opened) {
          if (userMessage)
            await messages()
              .delete({ id: userMessage.id, userId })
              .catch(() => undefined);
          throw err;
        }
        const aborted = sink.signal.aborted;
        if (answer.trim()) {
          // Keep what the user already saw, marked incomplete (left out of memory).
          const processed = processAnswer(answer, promptBlocks);
          await insertAssistant({
            id: assistantId,
            conversation,
            content: answer.trim(),
            status: 'interrupted',
            grounded: false,
            citations: processed.citations,
            meta: { model, errorCode: aborted ? 'STOPPED' : streamError(err).code },
          }).catch((e: unknown) =>
            logger.warn({ err: errMessage(e) }, 'could not save interrupted answer'),
          );
        } else if (userMessage) {
          // Nothing was answered: drop the question so a retry does not duplicate it.
          await messages()
            .delete({ id: userMessage.id, userId })
            .catch(() => undefined);
        }
        if (!aborted) {
          logger.warn({ err: errMessage(err) }, 'answer failed');
          sink.send({ type: 'error', ...streamError(err) });
        }
      } finally {
        await release();
      }
    },
  };

  /**
   * Attached documents must be ready before a question is answered from them, or the answer
   * would silently leave them out. 409 before the stream opens, so nothing is stored.
   */
  async function checkAttachmentsReady(userId: string, conversation: Conversation) {
    if (!conversation.documentIds?.length) return;
    const rows = (await deps.dataSource.query(
      `SELECT d.id, d.current_version_id IS NOT NULL AS ready,
              (SELECT v.status FROM document_versions v
                WHERE v.document_id = d.id AND v.user_id = $1
                ORDER BY v.version_no DESC LIMIT 1) AS status
         FROM documents d
        WHERE d.user_id = $1 AND d.id = ANY($2::uuid[])`,
      [userId, conversation.documentIds],
    )) as { id: string; ready: boolean; status: string | null }[];
    const failed = rows.filter((r) => !r.ready && r.status === 'failed').map((r) => r.id);
    const processing = rows.filter((r) => !r.ready && r.status !== 'failed').map((r) => r.id);
    if (failed.length) {
      throw new AppError(
        'ATTACHMENT_FAILED',
        409,
        'An attached document could not be processed. Remove it from this chat to ask.',
        { documentIds: failed },
      );
    }
    if (processing.length) {
      throw new AppError(
        'ATTACHMENT_PROCESSING',
        409,
        'An attached document is still processing. Ask again once it is ready.',
        { documentIds: processing },
      );
    }
  }

  /**
   * The document "this document" means in a chat without attachments: the one the latest
   * answer cited, else the user's only ready document. Null when it cannot be told.
   */
  async function thisDocument(userId: string, recent: Message[]): Promise<string[] | null> {
    const cited = recent.findLast((m) => m.role === 'assistant' && m.citations.length > 0)
      ?.citations[0]?.documentId;
    const rows = (await deps.dataSource.query(
      `SELECT id FROM documents
        WHERE user_id = $1 AND current_version_id IS NOT NULL
          AND ($2::uuid IS NULL OR id = $2::uuid)
        LIMIT 2`,
      [userId, cited ?? null],
    )) as { id: string }[];
    if (cited && rows.length === 1) return [rows[0]!.id];
    if (cited) return thisDocument(userId, []); // the cited document is gone
    return rows.length === 1 ? [rows[0]!.id] : null;
  }

  /** The abstain text: "no documents at all" differs from "not in your documents". */
  async function abstainText(
    userId: string,
    conversation: Conversation,
    retrieval: RetrievalResult,
  ) {
    if (retrieval.results.length > 0) return NOT_FOUND_ANSWER;
    if (conversation.documentIds !== null && conversation.documentIds.length === 0) {
      return SCOPE_EMPTY_ANSWER;
    }
    const [{ exists }] = (await deps.dataSource.query(
      `SELECT EXISTS (
         SELECT 1 FROM chunks
          WHERE user_id = $1 AND is_current
            AND ($2::uuid[] IS NULL OR document_id = ANY($2::uuid[]))
       ) AS exists`,
      [userId, conversation.documentIds],
    )) as [{ exists: boolean }];
    return exists ? NOT_FOUND_ANSWER : NO_DOCUMENTS_ANSWER;
  }

  /**
   * Keeps the prompt under `CHAT_MAX_PROMPT_TOKENS`: history goes first (oldest turn first),
   * then the weakest documents. Retrieval already bounds the context, so this rarely acts.
   */
  function fitPrompt(input: {
    question: string;
    standaloneQuestion: string | null;
    history: HistoryTurn[];
    summary: string | null;
    blocks: ContextBlock[];
  }) {
    let history = [...input.history];
    let blocks = [...input.blocks];
    for (;;) {
      const messages = buildAnswerMessages({
        question: input.question,
        standaloneQuestion: input.standaloneQuestion,
        history,
        summary: input.summary,
        sources: blocks,
      });
      const tokens = messages.reduce((sum, m) => sum + countTokens(m.content) + 4, 0);
      if (tokens <= env.CHAT_MAX_PROMPT_TOKENS) return { messages, blocks, tokens };
      if (history.length) history = history.slice(1);
      else if (blocks.length > 1) blocks = blocks.slice(0, -1);
      else return { messages, blocks, tokens };
    }
  }

  function logAnswer(
    status: string,
    timings: Record<string, number>,
    retrieval: MessageMeta['retrieval'],
    usage?: LlmUsage,
    promptTokens?: number,
    model?: string,
  ) {
    // Counts and timings only: never the question, the documents or the answer.
    logger.info(
      {
        chat: {
          status,
          model,
          promptTokens,
          usage,
          retrieval: retrieval && { ...retrieval, chunkIds: undefined },
          timingsMs: timings,
        },
      },
      'answer',
    );
  }
}

export type ChatService = ReturnType<typeof createChatService>;
