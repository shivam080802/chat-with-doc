import {
  ApiError,
  FinishReason,
  GoogleGenAI,
  ThinkingLevel,
  type Content,
  type GenerateContentConfig,
  type GenerateContentResponse,
} from '@google/genai';
import {
  isRetryableStatus,
  ProviderError,
  type LlmChunk,
  type LlmCompletion,
  type LlmFinishReason,
  type LlmProvider,
  type LlmRequest,
  type LlmUsage,
} from './types.js';

const THINKING: Record<NonNullable<LlmRequest['thinking']>, ThinkingLevel> = {
  minimal: ThinkingLevel.MINIMAL,
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH,
};

const BLOCKED = new Set<string>([
  FinishReason.SAFETY,
  FinishReason.RECITATION,
  FinishReason.BLOCKLIST,
  FinishReason.PROHIBITED_CONTENT,
  FinishReason.SPII,
]);

function finishReason(response: GenerateContentResponse): LlmFinishReason | undefined {
  if (response.promptFeedback?.blockReason) return 'blocked';
  const reason = response.candidates?.[0]?.finishReason;
  if (!reason) return undefined;
  if (reason === FinishReason.STOP) return 'stop';
  if (reason === FinishReason.MAX_TOKENS) return 'length';
  return BLOCKED.has(reason) ? 'blocked' : 'other';
}

function usage(response: GenerateContentResponse): LlmUsage | undefined {
  const u = response.usageMetadata;
  if (!u) return undefined;
  return {
    inputTokens: u.promptTokenCount,
    // Thinking tokens are billed as output.
    outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
    cachedTokens: u.cachedContentTokenCount,
  };
}

/**
 * Gemini chat models. System messages become the system instruction (kept first and stable,
 * so Gemini's implicit prompt caching can reuse it); assistant turns map to `model`.
 */
export class GeminiLlmProvider implements LlmProvider {
  readonly name: string;
  private readonly client: GoogleGenAI;

  constructor(
    apiKey: string,
    readonly model: string,
    private readonly timeoutMs = 60_000,
  ) {
    this.name = `gemini:${model}`;
    this.client = new GoogleGenAI({ apiKey });
  }

  async *stream(request: LlmRequest): AsyncIterable<LlmChunk> {
    try {
      const stream = await this.client.models.generateContentStream(this.params(request));
      let last: GenerateContentResponse | undefined;
      for await (const response of stream) {
        last = response;
        const text = response.text ?? '';
        if (text) yield { text, model: this.model };
      }
      yield {
        text: '',
        model: this.model,
        usage: last ? usage(last) : undefined,
        finishReason: last ? finishReason(last) : 'other',
      };
    } catch (err) {
      throw this.wrap(err, request.signal);
    }
  }

  async complete(request: LlmRequest): Promise<LlmCompletion> {
    try {
      const response = await this.client.models.generateContent(this.params(request));
      return {
        text: response.text ?? '',
        provider: this.name,
        model: this.model,
        usage: usage(response),
        finishReason: finishReason(response),
      };
    } catch (err) {
      throw this.wrap(err, request.signal);
    }
  }

  private params(request: LlmRequest) {
    // The caller's signal (client gone) combined with this provider's timeout.
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const abortSignal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
    const system = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const contents: Content[] = request.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));
    const config: GenerateContentConfig = {
      abortSignal,
      temperature: request.temperature,
      maxOutputTokens: request.maxOutputTokens,
      ...(system ? { systemInstruction: system } : {}),
      ...(request.thinking
        ? { thinkingConfig: { thinkingLevel: THINKING[request.thinking] } }
        : {}),
    };
    return { model: this.model, contents, config };
  }

  private wrap(err: unknown, callerSignal?: AbortSignal): unknown {
    // The caller cancelled: not a provider failure, never retried on another model.
    if (callerSignal?.aborted) return callerSignal.reason ?? err;
    if (err instanceof ProviderError) return err;
    if (err instanceof ApiError) {
      return new ProviderError(`Generation request failed (${err.status})`, {
        provider: this.name,
        retryable: isRetryableStatus(err.status),
        status: err.status,
        cause: err,
      });
    }
    // Timeouts and network failures.
    return new ProviderError('Generation request failed', {
      provider: this.name,
      retryable: true,
      cause: err,
    });
  }
}
