import { AppError } from '../../lib/errors.js';
import {
  ProviderError,
  type LlmChunk,
  type LlmCompletion,
  type LlmProvider,
  type LlmRequest,
} from './types.js';

export class AllProvidersFailedError extends AppError {
  constructor(failures: { provider: string; message: string }[]) {
    super('LLM_UNAVAILABLE', 503, 'The answer service is temporarily unavailable', failures);
  }
}

function isRetryable(err: unknown): err is ProviderError {
  return err instanceof ProviderError && err.retryable;
}

/**
 * Tries providers in order. Fails over only on retryable errors, and for streams only
 * before the first chunk has been emitted (a half-delivered answer cannot be restarted
 * on another model). Non-retryable errors propagate immediately.
 */
export class FallbackLlmProvider implements LlmProvider {
  constructor(private readonly chain: readonly LlmProvider[]) {
    if (chain.length === 0) throw new Error('FallbackLlmProvider needs at least one provider');
  }

  get name(): string {
    return this.chain.map((p) => p.name).join('>');
  }

  get model(): string {
    return this.chain[0]!.model;
  }

  async *stream(request: LlmRequest): AsyncIterable<LlmChunk> {
    const failures: { provider: string; message: string }[] = [];

    for (const provider of this.chain) {
      request.signal?.throwIfAborted();
      let emitted = false;
      try {
        for await (const chunk of provider.stream(request)) {
          emitted = true;
          yield chunk;
        }
        return;
      } catch (err) {
        if (emitted || !isRetryable(err)) throw err;
        failures.push({ provider: provider.name, message: err.message });
      }
    }
    throw new AllProvidersFailedError(failures);
  }

  async complete(request: LlmRequest): Promise<LlmCompletion> {
    const failures: { provider: string; message: string }[] = [];

    for (const provider of this.chain) {
      request.signal?.throwIfAborted();
      try {
        return await provider.complete(request);
      } catch (err) {
        if (!isRetryable(err)) throw err;
        failures.push({ provider: provider.name, message: err.message });
      }
    }
    throw new AllProvidersFailedError(failures);
  }
}
