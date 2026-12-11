import { dataSource } from './database/data-source.js';
import { ControllerContainer } from './ioc.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { createAuthService, type PasswordResetMailer } from './modules/auth/auth.service.js';
import { HealthController } from './modules/health/health.controller.js';
import { createHealthService, type ReadinessChecks } from './modules/health/health.service.js';
import { getRedis } from './queue/connection.js';
import { queuedPasswordResetMailer } from './queue/producers.js';

/** Everything a controller's service needs from the outside world. Swappable in one place. */
export interface AppDeps {
  readiness: ReadinessChecks;
  passwordResetMailer: PasswordResetMailer;
}

export function defaultDeps(): AppDeps {
  return {
    passwordResetMailer: queuedPasswordResetMailer,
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
  const auth = createAuthService({ dataSource, mailer: deps.passwordResetMailer });

  return new ControllerContainer()
    .register(HealthController, () => new HealthController(health))
    .register(AuthController, () => new AuthController(auth));
  // Phase 2: .register(DocumentsController, () => new DocumentsController(documentsService))
}
