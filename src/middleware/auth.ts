import { NextFunction, Request, RequestHandler, Response } from 'express';
import { verifyAccessToken } from '../lib/crypto';
import { AppError } from '../lib/errors';
import { prisma } from '../lib/prisma';

export interface AuthenticatedUser {
  id: string;
  email: string;
  sessionId: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

export interface AuthMiddlewareDeps {
  findActiveSession?: (sessionId: string, userId: string) => Promise<{ id: string } | null>;
}

export function createAuthMiddleware(deps: AuthMiddlewareDeps = {}): RequestHandler {
  const findActiveSession =
    deps.findActiveSession ??
    (async (sessionId: string, userId: string) => {
      return prisma.deviceSession.findFirst({
        where: {
          id: sessionId,
          userId,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        select: { id: true },
      });
    });

  return async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      const header = req.headers.authorization;
      if (!header || !header.startsWith('Bearer ')) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Missing or malformed Bearer token.'));
      }
      const token = header.slice('Bearer '.length).trim();
      const payload = verifyAccessToken(token);

      const session = await findActiveSession(payload.sessionId, payload.sub);
      if (!session) {
        return next(new AppError(401, 'SESSION_REVOKED', 'Your session has expired or been revoked.'));
      }

      req.user = {
        id: payload.sub,
        email: payload.email,
        sessionId: payload.sessionId,
      };
      next();
    } catch {
      next(new AppError(401, 'INVALID_TOKEN', 'Invalid or expired access token.'));
    }
  };
}

export const requireAuth: RequestHandler = createAuthMiddleware();
