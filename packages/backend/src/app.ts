import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';

/**
 * App factory (no side effects) so tests can mount it without opening a port.
 * Module routers are registered here as they are built; see docs/architecture.md.
 */
export function createApp(): Express {
  const app = express();

  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }));
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // TODO: app.use('/auth', authRouter);
  // TODO: app.use('/documents', requireAuth, documentsRouter);
  // TODO: app.use('/chat', requireAuth, chatRouter);

  return app;
}
