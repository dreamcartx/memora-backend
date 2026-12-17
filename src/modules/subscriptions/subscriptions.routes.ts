import { Router } from 'express';
import { BillingInterval, PrismaClient, SubscriptionStatus, SubscriptionTier } from '@prisma/client';
import { z } from 'zod';
import { sha256 } from '../../lib/crypto';
import { requireAuth } from '../../middleware/auth';
import {
  calculateSubscriptionPlan,
  getEntitlementDefaultsForTier,
  getFullSubscriptionCatalog,
  RecordingRetentionTier,
} from '../../middleware/entitlements';
import { validateBody } from '../../middleware/validate';
import { GooglePlayApiVerifier, PlayBillingVerifier } from './playBillingVerifier';

const verifyPurchaseSchema = z.object({
  productId: z.string().min(1).max(128),
  purchaseToken: z.string().min(10).max(2048),
  orderId: z.string().max(128).optional(),
});

const restorePurchasesSchema = z.object({
  purchases: z
    .array(
      z.object({
        productId: z.string().min(1).max(128),
        purchaseToken: z.string().min(10).max(2048),
      })
    )
    .max(10),
});

export function resolveEffectiveTier(
  tier: SubscriptionTier,
  status: SubscriptionStatus,
  periodEndAt: Date | null,
  now = new Date()
): SubscriptionTier {
  if (status === SubscriptionStatus.ACTIVE || status === SubscriptionStatus.IN_GRACE_PERIOD) {
    if (!periodEndAt || periodEndAt > now) return tier;
  }
  if (status === SubscriptionStatus.CANCELLED && periodEndAt && periodEndAt > now) {
    return tier;
  }
  return SubscriptionTier.FREE;
}

export async function syncSubscriptionExpiryAndEntitlement(prisma: PrismaClient, userId: string, now = new Date()) {
  const [subscription, entitlement] = await Promise.all([
    prisma.subscription.findFirst({ where: { userId }, orderBy: { updatedAt: 'desc' } }),
    prisma.subscriptionEntitlement.findUnique({ where: { userId } }),
  ]);

  if (!subscription || !entitlement) {
    return { subscription, entitlement, downgraded: false };
  }

  const effectiveTier = resolveEffectiveTier(subscription.tier, subscription.status, subscription.currentPeriodEndAt, now);
  if (effectiveTier === entitlement.tier) {
    return { subscription, entitlement, downgraded: false };
  }

  const defaults = getEntitlementDefaultsForTier(effectiveTier);
  const updatedEntitlement = await prisma.$transaction(async (tx) => {
    if (entitlement.tier === SubscriptionTier.PREMIUM && effectiveTier === SubscriptionTier.FREE) {
      await tx.subscription.update({
        where: { id: subscription.id },
        data: { status: SubscriptionStatus.EXPIRED, expiredNotifiedAt: now },
      });
      await tx.notification.create({
        data: {
          userId,
          type: 'SUBSCRIPTION_EXPIRED_RETENTION_CHANGE',
          title: 'Subscription Expired',
          body: `Your audio retention has changed to the Free ${defaults.audioRetentionHours}-hour policy. Recordings older than ${defaults.audioRetentionHours} hours will be cleaned up after this notice; summaries and memories remain saved.`,
        },
      });
    }

    return tx.subscriptionEntitlement.update({
      where: { userId },
      data: {
        tier: effectiveTier,
        ...defaults,
        downgradeNoticeSentAt: effectiveTier === SubscriptionTier.FREE ? now : null,
      },
    });
  });

  return { subscription, entitlement: updatedEntitlement, downgraded: true };
}

export function createSubscriptionsRouter(
  prisma: PrismaClient,
  verifier: PlayBillingVerifier = new GooglePlayApiVerifier(),
  authMw = requireAuth
): Router {
  const router = Router();

  // Returns Free + full 20-combination (5 durations x 4 retention tiers) matrix with calculated prices
  router.get('/plans', (_req, res) => {
    const catalog = getFullSubscriptionCatalog();
    res.json({
      billingPlatform: 'GOOGLE_PLAY',
      serverVerificationConfigured: verifier.isConfigured(),
      ...catalog,
    });
  });

  // Dynamic amount calculator endpoint for any (duration x retention) combination
  router.get('/calculate', (req, res) => {
    const durationRaw = String(req.query.duration || 'MONTHLY').toUpperCase();
    const retentionRaw = String(req.query.retention || 'RETENTION_3_DAYS').toUpperCase();

    const duration = Object.values(BillingInterval).includes(durationRaw as BillingInterval)
      ? (durationRaw as BillingInterval)
      : BillingInterval.MONTHLY;

    const validRetentions: Array<Exclude<RecordingRetentionTier, 'RETENTION_1_DAY'>> = [
      'RETENTION_3_DAYS',
      'RETENTION_7_DAYS',
      'RETENTION_15_DAYS',
      'RETENTION_30_DAYS',
    ];
    const retention = validRetentions.includes(retentionRaw as Exclude<RecordingRetentionTier, 'RETENTION_1_DAY'>)
      ? (retentionRaw as Exclude<RecordingRetentionTier, 'RETENTION_1_DAY'>)
      : 'RETENTION_3_DAYS';

    res.json({ plan: calculateSubscriptionPlan(duration, retention) });
  });

  router.get('/status', authMw, async (req, res, next) => {
    try {
      const result = await syncSubscriptionExpiryAndEntitlement(prisma, req.user!.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/verify-google-play', authMw, validateBody(verifyPurchaseSchema), async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const { productId, purchaseToken, orderId } = req.body;
      const verified = await verifier.verifySubscription(productId, purchaseToken);
      const tokenHash = sha256(purchaseToken);
      const effectiveTier = resolveEffectiveTier(verified.tier, verified.status, verified.expiryTime);
      const defaults = getEntitlementDefaultsForTier(
        effectiveTier,
        effectiveTier === SubscriptionTier.PREMIUM ? verified.retentionHours : undefined
      );

      const result = await prisma.$transaction(async (tx) => {
        const subscription = await tx.subscription.upsert({
          where: { purchaseTokenHash: tokenHash },
          update: {
            tier: verified.tier,
            billingInterval: verified.billingInterval,
            retentionDays: verified.retentionDays,
            status: verified.status,
            googlePlayProductId: productId,
            orderId: verified.orderId ?? orderId ?? null,
            autoRenewing: verified.autoRenewing,
            currentPeriodEndAt: verified.expiryTime,
            gracePeriodEndAt: verified.gracePeriodEndAt,
            cancelledAt: verified.status === SubscriptionStatus.CANCELLED ? new Date() : null,
          },
          create: {
            userId,
            tier: verified.tier,
            billingInterval: verified.billingInterval,
            retentionDays: verified.retentionDays,
            status: verified.status,
            googlePlayProductId: productId,
            orderId: verified.orderId ?? orderId ?? null,
            purchaseTokenHash: tokenHash,
            autoRenewing: verified.autoRenewing,
            currentPeriodEndAt: verified.expiryTime,
            gracePeriodEndAt: verified.gracePeriodEndAt,
          },
        });

        const entitlement = await tx.subscriptionEntitlement.upsert({
          where: { userId },
          update: {
            tier: effectiveTier,
            ...defaults,
            validUntil: verified.expiryTime,
            downgradeNoticeSentAt: null,
          },
          create: {
            userId,
            tier: effectiveTier,
            ...defaults,
            validUntil: verified.expiryTime,
          },
        });

        if (effectiveTier === SubscriptionTier.PREMIUM) {
          const activeRecs = await tx.recordingSession.findMany({
            where: { userId, audioDeletedAt: null, deletedAt: null },
          });
          for (const rec of activeRecs) {
            const extendedExpiry = new Date(rec.startedAt.getTime() + defaults.audioRetentionHours * 3600_000);
            if (extendedExpiry > rec.audioExpiresAt) {
              await tx.recordingSession.update({ where: { id: rec.id }, data: { audioExpiresAt: extendedExpiry } });
              await tx.audioChunk.updateMany({ where: { recordingSessionId: rec.id, deletedAt: null }, data: { expiresAt: extendedExpiry } });
            }
          }
        }

        return { subscription, entitlement };
      });

      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/restore', authMw, validateBody(restorePurchasesSchema), async (req, res, next) => {
    try {
      const userId = req.user!.id;
      let latestEntitlement = null;
      for (const item of req.body.purchases) {
        const verified = await verifier.verifySubscription(item.productId, item.purchaseToken);
        const tokenHash = sha256(item.purchaseToken);
        const effectiveTier = resolveEffectiveTier(verified.tier, verified.status, verified.expiryTime);
        const defaults = getEntitlementDefaultsForTier(
          effectiveTier,
          effectiveTier === SubscriptionTier.PREMIUM ? verified.retentionHours : undefined
        );

        await prisma.subscription.upsert({
          where: { purchaseTokenHash: tokenHash },
          update: {
            tier: verified.tier,
            billingInterval: verified.billingInterval,
            retentionDays: verified.retentionDays,
            status: verified.status,
            currentPeriodEndAt: verified.expiryTime,
          },
          create: {
            userId,
            tier: verified.tier,
            billingInterval: verified.billingInterval,
            retentionDays: verified.retentionDays,
            status: verified.status,
            googlePlayProductId: item.productId,
            purchaseTokenHash: tokenHash,
            autoRenewing: verified.autoRenewing,
            currentPeriodEndAt: verified.expiryTime,
          },
        });

        latestEntitlement = await prisma.subscriptionEntitlement.upsert({
          where: { userId },
          update: { tier: effectiveTier, ...defaults, validUntil: verified.expiryTime },
          create: { userId, tier: effectiveTier, ...defaults, validUntil: verified.expiryTime },
        });
      }
      res.json({ restored: true, entitlement: latestEntitlement });
    } catch (err) {
      next(err);
    }
  });

  // Google Play Real-Time Developer Notification (RTDN) Pub/Sub push webhook for renewals, cancellations, grace periods & expirations
  router.post('/rtdn', async (req, res, next) => {
    try {
      const encoded = req.body?.message?.data;
      if (typeof encoded !== 'string' || encoded.length === 0) {
        return res.status(200).json({ ignored: true });
      }
      const decoded = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as {
        subscriptionNotification?: { purchaseToken?: string; subscriptionId?: string };
      };
      const purchaseToken = decoded.subscriptionNotification?.purchaseToken;
      const productId = decoded.subscriptionNotification?.subscriptionId;
      if (!purchaseToken || !productId || !verifier.isConfigured()) {
        return res.status(200).json({ acknowledged: true, verified: false });
      }

      const tokenHash = sha256(purchaseToken);
      const existingSub = await prisma.subscription.findUnique({ where: { purchaseTokenHash: tokenHash } });
      if (!existingSub) {
        return res.status(200).json({ acknowledged: true, matchedUser: false });
      }

      const verified = await verifier.verifySubscription(productId, purchaseToken);
      const effectiveTier = resolveEffectiveTier(verified.tier, verified.status, verified.expiryTime);
      const defaults = getEntitlementDefaultsForTier(
        effectiveTier,
        effectiveTier === SubscriptionTier.PREMIUM ? verified.retentionHours : undefined
      );

      await prisma.$transaction([
        prisma.subscription.update({
          where: { id: existingSub.id },
          data: {
            status: verified.status,
            autoRenewing: verified.autoRenewing,
            currentPeriodEndAt: verified.expiryTime,
            gracePeriodEndAt: verified.gracePeriodEndAt,
            cancelledAt: verified.status === SubscriptionStatus.CANCELLED ? new Date() : existingSub.cancelledAt,
          },
        }),
        prisma.subscriptionEntitlement.upsert({
          where: { userId: existingSub.userId },
          update: { tier: effectiveTier, ...defaults, validUntil: verified.expiryTime },
          create: { userId: existingSub.userId, tier: effectiveTier, ...defaults, validUntil: verified.expiryTime },
        }),
      ]);

      res.status(200).json({ acknowledged: true, verified: true, status: verified.status });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
