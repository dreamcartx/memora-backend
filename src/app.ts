import cors from 'cors';
import express, { Express, RequestHandler } from 'express';
import helmet from 'helmet';
import { PrismaClient } from '@prisma/client';
import { env } from './config/env';
import { errorHandler, notFoundHandler } from './lib/errors';
import { prisma as defaultPrisma } from './lib/prisma';
import { createAuthMiddleware } from './middleware/auth';
import { generalRateLimiter } from './middleware/rateLimit';
import { AiProviderRegistry } from './modules/ai/ai.providers';
import { createAiRouter } from './modules/ai/ai.routes';
import { createAuthRouter } from './modules/auth/auth.routes';
import { createMemoriesRouter } from './modules/memories/memories.routes';
import { createModelsRouter } from './modules/models/models.routes';
import { createPrivacyRouter } from './modules/privacy/privacy.routes';
import { createAudioStorage, EncryptedAudioStorage } from './modules/recordings/audioStorage';
import { createRecordingsRouter } from './modules/recordings/recordings.routes';
import { GooglePlayApiVerifier, PlayBillingVerifier } from './modules/subscriptions/playBillingVerifier';
import { createSubscriptionsRouter } from './modules/subscriptions/subscriptions.routes';
import { createSummariesRouter } from './modules/summaries/summaries.routes';
import { createTasksRouter } from './modules/tasks/tasks.routes';
import { createTranscriptsRouter } from './modules/transcripts/transcripts.routes';
import { createUsageRouter } from './modules/usage/usage.routes';
import { createUsersRouter } from './modules/users/users.routes';

export interface AppDependencies {
  prisma?: PrismaClient;
  aiRegistry?: AiProviderRegistry;
  playVerifier?: PlayBillingVerifier;
  audioStorage?: EncryptedAudioStorage;
  authMiddleware?: RequestHandler;
  allowCloudAudioStorage?: boolean;
}

export function createApp(deps: AppDependencies = {}): Express {
  const prisma = deps.prisma ?? defaultPrisma;
  const aiRegistry = deps.aiRegistry ?? new AiProviderRegistry();
  const playVerifier = deps.playVerifier ?? new GooglePlayApiVerifier();
  const audioStorage = deps.audioStorage ?? createAudioStorage();
  const authMw =
    deps.authMiddleware ??
    createAuthMiddleware({
      findActiveSession: (sessionId, userId) =>
        prisma.deviceSession.findFirst({
          where: { id: sessionId, userId, revokedAt: null, expiresAt: { gt: new Date() } },
          select: { id: true },
        }),
    });

  const app = express();
  app.set('trust proxy', env.TRUST_PROXY);
  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN === '*' ? true : env.CORS_ORIGIN.split(',') }));
  app.use(express.json({ limit: '4mb' }));
  app.use(generalRateLimiter);

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      brand: env.BRAND_NAME,
      tagline: env.BRAND_TAGLINE,
      storageDriver: env.AUDIO_STORAGE_DRIVER,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/ready', async (_req, res) => {
    try {
      await prisma.$queryRawUnsafe('SELECT 1');
      res.status(200).json({
        status: 'ready',
        database: 'connected',
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({
        status: 'not_ready',
        database: 'disconnected',
        timestamp: new Date().toISOString(),
      });
    }
  });

  const v1 = express.Router();
  v1.use('/auth', createAuthRouter(prisma, authMw));
  v1.use('/users', createUsersRouter(prisma, authMw));
  v1.use('/recordings', createRecordingsRouter(prisma, audioStorage, authMw, deps.allowCloudAudioStorage));
  v1.use('/transcripts', createTranscriptsRouter(prisma, authMw));
  v1.use('/summaries', createSummariesRouter(prisma, authMw));
  v1.use('/memories', createMemoriesRouter(prisma, authMw));
  v1.use('/tasks', createTasksRouter(prisma, authMw));
  v1.use('/models', createModelsRouter(prisma, authMw));
  v1.use('/ai', createAiRouter(prisma, aiRegistry, authMw));
  v1.use('/subscriptions', createSubscriptionsRouter(prisma, playVerifier, authMw));
  v1.use('/privacy', createPrivacyRouter(prisma, audioStorage, authMw));
  v1.use('/usage', createUsageRouter(prisma, authMw));

  app.use('/api/v1', v1);
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
