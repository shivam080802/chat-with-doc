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

const ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';

/** gpt-oss models take low/medium/high; there is no "minimal". */
const REASONING: Record<NonNullable<LlmRequest['thinking']>, 'low' | 'medium' | 'high'> = {
  minimal: 'low',
  low: 'low',
  medium: 'medium',
  high: 'high',
};

interface GroqUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
}

interface GroqChunk {
  choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: GroqUsage | null;
  /** Groq reports a stream's usage here, on its last chunk. */
  x_groq?: { usage?: GroqUsage | null } | null;
  error?: { message?: string } | null;
}

interface GroqCompletion {
  choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: GroqUsage | null;
}

function toUsage(u: GroqUsage | null | undefined): LlmUsage | undefined {
  if (!u) return undefined;
  return {
    inputTokens: u.prompt_tokens,
    outputTokens: u.completion_tokens,
    cachedTokens: u.prompt_tokens_details?.cached_tokens,
  };
}

function toFinishReason(reason: string | null | undefined): LlmFinishReason | undefined {
  if (!reason) return undefined;
  if (reason === 'stop') return 'stop';
  if (reason === 'length') return 'length';
  if (reason === 'content_filter') return 'blocked';
  return 'other';
}

/**
 * Groq chat models through its OpenAI-compatible API (plain `fetch`, no SDK). Messages keep
 * their order, so the static system prompt stays the first thing in every request: Groq
 * caches a repeated prompt start automatically on supported models (gpt-oss), at half price.
 */
export class GroqLlmProvider implements LlmProvider {
  readonly name: string;

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    private readonly timeoutMs = 60_000,
  ) {
    this.name = `groq:${model}`;
  }

  async *stream(request: LlmRequest): AsyncIterable<LlmChunk> {
    try {
      const response = await this.post(request, true);
      if (!response.body) throw new ProviderError('Generation request failed', this.meta(true));

      let usage: LlmUsage | undefined;
      let finish: LlmFinishReason | undefined;
      let buffer = '';
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') continue;
          const chunk = JSON.parse(data) as GroqChunk;
          if (chunk.error) throw new ProviderError('Generation stream failed', this.meta(true));
          const choice = chunk.choices?.[0];
          const text = choice?.delta?.content ?? '';
          if (text) yield { text, model: this.model };
          finish = toFinishReason(choice?.finish_reason) ?? finish;
          usage = toUsage(chunk.x_groq?.usage ?? chunk.usage) ?? usage;
        }
      }
      yield { text: '', model: this.model, usage, finishReason: finish ?? 'other' };
    } catch (err) {
      throw this.wrap(err, request.signal);
    }
  }

  async complete(request: LlmRequest): Promise<LlmCompletion> {
    try {
      const response = await this.post(request, false);
      const body = (await response.json()) as GroqCompletion;
      const choice = body.choices?.[0];
      return {
        text: choice?.message?.content ?? '',
        provider: this.name,
        model: this.model,
        usage: toUsage(body.usage),
        finishReason: toFinishReason(choice?.finish_reason),
      };
    } catch (err) {
      throw this.wrap(err, request.signal);
    }
  }

  private async post(request: LlmRequest, stream: boolean): Promise<Response> {
    // The caller's signal (client gone) combined with this provider's timeout.
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
    // Reasoning settings exist only on reasoning models; others reject them with a 400.
    const reasoning = this.model.startsWith('openai/gpt-oss')
      ? {
          include_reasoning: false,
          ...(request.thinking ? { reasoning_effort: REASONING[request.thinking] } : {}),
        }
      : {};
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      signal,
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: this.model,
        messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
        temperature: request.temperature,
        max_completion_tokens: request.maxOutputTokens,
        stream,
        ...reasoning,
      }),
    });
    if (!response.ok) {
      // The body is not read into the error: it can quote the request.
      await response.body?.cancel().catch(() => undefined);
      // 413: the prompt is over this account's per-request token limit; Gemini can take it.
      const retryable = isRetryableStatus(response.status) || response.status === 413;
      throw new ProviderError(`Generation request failed (${response.status})`, {
        ...this.meta(retryable),
        status: response.status,
      });
    }
    return response;
  }

  private meta(retryable: boolean) {
    return { provider: this.name, retryable };
  }

  private wrap(err: unknown, callerSignal?: AbortSignal): unknown {
    // The caller cancelled: not a provider failure, never retried on another model.
    if (callerSignal?.aborted) return callerSignal.reason ?? err;
    if (err instanceof ProviderError) return err;
    // Timeouts, network failures and malformed stream data.
    return new ProviderError('Generation request failed', { ...this.meta(true), cause: err });
  }
}
