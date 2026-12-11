export type LlmRole = 'system' | 'user' | 'assistant';

export interface LlmMessage {
  role: LlmRole;
  content: string;
}

export interface LlmRequest {
  messages: LlmMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  signal?: AbortSignal;
}

/** One streamed text delta. */
export interface LlmChunk {
  text: string;
}

export interface LlmCompletion {
  text: string;
  provider: string;
  model: string;
  usage?: { inputTokens?: number; outputTokens?: number };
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
