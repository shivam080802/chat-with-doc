import { logger } from '../../lib/logger.js';

export interface ReadinessChecks {
  postgres(): Promise<void>;
  redis(): Promise<void>;
}

export interface LivenessResponse {
  status: 'ok';
}

export interface CheckResult {
  status: 'up' | 'down';
  latencyMs: number;
  /** Generic on purpose: internal error details go to the logs, not the response. */
  error?: 'timeout' | 'unavailable';
}

export interface Readiness {
  status: 'ok' | 'unavailable';
  checks: { postgres: CheckResult; redis: CheckResult };
}

class CheckTimeout extends Error {}

async function runCheck(
  name: string,
  check: () => Promise<void>,
  timeoutMs: number,
): Promise<CheckResult> {
  const started = performance.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      check(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new CheckTimeout()), timeoutMs);
      }),
    ]);
    return { status: 'up', latencyMs: Math.round(performance.now() - started) };
  } catch (err) {
    logger.warn(
      { check: name, err: err instanceof Error ? err.message : String(err) },
      'readiness check failed',
    );
    return {
      status: 'down',
      latencyMs: Math.round(performance.now() - started),
      error: err instanceof CheckTimeout ? 'timeout' : 'unavailable',
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Business logic only: no Express types in here. */
export function createHealthService(checks: ReadinessChecks, timeoutMs = 2_000) {
  return {
    liveness(): LivenessResponse {
      return { status: 'ok' };
    },

    async readiness(): Promise<Readiness> {
      const [postgres, redis] = await Promise.all([
        runCheck('postgres', checks.postgres, timeoutMs),
        runCheck('redis', checks.redis, timeoutMs),
      ]);
      const ok = postgres.status === 'up' && redis.status === 'up';
      return { status: ok ? 'ok' : 'unavailable', checks: { postgres, redis } };
    },
  };
}

export type HealthService = ReturnType<typeof createHealthService>;
