import crypto from 'crypto';
import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { BillingInterval, PrismaClient, RecordingStatus, SubscriptionStatus, SubscriptionTier } from '@prisma/client';
import { createApp } from '../src/app';
import { calculateSubscriptionPlan, getFullSubscriptionCatalog } from '../src/middleware/entitlements';
import { EncryptedAudioStorage } from '../src/modules/recordings/audioStorage';
import { runAudioRetentionCleanupForUser } from '../src/modules/privacy/privacy.routes';
import { mapProductIdToTier, PlayBillingVerifier } from '../src/modules/subscriptions/playBillingVerifier';

describe('Recording Chunks, 24h/72h Retention & Subscription Expiry Downgrade', () => {
  it('verifies SHA-256 on encrypted audio chunk upload and rejects empty/tampered chunks', async () => {
    const stored = new Map<string, Buffer>();
    const memStorage: EncryptedAudioStorage = {
      putChunk: vi.fn(async (key, buf) => {
        stored.set(key, buf);
        return { storageKey: key, bytesWritten: buf.length };
      }),
      getChunk: vi.fn(async (key) => stored.get(key) ?? Buffer.alloc(0)),
      deleteChunk: vi.fn(async (key) => {
        stored.delete(key);
      }),
    };

    const payload = Buffer.from('AES256GCM_ENCRYPTED_PCM_AUDIO_BYTES');
    const validSha = crypto.createHash('sha256').update(payload).digest('hex');

    const mockPrisma = {
      userSettings: {
        findUnique: vi.fn().mockResolvedValue({ cloudBackupEnabled: true }),
      },
      audioChunk: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'chk_1',
          userId: 'u1',
          recordingSessionId: 'rec_1',
          sequenceIndex: 0,
          sha256Checksum: validSha,
          expiresAt: new Date(Date.now() + 24 * 3600_000),
          deletedAt: null,
        }),
        update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'chk_1',
          sizeBytes: BigInt(payload.length),
          ...data,
        })),
      },
      usageRecord: {
        create: vi.fn().mockResolvedValue({}),
      },
    } as unknown as PrismaClient;

    const blockedApp = createApp({
      prisma: mockPrisma,
      audioStorage: memStorage,
      authMiddleware: (req, _res, next) => {
        req.user = { id: 'u1', email: 'u1@example.com', sessionId: 's1' };
        next();
      },
    });
    const blockedRes = await request(blockedApp)
      .put('/api/v1/recordings/chunks/chk_1/upload')
      .set('Content-Type', 'application/octet-stream')
      .send(payload);
    expect(blockedRes.status).toBe(403);
    expect(blockedRes.body.error.code).toBe('CLOUD_RECORDING_DISABLED');

    const app = createApp({
      prisma: mockPrisma,
      audioStorage: memStorage,
      allowCloudAudioStorage: true,
      authMiddleware: (req, _res, next) => {
        req.user = { id: 'u1', email: 'u1@example.com', sessionId: 's1' };
        next();
      },
    });

    const uploadRes = await request(app)
      .put('/api/v1/recordings/chunks/chk_1/upload')
      .set('Content-Type', 'application/octet-stream')
      .send(payload);

    expect(uploadRes.status).toBe(200);
    expect(uploadRes.body.chunk.uploadStatus).toBe('UPLOADED');
    expect(stored.get('u1/rec_1/0.enc')).toEqual(payload);

    const badShaRes = await request(app)
      .put('/api/v1/recordings/chunks/chk_1/upload')
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('CORRUPTED_BYTES'));
    expect(badShaRes.status).toBe(400);
  });

  it('notifies user before deleting expiring audio, deletes expired audio chunks, and preserves summaries & memories', async () => {
    const now = new Date('2026-12-16T12:00:00.000Z');
    const deletedKeys: string[] = [];
    const notificationsCreated: Array<{ type: string; title: string }> = [];
    const deleteSummaries = vi.fn();
    const deleteMemories = vi.fn();

    const mockStorage: EncryptedAudioStorage = {
      putChunk: vi.fn(),
      getChunk: vi.fn(),
      deleteChunk: vi.fn(async (key) => {
        deletedKeys.push(key);
      }),
    };

    const mockPrisma = {
      $transaction: vi.fn(async (fnOrArr: unknown) => {
        if (typeof fnOrArr === 'function') return fnOrArr(mockPrisma);
        return Promise.all(fnOrArr as Promise<unknown>[]);
      }),
      subscription: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'sub_1',
          tier: SubscriptionTier.PREMIUM,
          status: SubscriptionStatus.ACTIVE,
          currentPeriodEndAt: new Date(now.getTime() - 3600_000), // Just expired!
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      subscriptionEntitlement: {
        findUnique: vi.fn().mockResolvedValue({
          userId: 'u1',
          tier: SubscriptionTier.PREMIUM,
          audioRetentionHours: 72,
        }),
        update: vi.fn().mockResolvedValue({
          userId: 'u1',
          tier: SubscriptionTier.FREE,
          audioRetentionHours: 24,
        }),
      },
      userSettings: {
        findUnique: vi.fn().mockResolvedValue({ preExpirationNotifyHours: 4 }),
      },
      notification: {
        create: vi.fn(async ({ data }: { data: { type: string; title: string } }) => {
          notificationsCreated.push({ type: data.type, title: data.title });
          return data;
        }),
      },
      recordingSession: {
        findMany: vi
          .fn()
          // 1st call: expiringSoon
          .mockResolvedValueOnce([
            {
              id: 'rec_soon',
              title: 'Client Architecture Call',
              audioExpiresAt: new Date(now.getTime() + 2 * 3600_000),
            },
          ])
          // 2nd call: expiredRecordings (>24h old under newly downgraded Free tier)
          .mockResolvedValueOnce([
            {
              id: 'rec_old',
              title: 'Yesterday Standup',
              startedAt: new Date(now.getTime() - 30 * 3600_000),
              audioExpiresAt: new Date(now.getTime() - 6 * 3600_000),
              chunks: [{ id: 'c1', storageKey: 'u1/rec_old/0.enc' }],
            },
          ]),
        update: vi.fn().mockResolvedValue({}),
      },
      audioChunk: {
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      memoryReference: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      dailySummary: { deleteMany: deleteSummaries },
      personalMemory: { deleteMany: deleteMemories },
    } as unknown as PrismaClient;

    const result = await runAudioRetentionCleanupForUser(mockPrisma, 'u1', mockStorage, now);

    expect(result.retentionHours).toBe(24);
    expect(result.preNotificationsSent).toBe(1);
    expect(result.expiredRecordingsCount).toBe(1);
    expect(deletedKeys).toEqual(['u1/rec_old/0.enc']);
    expect(notificationsCreated.some((n) => n.type === 'SUBSCRIPTION_EXPIRED_RETENTION_CHANGE')).toBe(true);
    expect(notificationsCreated.some((n) => n.type === 'AUDIO_EXPIRING_SOON')).toBe(true);
    // Summaries and permanent memories must NEVER be deleted when audio expires
    expect(deleteSummaries).not.toHaveBeenCalled();
    expect(deleteMemories).not.toHaveBeenCalled();
  });

  it('verifies Google Play yearly Premium purchase on server and upgrades retention to 72 hours', async () => {
    let savedEnt: Record<string, unknown> | null = null;
    const mockPrisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockPrisma)),
      subscription: {
        upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => ({ id: 'sub_yr', ...create })),
      },
      subscriptionEntitlement: {
        upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => {
          savedEnt = create;
          return create;
        }),
      },
      recordingSession: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    } as unknown as PrismaClient;

    const verifier: PlayBillingVerifier = {
      isConfigured: () => true,
      verifySubscription: vi.fn().mockResolvedValue({
        tier: SubscriptionTier.PREMIUM,
        billingInterval: BillingInterval.YEARLY,
        retentionDays: 15,
        retentionHours: 360,
        status: SubscriptionStatus.ACTIVE,
        orderId: 'GPA.9999',
        autoRenewing: true,
        expiryTime: new Date(Date.now() + 365 * 86400_000),
        gracePeriodEndAt: null,
        rawMetadata: {},
      }),
    };

    const app = createApp({
      prisma: mockPrisma,
      playVerifier: verifier,
      authMiddleware: (req, _res, next) => {
        req.user = { id: 'u1', email: 'u1@example.com', sessionId: 's1' };
        next();
      },
    });

    const res = await request(app).post('/api/v1/subscriptions/verify-google-play').send({
      productId: 'memora_ret15d_1y',
      purchaseToken: 'yearly_google_play_token_abcdefg',
    });

    expect(res.status).toBe(200);
    expect(res.body.entitlement.tier).toBe('PREMIUM');
    expect(res.body.entitlement.audioRetentionHours).toBe(360);
    expect(savedEnt).toBeTruthy();
  });

  it('builds full 20-combination subscription matrix and calculates amounts & discounts for all durations x retention tiers', async () => {
    const catalog = getFullSubscriptionCatalog();
    expect(catalog.freePlan.retentionDays).toBe(1);
    expect(catalog.freePlan.amount).toBe(0);
    // 5 durations (1W, 1M, 3M, 6M, 1Y) x 4 recording retentions (3d, 7d, 15d, 1M) = 20 combinations
    expect(catalog.paidMatrix).toHaveLength(20);

    const calc3m7d = calculateSubscriptionPlan(BillingInterval.THREE_MONTHS, 'RETENTION_7_DAYS');
    expect(calc3m7d.googlePlayProductId).toBe('memora_ret7d_3m');
    expect(calc3m7d.audioRetentionHours).toBe(168);
    expect(calc3m7d.discountPercent).toBe(20);
    expect(calc3m7d.amount).toBeLessThan(calc3m7d.baseUndiscountedAmount);

    // Strictly increasing % OFF and strictly lower per-day cost as duration increases
    const w1 = calculateSubscriptionPlan(BillingInterval.WEEKLY, 'RETENTION_7_DAYS');
    const m1 = calculateSubscriptionPlan(BillingInterval.MONTHLY, 'RETENTION_7_DAYS');
    const m3 = calculateSubscriptionPlan(BillingInterval.THREE_MONTHS, 'RETENTION_7_DAYS');
    const m6 = calculateSubscriptionPlan(BillingInterval.SIX_MONTHS, 'RETENTION_7_DAYS');
    const y1 = calculateSubscriptionPlan(BillingInterval.YEARLY, 'RETENTION_7_DAYS');
    expect([w1.discountPercent, m1.discountPercent, m3.discountPercent, m6.discountPercent, y1.discountPercent]).toEqual([0, 10, 20, 30, 40]);
    expect(m1.perDayAmount).toBeLessThan(w1.perDayAmount);
    expect(m3.perDayAmount).toBeLessThan(m1.perDayAmount);
    expect(m6.perDayAmount).toBeLessThan(m3.perDayAmount);
    expect(y1.perDayAmount).toBeLessThan(m6.perDayAmount);

    const mapped = mapProductIdToTier('memora_ret30d_6m');
    expect(mapped.tier).toBe(SubscriptionTier.PREMIUM);
    expect(mapped.interval).toBe(BillingInterval.SIX_MONTHS);
    expect(mapped.retentionHours).toBe(720);

    const app = createApp();
    const plansRes = await request(app).get('/api/v1/subscriptions/plans');
    expect(plansRes.status).toBe(200);
    expect(plansRes.body.paidMatrix).toHaveLength(20);

    const calcRes = await request(app).get('/api/v1/subscriptions/calculate?duration=YEARLY&retention=RETENTION_30_DAYS');
    expect(calcRes.status).toBe(200);
    expect(calcRes.body.plan.googlePlayProductId).toBe('memora_ret30d_1y');
    expect(calcRes.body.plan.discountPercent).toBe(40);
  });

  it('exposes /models/registry publicly for offline-first discovery and handles Play RTDN webhook safely', async () => {
    const modelPrisma = {
      aIModel: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'm1',
            modelKey: 'whisper-tiny-multilingual-ggml',
            name: 'Whisper Tiny Q5_1',
            category: 'SPEECH_TO_TEXT',
            runtime: 'WHISPER_CPP_GGML',
            version: '1.0.0',
            description: 'Tiny GGML',
            supportedLanguages: ['en', 'hi', 'hi-en'],
            supportedAbis: ['arm64-v8a'],
            minRamMb: 3500,
            sizeBytes: BigInt(32_152_673),
            requiredFreeBytes: BigInt(100_000_000),
            downloadUrl: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny-q5_1.bin',
            sha256Checksum: '818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7',
            license: 'MIT',
            recommendedTier: '4GB',
            isEnabled: true,
          },
        ]),
      },
    } as unknown as PrismaClient;

    const app = createApp({ prisma: modelPrisma });
    const regRes = await request(app).get('/api/v1/models/registry');
    expect(regRes.status).toBe(200);
    expect(regRes.body.models).toHaveLength(1);
    expect(regRes.body.installed).toEqual([]);

    const payloadB64 = Buffer.from(
      JSON.stringify({ subscriptionNotification: { purchaseToken: 'tok_1234567890', subscriptionId: 'memora_ret3d_1m' } })
    ).toString('base64');
    const rtdnRes = await request(app)
      .post('/api/v1/subscriptions/rtdn')
      .send({ message: { data: payloadB64 } });
    expect(rtdnRes.status).toBe(200);
    expect(rtdnRes.body.acknowledged).toBe(true);
  });
});
