import { Router } from 'express';
import { FactConfidenceType, MemoryCategory, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../../lib/errors';
import { requireAuth } from '../../middleware/auth';
import { validateBody } from '../../middleware/validate';

const referenceSchema = z.object({
  recordingSessionId: z.string().optional().nullable(),
  transcriptSegmentId: z.string().optional().nullable(),
  sourceLabel: z.string().min(1).max(200),
  excerpt: z.string().max(1000).optional().nullable(),
  timestampMs: z.number().int().nonnegative().optional().nullable(),
  recordedAt: z.string().datetime(),
});

const createMemorySchema = z.object({
  clientId: z.string().max(128).optional(),
  title: z.string().min(1).max(200).trim(),
  content: z.string().min(1).max(5000).trim(),
  category: z.nativeEnum(MemoryCategory).default(MemoryCategory.KEY_POINT),
  factType: z.nativeEnum(FactConfidenceType).default(FactConfidenceType.CONFIRMED_FACT),
  isPinned: z.boolean().optional().default(false),
  isConfirmed: z.boolean().optional().default(true),
  tags: z.array(z.string().max(40)).max(20).optional().default([]),
  eventDate: z.string().datetime().optional().nullable(),
  references: z.array(referenceSchema).optional().default([]),
});

const updateMemorySchema = createMemorySchema.partial();

export function createMemoriesRouter(prisma: PrismaClient, authMw = requireAuth): Router {
  const router = Router();

  router.get('/', authMw, async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const category = typeof req.query.category === 'string' ? req.query.category : undefined;
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : undefined;

      const entitlement = await prisma.subscriptionEntitlement.findUnique({ where: { userId } });
      const searchDays = entitlement?.searchHistoryDays ?? 1;
      const cutoff = new Date(Date.now() - searchDays * 86400_000);

      const where: Record<string, unknown> = {
        userId,
        deletedAt: null,
        ...(q ? { createdAt: { gte: cutoff } } : {}),
      };
      if (category && Object.values(MemoryCategory).includes(category as MemoryCategory)) {
        where.category = category;
      }
      if (q) {
        where.OR = [
          { title: { contains: q, mode: 'insensitive' } },
          { content: { contains: q, mode: 'insensitive' } },
        ];
      }

      const memories = await prisma.personalMemory.findMany({
        where,
        include: { references: true },
        orderBy: [{ isPinned: 'desc' }, { updatedAt: 'desc' }],
        take: 100,
      });

      res.json({ memories, searchHistoryDaysLimit: searchDays });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', authMw, validateBody(createMemorySchema), async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const { clientId, references, eventDate, ...rest } = req.body;
      const refsCreate = references.map((r: z.infer<typeof referenceSchema>) => ({
        recordingSessionId: r.recordingSessionId ?? null,
        transcriptSegmentId: r.transcriptSegmentId ?? null,
        sourceLabel: r.sourceLabel,
        excerpt: r.excerpt ?? null,
        timestampMs: r.timestampMs ?? null,
        recordedAt: new Date(r.recordedAt),
      }));

      const memory = clientId
        ? await prisma.personalMemory.upsert({
            where: { userId_clientId: { userId, clientId } },
            update: {
              ...rest,
              eventDate: eventDate ? new Date(eventDate) : null,
            },
            create: {
              userId,
              clientId,
              ...rest,
              eventDate: eventDate ? new Date(eventDate) : null,
              references: { create: refsCreate },
            },
            include: { references: true },
          })
        : await prisma.personalMemory.create({
            data: {
              userId,
              ...rest,
              eventDate: eventDate ? new Date(eventDate) : null,
              references: { create: refsCreate },
            },
            include: { references: true },
          });
      res.status(201).json({ memory });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id', authMw, validateBody(updateMemorySchema), async (req, res, next) => {
    try {
      const existing = await prisma.personalMemory.findFirst({
        where: { id: req.params.id, userId: req.user!.id, deletedAt: null },
      });
      if (!existing) {
        return next(new AppError(404, 'MEMORY_NOT_FOUND', 'Personal memory not found.'));
      }
      const { references: _ignored, eventDate, ...rest } = req.body;
      const memory = await prisma.personalMemory.update({
        where: { id: existing.id },
        data: {
          ...rest,
          ...(eventDate !== undefined ? { eventDate: eventDate ? new Date(eventDate) : null } : {}),
        },
        include: { references: true },
      });
      res.json({ memory });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', authMw, async (req, res, next) => {
    try {
      const existing = await prisma.personalMemory.findFirst({
        where: { id: req.params.id, userId: req.user!.id },
      });
      if (!existing) {
        return next(new AppError(404, 'MEMORY_NOT_FOUND', 'Personal memory not found.'));
      }
      await prisma.personalMemory.delete({ where: { id: existing.id } });
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
