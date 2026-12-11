import { dataSource } from './database/data-source.js';
import { ControllerContainer } from './ioc.js';
import { HealthController } from './modules/health/health.controller.js';
import { createHealthService, type ReadinessChecks } from './modules/health/health.service.js';
import { getRedis } from './queue/connection.js';

/** Everything a controller's service needs from the outside world. Swappable in one place. */
export interface AppDeps {
  readiness: ReadinessChecks;
}

export function defaultDeps(): AppDeps {
  return {
    readiness: {
      postgres: async () => {
        await dataSource.query('SELECT 1');
      },
      redis: async () => {
        await getRedis().ping();
      },
    },
  };
}

/** Wires services into controllers. Each phase registers its controllers here. */
export function buildContainer(deps: AppDeps): ControllerContainer {
  const health = createHealthService(deps.readiness);

  return new ControllerContainer().register(HealthController, () => new HealthController(health));
  // Phase 1: .register(AuthController, () => new AuthController(authService))
  // Phase 2: .register(DocumentsController, () => new DocumentsController(documentsService))
}
