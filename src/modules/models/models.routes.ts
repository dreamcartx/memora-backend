import { Router } from 'express';
import { DownloadStatus, ModelCategory, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { verifyAccessToken } from '../../lib/crypto';
import { AppError } from '../../lib/errors';
import { requireAuth } from '../../middleware/auth';
import { validateBody } from '../../middleware/validate';

const downloadUpdateSchema = z.object({
  modelKey: z.string().min(1).max(100),
  deviceUuid: z.string().min(4).max(128).default('default-device'),
  status: z.nativeEnum(DownloadStatus),
  bytesDownloaded: z.number().int().nonnegative().default(0),
  totalBytes: z.number().int().nonnegative().default(0),
  localPath: z.string().max(512).optional(),
  checksumVerified: z.boolean().optional().default(false),
  isActive: z.boolean().optional().default(false),
  errorMessage: z.string().max(500).optional().nullable(),
});

export function createModelsRouter(prisma: PrismaClient, authMw = requireAuth): Router {
  const router = Router();

  // Verified Model Registry (publicly discoverable offline-first; returns user install state if Bearer token present)
  router.get('/registry', async (req, res, next) => {
    try {
      const category = typeof req.query.category === 'string' ? req.query.category : undefined;
      const models = await prisma.aIModel.findMany({
        where: {
          isEnabled: true,
          ...(category && Object.values(ModelCategory).includes(category as ModelCategory)
            ? { category: category as ModelCategory }
            : {}),
        },
        orderBy: [{ category: 'asc' }, { minRamMb: 'asc' }],
      });

      let userId = req.user?.id;
      if (!userId && req.headers.authorization?.startsWith('Bearer ')) {
        try {
          const payload = verifyAccessToken(req.headers.authorization.slice('Bearer '.length).trim());
          userId = payload.sub;
        } catch {
          // Unauthenticated or expired token still gets public catalog
        }
      }

      const [installed, downloads] = userId
        ? await Promise.all([
            prisma.installedModel.findMany({ where: { userId } }),
            prisma.modelDownload.findMany({ where: { userId } }),
          ])
        : [[], []];

      res.json({
        models: models.map((m) => ({
          ...m,
          sizeBytes: Number(m.sizeBytes),
          requiredFreeBytes: Number(m.requiredFreeBytes),
        })),
        installed,
        downloads: downloads.map((d) => ({
          ...d,
          bytesDownloaded: Number(d.bytesDownloaded),
          totalBytes: Number(d.totalBytes),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  // Sync manual model download progress & checksum verification state
  router.post('/downloads', authMw, validateBody(downloadUpdateSchema), async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const model = await prisma.aIModel.findUnique({ where: { modelKey: req.body.modelKey } });
      if (!model) {
        return next(new AppError(404, 'MODEL_NOT_FOUND', 'Model not found in verified registry.'));
      }

      const download = await prisma.modelDownload.upsert({
        where: {
          userId_modelId_deviceUuid: {
            userId,
            modelId: model.id,
            deviceUuid: req.body.deviceUuid,
          },
        },
        update: {
          status: req.body.status,
          bytesDownloaded: BigInt(req.body.bytesDownloaded),
          totalBytes: BigInt(req.body.totalBytes),
          errorMessage: req.body.errorMessage ?? null,
          completedAt: req.body.status === DownloadStatus.INSTALLED ? new Date() : undefined,
        },
        create: {
          userId,
          modelId: model.id,
          deviceUuid: req.body.deviceUuid,
          status: req.body.status,
          bytesDownloaded: BigInt(req.body.bytesDownloaded),
          totalBytes: BigInt(req.body.totalBytes),
          errorMessage: req.body.errorMessage ?? null,
          startedAt: new Date(),
          completedAt: req.body.status === DownloadStatus.INSTALLED ? new Date() : undefined,
        },
      });

      let installedRecord = null;
      if (req.body.status === DownloadStatus.INSTALLED && req.body.checksumVerified && req.body.localPath) {
        if (req.body.isActive) {
          // Deactivate other models in same category on this device
          const sameCatModels = await prisma.aIModel.findMany({
            where: { category: model.category },
            select: { id: true },
          });
          await prisma.installedModel.updateMany({
            where: {
              userId,
              deviceUuid: req.body.deviceUuid,
              modelId: { in: sameCatModels.map((x) => x.id) },
            },
            data: { isActive: false },
          });
        }

        installedRecord = await prisma.installedModel.upsert({
          where: {
            userId_modelId_deviceUuid: { userId, modelId: model.id, deviceUuid: req.body.deviceUuid },
          },
          update: {
            localPath: req.body.localPath,
            checksumVerified: true,
            isActive: req.body.isActive,
          },
          create: {
            userId,
            modelId: model.id,
            deviceUuid: req.body.deviceUuid,
            localPath: req.body.localPath,
            checksumVerified: true,
            isActive: req.body.isActive,
          },
        });
      }

      if (req.body.status === DownloadStatus.REMOVED) {
        await prisma.installedModel.deleteMany({
          where: { userId, modelId: model.id, deviceUuid: req.body.deviceUuid },
        });
      }

      res.json({
        download: {
          ...download,
          bytesDownloaded: Number(download.bytesDownloaded),
          totalBytes: Number(download.totalBytes),
        },
        installedModel: installedRecord,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
