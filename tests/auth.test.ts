import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../src/app';
import { hashPassword, signAccessToken, verifyPassword } from '../src/lib/crypto';
import { createAuthMiddleware } from '../src/middleware/auth';

function createMockPrisma() {
  const users = new Map<string, Record<string, unknown>>();
  const sessions = new Map<string, Record<string, unknown>>();
  const settingsMap = new Map<string, Record<string, unknown>>();
  const entitlements = new Map<string, Record<string, unknown>>();

  const mock = {
    $transaction: vi.fn(async (fnOrArray: unknown) => {
      if (typeof fnOrArray === 'function') return fnOrArray(mock);
      return Promise.all(fnOrArray as Promise<unknown>[]);
    }),
    user: {
      findUnique: vi.fn(async ({ where }: { where: { email?: string; id?: string } }) => {
        for (const u of users.values()) {
          if ((where.email && u.email === where.email) || (where.id && u.id === where.id)) {
            return {
              ...u,
              settings: settingsMap.get(u.id as string),
              entitlement: entitlements.get(u.id as string),
            };
          }
        }
        return null;
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const id = `usr_${users.size + 1}`;
        const record = { id, ...data, isActive: true, deletedAt: null, createdAt: new Date(), updatedAt: new Date() };
        users.set(id, record);
        return record;
      }),
    },
    userSettings: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const record = { microphoneConsentGranted: false, chunkDurationMinutes: 10, ...data };
        settingsMap.set(data.userId as string, record);
        return record;
      }),
    },
    subscriptionEntitlement: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        entitlements.set(data.userId as string, data);
        return data;
      }),
    },
    deviceSession: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const id = `sess_${sessions.size + 1}`;
        const record = { id, revokedAt: null, ...data, createdAt: new Date() };
        sessions.set(id, record);
        return record;
      }),
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) => {
        const s = sessions.get(where.id);
        if (!s || s.userId !== where.userId || s.revokedAt) return null;
        return s;
      }),
      findUnique: vi.fn(async ({ where }: { where: { refreshTokenHash: string } }) => {
        for (const s of sessions.values()) {
          if (s.refreshTokenHash === where.refreshTokenHash) {
            return { ...s, user: users.get(s.userId as string) };
          }
        }
        return null;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const prev = sessions.get(where.id);
        const next = { ...prev, ...data };
        sessions.set(where.id, next);
        return next;
      }),
    },
  };

  return { mock: mock as unknown as PrismaClient };
}

describe('Auth, Refresh Token Rotation & Configurable Retention Config', () => {
  it('hashes and verifies passwords safely', async () => {
    const hash = await hashPassword('VoiceMemoryPass99!');
    expect(await verifyPassword('VoiceMemoryPass99!', hash)).toBe(true);
    expect(await verifyPassword('WrongPass', hash)).toBe(false);
  });

  it('registers user with default 24h free entitlement, rotates refresh tokens, and revokes on logout', async () => {
    const { mock } = createMockPrisma();
    const app = createApp({ prisma: mock });

    const reg = await request(app).post('/api/v1/auth/register').send({
      email: 'user@example.com',
      password: 'Password123!',
      displayName: 'Aarav',
    });
    expect(reg.status).toBe(201);
    expect(reg.body.tokens.accessToken).toBeTruthy();

    const me = await request(app)
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${reg.body.tokens.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.entitlement.audioRetentionHours).toBe(24);
    expect(me.body.entitlement.tier).toBe('FREE');

    const refreshed = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: reg.body.tokens.refreshToken });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.tokens.refreshToken).not.toBe(reg.body.tokens.refreshToken);

    const logout = await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${refreshed.body.tokens.accessToken}`);
    expect(logout.status).toBe(200);

    const afterLogout = await request(app)
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${refreshed.body.tokens.accessToken}`);
    expect(afterLogout.status).toBe(401);
  });

  it('rejects tampered JWTs and exposes configurable retention policy on /users/config', async () => {
    const mw = createAuthMiddleware({ findActiveSession: async () => ({ id: 's1' }) });
    const app = createApp({ authMiddleware: mw });
    const tok = signAccessToken({ sub: 'u1', email: 'u1@example.com', sessionId: 's1' });

    const bad = await request(app)
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${tok.slice(0, -3)}abc`);
    expect(bad.status).toBe(401);

    const cfg = await request(app).get('/api/v1/users/config');
    expect(cfg.status).toBe(200);
    expect(cfg.body.retentionPolicy.freeAudioRetentionHours).toBe(24);
    expect(cfg.body.retentionPolicy.premiumAudioRetentionHours).toBe(72);
  });
});
