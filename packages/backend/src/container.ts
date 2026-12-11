import { dataSource } from './database/data-source.js';
import { ControllerContainer } from './ioc.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { createAuthService, type PasswordResetMailer } from './modules/auth/auth.service.js';
import { DocumentsController } from './modules/documents/documents.controller.js';
import {
  createDocumentsService,
  type DocumentsService,
} from './modules/documents/documents.service.js';
import { RetrievalController } from './modules/retrieval/retrieval.controller.js';
import {
  createRetrievalService,
  type RetrievalService,
} from './modules/retrieval/retrieval.service.js';
import { HealthController } from './modules/health/health.controller.js';
import { createHealthService, type ReadinessChecks } from './modules/health/health.service.js';
import { getRedis } from './queue/connection.js';
import { enqueueIngestion, queuedPasswordResetMailer } from './queue/producers.js';
import { getEmbeddingProvider, getFileStorage } from './providers/factory.js';
import type { EmbeddingProvider } from './providers/embedding/types.js';
import type { FileStorage } from './providers/storage/types.js';

/** Everything a controller's service needs from the outside world. Swappable in one place. */
export interface AppDeps {
  readiness: ReadinessChecks;
  passwordResetMailer: PasswordResetMailer;
  /** Resolved on first use, so the API boots without storage keys (uploads then answer 503). */
  storage: () => FileStorage;
  enqueueIngestion: (versionId: string) => Promise<void>;
  /** Resolved on first use; without a key, retrieval runs keyword-only. */
  embedder: () => EmbeddingProvider;
}

export function defaultDeps(): AppDeps {
  return {
    passwordResetMailer: queuedPasswordResetMailer,
    storage: getFileStorage,
    enqueueIngestion,
    embedder: getEmbeddingProvider,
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

export interface AppServices {
  health: ReturnType<typeof createHealthService>;
  auth: ReturnType<typeof createAuthService>;
  documents: DocumentsService;
  retrieval: RetrievalService;
}

export function buildServices(deps: AppDeps): AppServices {
  return {
    health: createHealthService(deps.readiness),
    auth: createAuthService({ dataSource, mailer: deps.passwordResetMailer }),
    documents: createDocumentsService({
      dataSource,
      storage: deps.storage,
      redis: getRedis,
      enqueueIngestion: deps.enqueueIngestion,
    }),
    retrieval: createRetrievalService({ dataSource, embedder: deps.embedder, redis: getRedis }),
  };
}

/** Wires services into controllers. Each phase registers its controllers here. */
export function buildContainer(services: AppServices): ControllerContainer {
  return new ControllerContainer()
    .register(HealthController, () => new HealthController(services.health))
    .register(AuthController, () => new AuthController(services.auth))
    .register(DocumentsController, () => new DocumentsController(services.documents))
    .register(RetrievalController, () => new RetrievalController(services.retrieval));
}
