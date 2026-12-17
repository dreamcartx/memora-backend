import { Router } from 'express';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { env } from '../../config/env';
import { AppError } from '../../lib/errors';
import { requireAuth } from '../../middleware/auth';
import { getFullSubscriptionCatalog } from '../../middleware/entitlements';
import { validateBody } from '../../middleware/validate';

const updateUserSchema = z.object({
  displayName: z.string().min(1).max(100).trim().optional(),
  timezone: z.string().min(1).max(64).optional(),
});

const updateSettingsSchema = z.object({
  microphoneConsentGranted: z.boolean().optional(),
  cloudBackupEnabled: z.boolean().optional(),
  cloudAiOptIn: z.boolean().optional(),
  chunkDurationMinutes: z.number().int().min(5).max(15).optional(),
  sampleRateHz: z.number().int().refine((v) => v === 16000 || v === 44100 || v === 48000).optional(),
  audioCodec: z.enum(['AAC_LC', 'OPUS', 'PCM_WAV']).optional(),
  dailySummaryHour: z.number().int().min(0).max(23).optional(),
  transcriptRetentionDays: z.number().int().min(1).max(3650).optional(),
  summaryRetentionDays: z.number().int().min(1).max(3650).optional(),
  preExpirationNotifyHours: z.number().int().min(1).max(48).optional(),
  activeSttModelKey: z.string().nullable().optional(),
  activeLlmModelKey: z.string().nullable().optional(),
  themeMode: z.enum(['DARK', 'LIGHT', 'SYSTEM']).optional(),
});

export function createUsersRouter(prisma: PrismaClient, authMw = requireAuth): Router {
  const router = Router();

  // Remote runtime & retention configuration (changeable without releasing a new app version)
  router.get('/config', (_req, res) => {
    const catalog = getFullSubscriptionCatalog();
    res.json({
      brandName: env.BRAND_NAME,
      brandTagline: env.BRAND_TAGLINE,
      retentionPolicy: {
        freeAudioRetentionHours: env.FREE_RETENTION_HOURS,
        premiumAudioRetentionHours: env.PREMIUM_RETENTION_HOURS,
      },
      cloudSyncPolicy: {
        mode: env.ALLOW_CLOUD_AUDIO_STORAGE ? 'AUDIO_AND_SUMMARIES' : 'DAILY_SUMMARIES_ONLY',
        recordingsStoredInCloud: env.ALLOW_CLOUD_AUDIO_STORAGE,
        description: env.ALLOW_CLOUD_AUDIO_STORAGE
          ? 'Opt-in encrypted audio backup + daily summaries enabled.'
          : 'Audio recordings, transcripts, and memories stay strictly local on device. Only per-day Daily Summaries are stored in the cloud database.',
      },
      subscriptionCatalog: catalog,
      privacyGuarantees: [
        'Audio recording starts only on explicit user action with a visible persistent microphone notification.',
        'Recordings and raw data stay strictly local on device, encrypted at rest with AES-256-GCM.',
        'Cloud PostgreSQL database stores ONLY per-day Daily Summaries (never raw audio recordings).',
        'No large AI models are bundled or downloaded silently; users download verified models manually.',
      ],
    });
  });

  router.get('/me', authMw, async (req, res, next) => {
    try {
      const user = await prisma.user.findUnique({
        where: { id: req.user!.id },
        include: { settings: true, entitlement: true },
      });
      if (!user || user.deletedAt) {
        return next(new AppError(404, 'USER_NOT_FOUND', 'User account not found.'));
      }
      res.json({
        user: {
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          timezone: user.timezone,
          createdAt: user.createdAt,
        },
        settings: user.settings,
        entitlement: user.entitlement,
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/me', authMw, validateBody(updateUserSchema), async (req, res, next) => {
    try {
      const updated = await prisma.user.update({
        where: { id: req.user!.id },
        data: req.body,
        select: { id: true, email: true, displayName: true, timezone: true, updatedAt: true },
      });
      res.json({ user: updated });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/settings', authMw, validateBody(updateSettingsSchema), async (req, res, next) => {
    try {
      const data: Record<string, unknown> = { ...req.body };
      if (req.body.microphoneConsentGranted === true) data.microphoneConsentAt = new Date();
      if (req.body.cloudAiOptIn === true) data.cloudAiOptInAt = new Date();

      const settings = await prisma.userSettings.upsert({
        where: { userId: req.user!.id },
        update: data,
        create: { userId: req.user!.id, ...data },
      });
      res.json({ settings });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
