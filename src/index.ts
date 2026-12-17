import { createApp } from './app';
import { assertProductionEnvReady, env } from './config/env';
import { logger } from './config/logger';
import { prisma } from './lib/prisma';
import { runGlobalRetentionSweep } from './modules/privacy/privacy.routes';
import { createAudioStorage } from './modules/recordings/audioStorage';

assertProductionEnvReady();

const audioStorage = createAudioStorage();
const app = createApp({ audioStorage });

const server = app.listen(env.PORT, () => {
  logger.info(
    {
      port: env.PORT,
      brand: env.BRAND_NAME,
      nodeEnv: env.NODE_ENV,
      storageDriver: env.AUDIO_STORAGE_DRIVER,
    },
    `${env.BRAND_NAME} backend API listening`
  );
});

const retentionIntervalMs = env.RETENTION_SWEEP_INTERVAL_MINUTES * 60 * 1000;
const timer = setInterval(async () => {
  try {
    const res = await runGlobalRetentionSweep(prisma, audioStorage);
    if (res.totalCleanedAudio > 0) {
      logger.info(res, 'Periodic server retention sweep completed');
    }
  } catch (err) {
    logger.warn({ err }, 'Periodic server retention sweep skipped (database may be offline)');
  }
}, retentionIntervalMs);
timer.unref();

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Graceful shutdown initiated');
  clearInterval(timer);

  const forceExitTimer = setTimeout(() => {
    logger.error('Forced shutdown after timeout');
    process.exit(1);
  }, env.SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  server.close(async (closeErr) => {
    if (closeErr) {
      logger.error({ closeErr }, 'Error closing HTTP server');
    }
    try {
      await prisma.$disconnect();
      logger.info('PostgreSQL connection closed cleanly');
    } catch (err) {
      logger.warn({ err }, 'Error disconnecting Prisma');
    }
    process.exit(closeErr ? 1 : 0);
  });
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
