import { Router } from 'express';
import { FactConfidenceType, PrismaClient, TaskPriority, TaskStatus } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../../lib/errors';
import { requireAuth } from '../../middleware/auth';
import { validateBody } from '../../middleware/validate';

const createTaskSchema = z.object({
  clientId: z.string().max(128).optional(),
  title: z.string().min(1).max(200).trim(),
  description: z.string().max(3000).optional().default(''),
  priority: z.nativeEnum(TaskPriority).optional().default(TaskPriority.MEDIUM),
  factType: z.nativeEnum(FactConfidenceType).optional().default(FactConfidenceType.CONFIRMED_FACT),
  sourceRecordingId: z.string().optional().nullable(),
  sourceTimestampMs: z.number().int().nonnegative().optional().nullable(),
  dueAt: z.string().datetime().optional().nullable(),
});

const updateTaskSchema = z.object({
  title: z.string().min(1).max(200).trim().optional(),
  description: z.string().max(3000).optional(),
  priority: z.nativeEnum(TaskPriority).optional(),
  status: z.nativeEnum(TaskStatus).optional(),
  dueAt: z.string().datetime().nullable().optional(),
});

export function createTasksRouter(prisma: PrismaClient, authMw = requireAuth): Router {
  const router = Router();

  router.get('/', authMw, async (req, res, next) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const where: Record<string, unknown> = { userId: req.user!.id, deletedAt: null };
      if (status && Object.values(TaskStatus).includes(status as TaskStatus)) {
        where.status = status;
      }
      const tasks = await prisma.task.findMany({
        where,
        orderBy: [{ dueAt: 'asc' }, { updatedAt: 'desc' }],
      });
      res.json({ tasks });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', authMw, validateBody(createTaskSchema), async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const { clientId, factType, dueAt, ...rest } = req.body;
      const isSuggestion = factType !== FactConfidenceType.CONFIRMED_FACT;
      const task = clientId
        ? await prisma.task.upsert({
            where: { userId_clientId: { userId, clientId } },
            update: {
              ...rest,
              factType,
              dueAt: dueAt ? new Date(dueAt) : null,
            },
            create: {
              userId,
              clientId,
              ...rest,
              factType,
              status: isSuggestion ? TaskStatus.SUGGESTED : TaskStatus.PENDING,
              dueAt: dueAt ? new Date(dueAt) : null,
            },
          })
        : await prisma.task.create({
            data: {
              userId,
              ...rest,
              factType,
              status: isSuggestion ? TaskStatus.SUGGESTED : TaskStatus.PENDING,
              dueAt: dueAt ? new Date(dueAt) : null,
            },
          });
      res.status(201).json({ task });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/confirm', authMw, async (req, res, next) => {
    try {
      const existing = await prisma.task.findFirst({
        where: { id: req.params.id, userId: req.user!.id, deletedAt: null },
      });
      if (!existing) {
        return next(new AppError(404, 'TASK_NOT_FOUND', 'Task not found.'));
      }
      const task = await prisma.task.update({
        where: { id: existing.id },
        data: { status: TaskStatus.PENDING, factType: FactConfidenceType.CONFIRMED_FACT },
      });
      res.json({ task });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id', authMw, validateBody(updateTaskSchema), async (req, res, next) => {
    try {
      const existing = await prisma.task.findFirst({
        where: { id: req.params.id, userId: req.user!.id, deletedAt: null },
      });
      if (!existing) {
        return next(new AppError(404, 'TASK_NOT_FOUND', 'Task not found.'));
      }
      const data: Record<string, unknown> = { ...req.body };
      if (req.body.dueAt !== undefined) data.dueAt = req.body.dueAt ? new Date(req.body.dueAt) : null;
      if (req.body.status === TaskStatus.COMPLETED) data.completedAt = new Date();
      else if (req.body.status) data.completedAt = null;

      const task = await prisma.task.update({ where: { id: existing.id }, data });
      res.json({ task });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', authMw, async (req, res, next) => {
    try {
      const existing = await prisma.task.findFirst({
        where: { id: req.params.id, userId: req.user!.id },
      });
      if (!existing) {
        return next(new AppError(404, 'TASK_NOT_FOUND', 'Task not found.'));
      }
      await prisma.task.delete({ where: { id: existing.id } });
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
