import { Router } from 'express';
import { PrismaClient } from '@prisma/client';
import { requireAuth } from '../../middleware/auth';

export function createUsageRouter(prisma: PrismaClient, authMw = requireAuth): Router {
  const router = Router();

  router.get('/storage', authMw, async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const now = new Date();
      const [entitlement, recordings, chunks, installedModels, notifications] = await Promise.all([
        prisma.subscriptionEntitlement.findUnique({ where: { userId } }),
        prisma.recordingSession.findMany({
          where: { userId, deletedAt: null, audioDeletedAt: null, audioExpiresAt: { gt: now } },
          orderBy: { audioExpiresAt: 'asc' },
        }),
        prisma.audioChunk.findMany({ where: { userId, deletedAt: null } }),
        prisma.installedModel.findMany({ where: { userId }, include: { model: true } }),
        prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 20 }),
      ]);

      const audioStorageBytes = chunks.reduce((acc, c) => acc + Number(c.sizeBytes), 0);
      const modelStorageBytes = installedModels.reduce((acc, im) => acc + Number(im.model.sizeBytes), 0);

      res.json({
        tier: entitlement?.tier ?? 'FREE',
        retentionHours: entitlement?.audioRetentionHours ?? 24,
        recordingsCount: recordings.length,
        audioStorageBytes,
        modelStorageBytes,
        upcomingExpirations: recordings.slice(0, 10).map((r) => ({
          id: r.id,
          title: r.title,
          audioExpiresAt: r.audioExpiresAt,
        })),
        notifications,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/notifications/:id/read', authMw, async (req, res, next) => {
    try {
      await prisma.notification.updateMany({
        where: { id: req.params.id, userId: req.user!.id },
        data: { isRead: true },
      });
      res.json({ read: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
