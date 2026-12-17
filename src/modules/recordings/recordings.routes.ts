import crypto from 'crypto';
import express, { Router } from 'express';
import { ChunkUploadStatus, PrismaClient, RecordingStatus, SubscriptionTier } from '@prisma/client';
import { z } from 'zod';
import { env } from '../../config/env';
import { AppError } from '../../lib/errors';
import { requireAuth } from '../../middleware/auth';
import { validateBody } from '../../middleware/validate';
import { EncryptedAudioStorage, LocalEncryptedAudioStorage } from './audioStorage';

const createSessionSchema = z.object({
  clientId: z.string().max(128).optional(),
  title: z.string().min(1).max(200).trim(),
  recordingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  timeSlotCode: z.enum(['00_06', '06_12', '12_18', '18_24']).optional(),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime().optional().nullable(),
  durationSeconds: z.number().int().nonnegative().default(0),
  sampleRateHz: z.number().int().default(16000),
  channels: z.number().int().default(1),
  codec: z.string().max(32).default('AAC_LC'),
  isEncrypted: z.boolean().default(true),
  status: z.nativeEnum(RecordingStatus).default(RecordingStatus.STOPPED),
  detectedLanguage: z.string().max(24).optional().nullable(),
});

const registerChunkSchema = z.object({
  clientId: z.string().max(128).optional(),
  sequenceIndex: z.number().int().nonnegative(),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime(),
  durationSeconds: z.number().int().nonnegative(),
  sizeBytes: z.number().int().nonnegative(),
  sha256Checksum: z.string().min(32).max(128),
  encryptionAlg: z.string().max(32).default('AES-256-GCM'),
});

export function createRecordingsRouter(
  prisma: PrismaClient,
  audioStorage: EncryptedAudioStorage = new LocalEncryptedAudioStorage(),
  authMw = requireAuth,
  allowCloudAudioStorage: boolean = env.ALLOW_CLOUD_AUDIO_STORAGE
): Router {
  const router = Router();

  const rejectIfCloudAudioDisabled: express.RequestHandler = (_req, _res, next) => {
    if (!allowCloudAudioStorage) {
      return next(
        new AppError(
          403,
          'CLOUD_RECORDING_DISABLED',
          'Audio recordings remain strictly local on your device. Cloud database stores per-day summaries only.'
        )
      );
    }
    next();
  };

  // Create or sync a recording session with server-enforced retention window
  router.post('/sessions', authMw, rejectIfCloudAudioDisabled, validateBody(createSessionSchema), async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const entitlement = await prisma.subscriptionEntitlement.findUnique({ where: { userId } });
      const retentionHours =
        entitlement?.audioRetentionHours ??
        (entitlement?.tier === SubscriptionTier.PREMIUM ? env.PREMIUM_RETENTION_HOURS : env.FREE_RETENTION_HOURS);

      const startedAt = new Date(req.body.startedAt);
      const audioExpiresAt = new Date(startedAt.getTime() + retentionHours * 3600_000);
      const utcHour = startedAt.getUTCHours();
      const computedSlot =
        utcHour < 6 ? '00_06' : utcHour < 12 ? '06_12' : utcHour < 18 ? '12_18' : '18_24';

      const data = {
        userId,
        clientId: req.body.clientId ?? null,
        title: req.body.title,
        recordingDate: new Date(`${req.body.recordingDate}T00:00:00.000Z`),
        timeSlotCode: req.body.timeSlotCode ?? computedSlot,
        startedAt,
        endedAt: req.body.endedAt ? new Date(req.body.endedAt) : null,
        durationSeconds: req.body.durationSeconds,
        sampleRateHz: req.body.sampleRateHz,
        channels: req.body.channels,
        codec: req.body.codec,
        isEncrypted: req.body.isEncrypted,
        status: req.body.status,
        detectedLanguage: req.body.detectedLanguage ?? null,
        audioExpiresAt,
      };

      const session = req.body.clientId
        ? await prisma.recordingSession.upsert({
            where: { userId_clientId: { userId, clientId: req.body.clientId } },
            update: {
              title: data.title,
              endedAt: data.endedAt,
              durationSeconds: data.durationSeconds,
              status: data.status,
              detectedLanguage: data.detectedLanguage,
            },
            create: data,
          })
        : await prisma.recordingSession.create({ data });

      res.status(201).json({
        session,
        retentionHoursApplied: retentionHours,
      });
    } catch (err) {
      next(err);
    }
  });

  // List non-expired, non-deleted recording sessions respecting user's current tier retention
  router.get('/sessions', authMw, async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const now = new Date();
      const entitlement = await prisma.subscriptionEntitlement.findUnique({ where: { userId } });
      const retentionHours = entitlement?.audioRetentionHours ?? env.FREE_RETENTION_HOURS;
      const windowCutoff = new Date(now.getTime() - retentionHours * 3600_000);
      const dateStr = typeof req.query.date === 'string' ? req.query.date : undefined;
      const timeSlot = typeof req.query.timeSlot === 'string' ? req.query.timeSlot : undefined;

      const where: Record<string, unknown> = {
        userId,
        deletedAt: null,
        audioDeletedAt: null,
        audioExpiresAt: { gt: now },
        startedAt: { gte: windowCutoff },
      };

      if (dateStr) {
        where.recordingDate = new Date(`${dateStr}T00:00:00.000Z`);
      }
      if (timeSlot && ['00_06', '06_12', '12_18', '18_24'].includes(timeSlot)) {
        where.timeSlotCode = timeSlot;
      }

      const sessions = await prisma.recordingSession.findMany({
        where,
        include: {
          chunks: {
            where: { deletedAt: null },
            orderBy: { sequenceIndex: 'asc' },
          },
          transcript: { select: { id: true, status: true, primaryLanguage: true, wordCount: true } },
        },
        orderBy: { startedAt: 'desc' },
      });

      res.json({
        retentionHours,
        sessions: sessions.map((s) => ({
          ...s,
          chunks: s.chunks.map((c) => ({
            ...c,
            sizeBytes: Number(c.sizeBytes),
            bytesUploaded: Number(c.bytesUploaded),
          })),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/sessions/:id', authMw, async (req, res, next) => {
    try {
      const session = await prisma.recordingSession.findFirst({
        where: { id: req.params.id, userId: req.user!.id, deletedAt: null },
        include: {
          chunks: { where: { deletedAt: null }, orderBy: { sequenceIndex: 'asc' } },
          transcript: { include: { segments: { orderBy: { sequenceIndex: 'asc' } } } },
        },
      });
      if (!session) {
        return next(new AppError(404, 'RECORDING_NOT_FOUND', 'Recording session not found.'));
      }
      res.json({
        session: {
          ...session,
          chunks: session.chunks.map((c) => ({
            ...c,
            sizeBytes: Number(c.sizeBytes),
            bytesUploaded: Number(c.bytesUploaded),
          })),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // Register an encrypted audio chunk metadata record
  router.post('/sessions/:id/chunks', authMw, rejectIfCloudAudioDisabled, validateBody(registerChunkSchema), async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const session = await prisma.recordingSession.findFirst({
        where: { id: req.params.id, userId, deletedAt: null },
      });
      if (!session) {
        return next(new AppError(404, 'RECORDING_NOT_FOUND', 'Recording session not found.'));
      }

      const chunk = await prisma.audioChunk.upsert({
        where: {
          recordingSessionId_sequenceIndex: {
            recordingSessionId: session.id,
            sequenceIndex: req.body.sequenceIndex,
          },
        },
        update: {
          endedAt: new Date(req.body.endedAt),
          durationSeconds: req.body.durationSeconds,
          sizeBytes: BigInt(req.body.sizeBytes),
          sha256Checksum: req.body.sha256Checksum,
        },
        create: {
          userId,
          recordingSessionId: session.id,
          clientId: req.body.clientId ?? null,
          sequenceIndex: req.body.sequenceIndex,
          startedAt: new Date(req.body.startedAt),
          endedAt: new Date(req.body.endedAt),
          durationSeconds: req.body.durationSeconds,
          sizeBytes: BigInt(req.body.sizeBytes),
          sha256Checksum: req.body.sha256Checksum,
          encryptionAlg: req.body.encryptionAlg,
          expiresAt: session.audioExpiresAt,
        },
      });

      res.status(201).json({
        chunk: { ...chunk, sizeBytes: Number(chunk.sizeBytes), bytesUploaded: Number(chunk.bytesUploaded) },
      });
    } catch (err) {
      next(err);
    }
  });

  // Upload encrypted audio chunk payload (resumable / idempotent via SHA-256 verification)
  router.put(
    '/chunks/:chunkId/upload',
    authMw,
    rejectIfCloudAudioDisabled,
    express.raw({ type: 'application/octet-stream', limit: '25mb' }),
    async (req, res, next) => {
      try {
        const userId = req.user!.id;
        const settings = await prisma.userSettings.findUnique({ where: { userId } });
        if (settings && !settings.cloudBackupEnabled) {
          return next(
            new AppError(
              403,
              'CLOUD_BACKUP_DISABLED',
              'Encrypted cloud audio backup is disabled in your Privacy Settings.'
            )
          );
        }

        const chunk = await prisma.audioChunk.findFirst({
          where: { id: req.params.chunkId, userId, deletedAt: null },
        });
        if (!chunk) {
          return next(new AppError(404, 'CHUNK_NOT_FOUND', 'Audio chunk not found.'));
        }
        if (chunk.expiresAt <= new Date()) {
          return next(new AppError(410, 'CHUNK_EXPIRED', 'Audio chunk retention window has expired.'));
        }

        const payload = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (payload.length === 0) {
          return next(new AppError(400, 'EMPTY_AUDIO_PAYLOAD', 'Encrypted audio payload cannot be empty.'));
        }

        const actualSha = crypto.createHash('sha256').update(payload).digest('hex');
        if (chunk.sha256Checksum && actualSha !== chunk.sha256Checksum) {
          return next(new AppError(400, 'CHECKSUM_MISMATCH', 'Audio chunk SHA-256 checksum mismatch.'));
        }

        const storageKey = `${userId}/${chunk.recordingSessionId}/${chunk.sequenceIndex}.enc`;
        await audioStorage.putChunk(storageKey, payload);

        const updated = await prisma.audioChunk.update({
          where: { id: chunk.id },
          data: {
            storageKey,
            uploadStatus: ChunkUploadStatus.UPLOADED,
            bytesUploaded: BigInt(payload.length),
          },
        });

        await prisma.usageRecord.create({
          data: {
            userId,
            usageType: 'AUDIO_UPLOAD',
            quantity: 1,
            audioBytes: BigInt(payload.length),
            recordedDate: new Date(),
          },
        });

        res.json({
          chunk: { ...updated, sizeBytes: Number(updated.sizeBytes), bytesUploaded: Number(updated.bytesUploaded) },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Manual delete recording & encrypted audio chunks (preserves independent saved memories while marking source expired)
  router.delete('/sessions/:id', authMw, async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const session = await prisma.recordingSession.findFirst({
        where: { id: req.params.id, userId },
        include: { chunks: true },
      });
      if (!session) {
        return next(new AppError(404, 'RECORDING_NOT_FOUND', 'Recording session not found.'));
      }

      for (const chunk of session.chunks) {
        if (chunk.storageKey) {
          await audioStorage.deleteChunk(chunk.storageKey);
        }
      }

      await prisma.$transaction([
        prisma.memoryReference.updateMany({
          where: { recordingSessionId: session.id },
          data: { isAudioExpired: true, recordingSessionId: null },
        }),
        prisma.recordingSession.delete({ where: { id: session.id } }),
      ]);

      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
