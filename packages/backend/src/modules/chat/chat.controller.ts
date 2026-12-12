import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
import {
  Body,
  Controller,
  Delete,
  Get,
  Middlewares,
  Patch,
  Path,
  Post,
  Produces,
  Query,
  Request,
  Response,
  Route,
  Security,
  SuccessResponse,
  Tags,
} from 'tsoa';
import type { ErrorResponse } from '../../lib/api-types.js';
import { trackLiveStream } from '../../lib/live-streams.js';
import { getAuth } from '../../middleware/authentication.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import type {
  AnswerSink,
  ChatEvent,
  ChatService,
  ConversationDetailDto,
  ConversationDto,
  MessageSourceDto,
} from './chat.service.js';

export interface CreateConversationRequest {
  /**
   * Defaults to the first question.
   * @maxLength 200
   */
  title?: string;
  /**
   * Limit the conversation to these documents. Omit for all documents.
   * @maxItems 50
   */
  documentIds?: string[];
}

export interface UpdateConversationRequest {
  /**
   * @minLength 1
   * @maxLength 200
   */
  title?: string;
  /**
   * Documents to search; null searches all documents.
   * @maxItems 50
   */
  documentIds?: string[] | null;
}

export interface SendMessageRequest {
  /**
   * The question.
   * @minLength 1
   * @maxLength 4000
   */
  content: string;
}

const HEARTBEAT_MS = 15_000;

/** Adapts the service's answer sink to a server-sent-event stream on the response. */
function sseSink(req: ExpressRequest, res: ExpressResponse) {
  const abort = new AbortController();
  let heartbeat: NodeJS.Timeout | undefined;
  let opened = false;
  // The client closed the tab, navigated away or pressed stop.
  res.on('close', () => {
    if (!res.writableFinished) abort.abort(new Error('client closed the stream'));
  });

  const sink: AnswerSink = {
    signal: abort.signal,
    open() {
      opened = true;
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      // Stops nginx-style proxies from buffering the stream.
      res.setHeader('X-Accel-Buffering', 'no');
      res.setHeader('X-Request-Id', String(req.id ?? ''));
      res.flushHeaders();
      heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
    },
    send(event: ChatEvent) {
      if (res.writableEnded || abort.signal.aborted) return;
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    },
  };
  // On shutdown: tell the client, then abort; the service saves any partial answer.
  const untrack = trackLiveStream(() => {
    if (opened)
      sink.send({
        type: 'error',
        code: 'SERVER_RESTARTING',
        message: 'The server is restarting. Please ask again in a moment.',
        retryable: true,
      });
    abort.abort(new Error('server shutting down'));
  });
  const end = () => {
    untrack();
    clearInterval(heartbeat);
    if (opened && !res.writableEnded) res.end();
  };
  return { sink, end };
}

@Route('conversations')
@Tags('Chat')
@Security('bearer')
@Response<ErrorResponse>(401, 'Not signed in')
export class ChatController extends Controller {
  constructor(private readonly chat: ChatService) {
    super();
  }

  /**
   * The user's conversations, most recent first.
   * @isInt offset
   * @minimum offset 0
   * @isInt limit
   * @minimum limit 1
   * @maximum limit 100
   */
  @Get()
  public async list(
    @Request() request: ExpressRequest,
    @Query() offset = 0,
    @Query() limit = 50,
  ): Promise<ConversationDto[]> {
    return this.chat.list(getAuth(request).userId, offset, limit);
  }

  /** Starts a conversation, optionally limited to some documents. */
  @Post()
  @SuccessResponse(201, 'Created')
  @Response<ErrorResponse>(404, 'A document id is unknown')
  public async create(
    @Request() request: ExpressRequest,
    @Body() body: CreateConversationRequest,
  ): Promise<ConversationDto> {
    const conversation = await this.chat.create(getAuth(request).userId, body);
    this.setStatus(201);
    return conversation;
  }

  /** A conversation with its latest messages and their citations. */
  @Get('{conversationId}')
  @Response<ErrorResponse>(404, 'Not found')
  public async get(
    @Request() request: ExpressRequest,
    @Path() conversationId: string,
  ): Promise<ConversationDetailDto> {
    return this.chat.get(getAuth(request).userId, conversationId);
  }

  /** Renames a conversation or changes the documents it searches. */
  @Patch('{conversationId}')
  @Response<ErrorResponse>(404, 'Not found')
  public async update(
    @Request() request: ExpressRequest,
    @Path() conversationId: string,
    @Body() body: UpdateConversationRequest,
  ): Promise<ConversationDto> {
    return this.chat.update(getAuth(request).userId, conversationId, body);
  }

  /** Deletes a conversation and all its messages. */
  @Delete('{conversationId}')
  @SuccessResponse(204, 'Deleted')
  @Response<ErrorResponse>(404, 'Not found')
  public async remove(
    @Request() request: ExpressRequest,
    @Path() conversationId: string,
  ): Promise<void> {
    await this.chat.remove(getAuth(request).userId, conversationId);
    this.setStatus(204);
  }

  /** The passages an answer cites, with their text, page and version. */
  @Get('{conversationId}/messages/{messageId}/sources')
  @Response<ErrorResponse>(404, 'Not found')
  public async sources(
    @Request() request: ExpressRequest,
    @Path() conversationId: string,
    @Path() messageId: string,
  ): Promise<MessageSourceDto[]> {
    return this.chat.sources(getAuth(request).userId, conversationId, messageId);
  }

  /**
   * Asks a question. The answer streams as server-sent events: `start` (saved question),
   * `status` (rewriting / searching / generating), `sources` (numbered sources the answer may
   * cite), `delta` (answer text), then `done` (the saved answer with validated citations) or
   * `error`. Checks that fail before the stream opens answer with a JSON error instead.
   */
  @Post('{conversationId}/messages')
  @Produces('text/event-stream')
  @Middlewares(rateLimit({ name: 'chat', windowMs: 60_000, limit: 20 }))
  @SuccessResponse(200, 'Event stream')
  @Response<ErrorResponse>(404, 'Conversation not found')
  @Response<ErrorResponse>(
    409,
    'An answer is already being written in this conversation, or an attached document is still processing (ATTACHMENT_PROCESSING) or failed (ATTACHMENT_FAILED)',
  )
  @Response<ErrorResponse>(429, 'Too many questions, or the daily limit is reached')
  @Response<ErrorResponse>(503, 'Answering is not configured')
  public async send(
    @Request() request: ExpressRequest,
    @Path() conversationId: string,
    @Body() body: SendMessageRequest,
  ): Promise<void> {
    const { sink, end } = sseSink(request, request.res!);
    try {
      await this.chat.ask(getAuth(request).userId, conversationId, body.content, sink);
    } finally {
      end();
    }
  }
}
