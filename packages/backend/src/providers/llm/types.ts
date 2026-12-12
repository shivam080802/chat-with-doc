export type LlmRole = 'system' | 'user' | 'assistant';

export interface LlmMessage {
  role: LlmRole;
  content: string;
}

export interface LlmRequest {
  messages: LlmMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  /** How much the model may reason before answering (models without thinking ignore it). */
  thinking?: 'minimal' | 'low' | 'medium' | 'high';
  signal?: AbortSignal;
}

export interface LlmUsage {
  inputTokens?: number;
  outputTokens?: number;
  /** Prompt tokens served from the provider's prompt cache. */
  cachedTokens?: number;
}

/**
 * Why generation stopped: `stop` (natural end), `length` (output token cap), `blocked`
 * (safety or policy filter), `other`.
 */
export type LlmFinishReason = 'stop' | 'length' | 'blocked' | 'other';

/** One streamed text delta. The last chunk carries usage and the finish reason. */
export interface LlmChunk {
  text: string;
  usage?: LlmUsage;
  finishReason?: LlmFinishReason;
  /** The model that produced the stream (useful behind a fallback chain). */
  model?: string;
}

export interface LlmCompletion {
  text: string;
  provider: string;
  model: string;
  usage?: LlmUsage;
  finishReason?: LlmFinishReason;
}

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  stream(request: LlmRequest): AsyncIterable<LlmChunk>;
  complete(request: LlmRequest): Promise<LlmCompletion>;
}

/** Whether an HTTP status from a provider is worth retrying on another provider. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/**
 * Adapters wrap every vendor failure in this. `retryable` is true for timeouts, 429 and 5xx,
 * false for bad requests and auth problems (which another provider would not fix).
 */
export class ProviderError extends Error {
  readonly provider: string;
  readonly retryable: boolean;
  readonly status?: number;

  constructor(
    message: string,
    options: { provider: string; retryable: boolean; status?: number; cause?: unknown },
  ) {
    super(message, { cause: options.cause });
    this.name = 'ProviderError';
    this.provider = options.provider;
    this.retryable = options.retryable;
    this.status = options.status;
  }
}
