import { Router } from 'express';
import { PrismaClient, SubscriptionTier } from '@prisma/client';
import { z } from 'zod';
import { env } from '../../config/env';
import {
  generateOpaqueToken,
  hashPassword,
  sha256,
  signAccessToken,
  verifyPassword,
} from '../../lib/crypto';
import { AppError } from '../../lib/errors';
import { requireAuth } from '../../middleware/auth';
import { getEntitlementDefaultsForTier } from '../../middleware/entitlements';
import { authRateLimiter } from '../../middleware/rateLimit';
import { validateBody } from '../../middleware/validate';

const registerSchema = z.object({
  email: z.string().email().max(255).transform((v) => v.toLowerCase().trim()),
  password: z.string().min(8).max(128),
  displayName: z.string().min(1).max(100).trim(),
  timezone: z.string().max(64).optional().default('Asia/Kolkata'),
  deviceUuid: z.string().min(4).max(128).optional().default('default-device'),
  deviceName: z.string().min(1).max(128).optional().default('Android Device'),
});

const loginSchema = z.object({
  email: z.string().email().transform((v) => v.toLowerCase().trim()),
  password: z.string().min(1),
  deviceUuid: z.string().min(4).max(128).optional().default('default-device'),
  deviceName: z.string().min(1).max(128).optional().default('Android Device'),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(16),
});

export function createAuthRouter(prisma: PrismaClient, authMw = requireAuth): Router {
  const router = Router();

  router.post('/register', authRateLimiter, validateBody(registerSchema), async (req, res, next) => {
    try {
      const { email, password, displayName, timezone, deviceUuid, deviceName } = req.body;
      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing) {
        return next(new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists.'));
      }

      const passwordHash = await hashPassword(password);
      const refreshToken = generateOpaqueToken();
      const refreshTokenHash = sha256(refreshToken);
      const refreshExpiresAt = new Date(Date.now() + env.JWT_REFRESH_EXPIRES_DAYS * 86400_000);
      const freeDefaults = getEntitlementDefaultsForTier(SubscriptionTier.FREE);

      const result = await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: { email, passwordHash, displayName, timezone },
        });
        await tx.userSettings.create({ data: { userId: user.id } });
        await tx.subscriptionEntitlement.create({
          data: {
            userId: user.id,
            tier: SubscriptionTier.FREE,
            ...freeDefaults,
          },
        });
        const session = await tx.deviceSession.create({
          data: {
            userId: user.id,
            deviceUuid,
            deviceName,
            refreshTokenHash,
            expiresAt: refreshExpiresAt,
          },
        });
        return { user, session };
      });

      const accessToken = signAccessToken({
        sub: result.user.id,
        email: result.user.email,
        sessionId: result.session.id,
      });

      res.status(201).json({
        user: {
          id: result.user.id,
          email: result.user.email,
          displayName: result.user.displayName,
          timezone: result.user.timezone,
        },
        tokens: {
          accessToken,
          refreshToken,
          expiresIn: env.JWT_ACCESS_EXPIRES_IN,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', authRateLimiter, validateBody(loginSchema), async (req, res, next) => {
    try {
      const { email, password, deviceUuid, deviceName } = req.body;
      const user = await prisma.user.findUnique({ where: { email } });
      if (!user || !user.isActive || user.deletedAt) {
        return next(new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.'));
      }

      const valid = await verifyPassword(password, user.passwordHash);
      if (!valid) {
        return next(new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.'));
      }

      const refreshToken = generateOpaqueToken();
      const refreshTokenHash = sha256(refreshToken);
      const refreshExpiresAt = new Date(Date.now() + env.JWT_REFRESH_EXPIRES_DAYS * 86400_000);

      const session = await prisma.deviceSession.create({
        data: {
          userId: user.id,
          deviceUuid,
          deviceName,
          refreshTokenHash,
          expiresAt: refreshExpiresAt,
        },
      });

      const accessToken = signAccessToken({
        sub: user.id,
        email: user.email,
        sessionId: session.id,
      });

      res.json({
        user: {
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          timezone: user.timezone,
        },
        tokens: {
          accessToken,
          refreshToken,
          expiresIn: env.JWT_ACCESS_EXPIRES_IN,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/refresh', authRateLimiter, validateBody(refreshSchema), async (req, res, next) => {
    try {
      const incomingHash = sha256(req.body.refreshToken);
      const session = await prisma.deviceSession.findUnique({
        where: { refreshTokenHash: incomingHash },
        include: { user: true },
      });

      if (!session || session.revokedAt || session.expiresAt <= new Date() || !session.user.isActive || session.user.deletedAt) {
        return next(new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired.'));
      }

      const nextRefreshToken = generateOpaqueToken();
      const nextRefreshHash = sha256(nextRefreshToken);
      const nextExpiresAt = new Date(Date.now() + env.JWT_REFRESH_EXPIRES_DAYS * 86400_000);

      await prisma.deviceSession.update({
        where: { id: session.id },
        data: { refreshTokenHash: nextRefreshHash, expiresAt: nextExpiresAt },
      });

      const accessToken = signAccessToken({
        sub: session.user.id,
        email: session.user.email,
        sessionId: session.id,
      });

      res.json({
        tokens: {
          accessToken,
          refreshToken: nextRefreshToken,
          expiresIn: env.JWT_ACCESS_EXPIRES_IN,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', authMw, async (req, res, next) => {
    try {
      await prisma.deviceSession.update({
        where: { id: req.user!.sessionId },
        data: { revokedAt: new Date() },
      });
      res.json({ loggedOut: true });
    } catch (err) {
      next(err);
    }
  });

  router.get('/sessions', authMw, async (req, res, next) => {
    try {
      const sessions = await prisma.deviceSession.findMany({
        where: { userId: req.user!.id, revokedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      });
      res.json({
        sessions: sessions.map((s) => ({
          id: s.id,
          deviceUuid: s.deviceUuid,
          deviceName: s.deviceName,
          createdAt: s.createdAt,
          expiresAt: s.expiresAt,
          isCurrent: s.id === req.user!.sessionId,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
