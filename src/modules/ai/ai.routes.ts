import { Router } from 'express';
import { PrismaClient, ProcessingJobStatus, ProcessingJobType } from '@prisma/client';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth';
import { aiRateLimiter } from '../../middleware/rateLimit';
import { validateBody } from '../../middleware/validate';
import { AiProviderRegistry } from './ai.providers';
import { answerVoiceMemoryQuestion } from './ai.rag';

const askSchema = z.object({
  question: z.string().min(1).max(2000).trim(),
  useCloudAi: z.boolean().optional().default(false),
});

const jobSchema = z.object({
  recordingSessionId: z.string().optional().nullable(),
  jobType: z.nativeEnum(ProcessingJobType),
  idempotencyKey: z.string().min(4).max(160),
  status: z.nativeEnum(ProcessingJobStatus).default(ProcessingJobStatus.QUEUED),
  modelKey: z.string().max(100).optional().nullable(),
  errorMessage: z.string().max(500).optional().nullable(),
});

export function createAiRouter(
  prisma: PrismaClient,
  registry: AiProviderRegistry,
  authMw = requireAuth
): Router {
  const router = Router();

  router.post('/ask', authMw, aiRateLimiter, validateBody(askSchema), async (req, res, next) => {
    try {
      const result = await answerVoiceMemoryQuestion(
        prisma,
        registry,
        req.user!.id,
        req.body.question,
        req.body.useCloudAi
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Deduplicated AI Processing Job tracking (prevents duplicate transcription & summary jobs)
  router.post('/jobs', authMw, validateBody(jobSchema), async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const job = await prisma.aIProcessingJob.upsert({
        where: { userId_idempotencyKey: { userId, idempotencyKey: req.body.idempotencyKey } },
        update: {
          status: req.body.status,
          modelKey: req.body.modelKey ?? undefined,
          errorMessage: req.body.errorMessage ?? null,
          attempts: { increment: req.body.status === ProcessingJobStatus.RUNNING ? 1 : 0 },
          startedAt: req.body.status === ProcessingJobStatus.RUNNING ? new Date() : undefined,
          completedAt: req.body.status === ProcessingJobStatus.COMPLETED ? new Date() : undefined,
        },
        create: {
          userId,
          recordingSessionId: req.body.recordingSessionId ?? null,
          jobType: req.body.jobType,
          idempotencyKey: req.body.idempotencyKey,
          status: req.body.status,
          modelKey: req.body.modelKey ?? null,
          errorMessage: req.body.errorMessage ?? null,
        },
      });
      res.status(201).json({ job });
    } catch (err) {
      next(err);
    }
  });

  router.get('/jobs', authMw, async (req, res, next) => {
    try {
      const jobs = await prisma.aIProcessingJob.findMany({
        where: { userId: req.user!.id },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      res.json({ jobs });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
