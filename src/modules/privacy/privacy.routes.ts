import { Router } from 'express';
import { DeletionScope, DeletionStatus, PrismaClient, RecordingStatus } from '@prisma/client';
import { env } from '../../config/env';
import { requireAuth } from '../../middleware/auth';
import { EncryptedAudioStorage, LocalEncryptedAudioStorage } from '../recordings/audioStorage';
import { syncSubscriptionExpiryAndEntitlement } from '../subscriptions/subscriptions.routes';

/**
 * Enforces subscription-based audio retention (24h Free / 72h Premium) on server:
 * 1. Syncs subscription expiry & emits downgrade notification if expired.
 * 2. Sends pre-expiration notifications for upcoming deletions.
 * 3. Deletes expired encrypted audio chunks while PRESERVING transcripts, summaries & memories.
 */
export async function runAudioRetentionCleanupForUser(
  prisma: PrismaClient,
  userId: string,
  audioStorage: EncryptedAudioStorage = new LocalEncryptedAudioStorage(),
  now = new Date()
) {
  const { entitlement, downgraded } = await syncSubscriptionExpiryAndEntitlement(prisma, userId, now);
  const settings = await prisma.userSettings.findUnique({ where: { userId } });
  const retentionHours = entitlement?.audioRetentionHours ?? env.FREE_RETENTION_HOURS;
  const preNotifyHours = settings?.preExpirationNotifyHours ?? 4;
  const notifyHorizon = new Date(now.getTime() + preNotifyHours * 3600_000);
  const cutoff = new Date(now.getTime() - retentionHours * 3600_000);

  // 1. Pre-expiration warning notifications for recordings expiring soon
  const expiringSoon = await prisma.recordingSession.findMany({
    where: {
      userId,
      deletedAt: null,
      audioDeletedAt: null,
      expirationNotified: false,
      audioExpiresAt: { gt: now, lte: notifyHorizon },
    },
  });

  for (const rec of expiringSoon) {
    await prisma.notification.create({
      data: {
        userId,
        type: 'AUDIO_EXPIRING_SOON',
        title: 'Recording Audio Expiring Soon',
        body: `"${rec.title}" audio expires at ${rec.audioExpiresAt.toISOString()}. Its transcript, daily summary, and saved memories will stay preserved.`,
        metadata: { recordingSessionId: rec.id, audioExpiresAt: rec.audioExpiresAt.toISOString() },
      },
    });
    await prisma.recordingSession.update({
      where: { id: rec.id },
      data: { expirationNotified: true },
    });
  }

  // 2. Delete expired audio chunks (never delete DailySummary or PersonalMemory!)
  // When a paid plan just downgraded to Free in this sweep, delete only chunks whose original
  // audioExpiresAt already passed so the downgrade notification reaches the user before tightening window.
  const expirationFilter = downgraded
    ? { audioExpiresAt: { lte: now } }
    : { OR: [{ audioExpiresAt: { lte: now } }, { startedAt: { lt: cutoff } }] };

  const expiredRecordings = await prisma.recordingSession.findMany({
    where: {
      userId,
      audioDeletedAt: null,
      ...expirationFilter,
    },
    include: { chunks: true },
  });

  let deletedChunks = 0;
  for (const rec of expiredRecordings) {
    for (const chunk of rec.chunks) {
      if (chunk.storageKey) {
        await audioStorage.deleteChunk(chunk.storageKey);
      }
      deletedChunks++;
    }

    await prisma.$transaction([
      prisma.audioChunk.deleteMany({ where: { recordingSessionId: rec.id } }),
      prisma.memoryReference.updateMany({
        where: { recordingSessionId: rec.id },
        data: { isAudioExpired: true },
      }),
      prisma.recordingSession.update({
        where: { id: rec.id },
        data: { audioDeletedAt: now, status: RecordingStatus.EXPIRED },
      }),
    ]);
  }

  return {
    retentionHours,
    preNotificationsSent: expiringSoon.length,
    expiredRecordingsCount: expiredRecordings.length,
    deletedChunksCount: deletedChunks,
  };
}

/** Deletes expired unpinned DailySummaries after 1 Month (30-day retention) while preserving pinned ones. */
export async function runSummaryRetentionCleanupForUser(
  prisma: PrismaClient,
  userId: string,
  now = new Date()
) {
  return prisma.dailySummary.deleteMany({
    where: {
      userId,
      isPinned: false,
      isSavedPermanently: false,
      expiresAt: { lte: now },
    },
  });
}

/** Background retention sweep across all active users (audio + unpinned >30d daily summaries). */
export async function runGlobalRetentionSweep(
  prisma: PrismaClient,
  audioStorage: EncryptedAudioStorage = new LocalEncryptedAudioStorage(),
  now = new Date()
) {
  const users = await prisma.user.findMany({
    where: { isActive: true, deletedAt: null },
    select: { id: true },
  });
  let totalCleanedAudio = 0;
  for (const u of users) {
    const audioRes = await runAudioRetentionCleanupForUser(prisma, u.id, audioStorage, now);
    await runSummaryRetentionCleanupForUser(prisma, u.id, now);
    totalCleanedAudio += audioRes.expiredRecordingsCount;
  }
  return { usersChecked: users.length, totalCleanedAudio };
}

export function createPrivacyRouter(
  prisma: PrismaClient,
  audioStorage: EncryptedAudioStorage = new LocalEncryptedAudioStorage(),
  authMw = requireAuth
): Router {
  const router = Router();

  router.post('/retention/cleanup', authMw, async (req, res, next) => {
    try {
      const result = await runAudioRetentionCleanupForUser(prisma, req.user!.id, audioStorage);
      await runSummaryRetentionCleanupForUser(prisma, req.user!.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/export', authMw, async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const [user, settings, entitlement, recordings, transcripts, dailySummaries, memories, tasks] = await Promise.all([
        prisma.user.findUnique({
          where: { id: userId },
          select: { id: true, email: true, displayName: true, timezone: true, createdAt: true },
        }),
        prisma.userSettings.findUnique({ where: { userId } }),
        prisma.subscriptionEntitlement.findUnique({ where: { userId } }),
        prisma.recordingSession.findMany({ where: { userId, deletedAt: null } }),
        prisma.transcript.findMany({
          where: { userId, deletedAt: null },
          include: { segments: { orderBy: { sequenceIndex: 'asc' } } },
        }),
        prisma.dailySummary.findMany({
          where: { userId, deletedAt: null },
          include: { sections: { orderBy: { sectionOrder: 'asc' } } },
        }),
        prisma.personalMemory.findMany({
          where: { userId, deletedAt: null },
          include: { references: true },
        }),
        prisma.task.findMany({ where: { userId, deletedAt: null } }),
      ]);

      res.json({
        exportedAt: new Date().toISOString(),
        cloudSyncScope: env.ALLOW_CLOUD_AUDIO_STORAGE ? 'AUDIO_AND_SUMMARIES' : 'DAILY_SUMMARIES_ONLY',
        user,
        settings,
        entitlement,
        recordings,
        transcripts,
        dailySummaries,
        personalMemories: memories,
        tasks,
      });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/recordings', authMw, async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const sessions = await prisma.recordingSession.findMany({
        where: { userId },
        include: { chunks: true },
      });

      for (const s of sessions) {
        for (const c of s.chunks) {
          if (c.storageKey) await audioStorage.deleteChunk(c.storageKey);
        }
      }

      const delReq = await prisma.$transaction(async (tx) => {
        await tx.memoryReference.updateMany({
          where: { memory: { userId } },
          data: { isAudioExpired: true, recordingSessionId: null },
        });
        await tx.recordingSession.deleteMany({ where: { userId } });
        return tx.dataDeletionRequest.create({
          data: {
            userId,
            scope: DeletionScope.ALL_RECORDINGS,
            status: DeletionStatus.COMPLETED,
            completedAt: new Date(),
          },
        });
      });

      res.json({ deletedRecordings: sessions.length, deletionRequest: delReq });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/account', authMw, async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const chunks = await prisma.audioChunk.findMany({ where: { userId } });
      for (const c of chunks) {
        if (c.storageKey) await audioStorage.deleteChunk(c.storageKey);
      }
      await prisma.user.delete({ where: { id: userId } });
      res.json({ deletedAccount: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
