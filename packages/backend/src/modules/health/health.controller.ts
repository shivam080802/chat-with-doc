import { Controller, Get, Response, Route, Tags } from 'tsoa';
import type { HealthService, LivenessResponse, Readiness } from './health.service.js';

/**
 * Reference for every controller: tsoa decorators declare the route, auth (`@Security`),
 * extra middleware (`@Middlewares`) and documented responses; the method only translates
 * between HTTP and one service call. Request validation comes from the parameter types
 * (e.g. `@Body() body: SignupRequest`), enforced by the generated routes.
 */
@Route()
@Tags('Health')
export class HealthController extends Controller {
  constructor(private readonly service: HealthService) {
    super();
  }

  /** Liveness: the process is up. Checks no dependencies. */
  @Get('health')
  public live(): LivenessResponse {
    return this.service.liveness();
  }

  /** Readiness: PostgreSQL and Redis are reachable. */
  @Get('ready')
  @Response<Readiness>(503, 'A dependency is unavailable')
  public async ready(): Promise<Readiness> {
    const readiness = await this.service.readiness();
    this.setStatus(readiness.status === 'ok' ? 200 : 503);
    return readiness;
  }
}
