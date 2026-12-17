import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  BRAND_NAME: z.string().min(1).default('MEMORA'),
  BRAND_TAGLINE: z.string().min(1).default('Your World. In Memory.'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),
  CORS_ORIGIN: z.string().default('*'),
  DATABASE_URL: z.string().default('postgresql://auvio:auvio_dev_password@localhost:5432/auvio?schema=public'),
  DIRECT_URL: z.string().optional().default('postgresql://auvio:auvio_dev_password@localhost:5432/auvio?schema=public'),
  ALLOW_LOCALHOST_DB_IN_PROD: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  JWT_ACCESS_SECRET: z.string().min(16).default('auvio-dev-access-secret-please-override-in-prod'),
  JWT_REFRESH_SECRET: z.string().min(16).default('auvio-dev-refresh-secret-please-override-in-prod'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_DAYS: z.coerce.number().int().positive().default(30),
  RETENTION_SWEEP_INTERVAL_MINUTES: z.coerce.number().int().min(1).max(1440).default(30),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),

  // Cloud Data Policy: recordings stay strictly local on device; cloud stores per-day Daily Summaries only unless explicitly overridden
  ALLOW_CLOUD_AUDIO_STORAGE: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),

  // Encrypted Audio Storage (only active if ALLOW_CLOUD_AUDIO_STORAGE=true)
  AUDIO_STORAGE_DRIVER: z.enum(['LOCAL_DISK', 'S3_COMPATIBLE']).default('LOCAL_DISK'),
  AUDIO_STORAGE_LOCAL_DIR: z.string().default('./storage/encrypted-audio'),
  S3_ENDPOINT: z.string().optional().default(''),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().optional().default(''),
  S3_ACCESS_KEY: z.string().optional().default(''),
  S3_SECRET_KEY: z.string().optional().default(''),
  S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),

  // Configurable Subscription Retention, Pricing & Quotas
  SUBSCRIPTION_CURRENCY: z.string().min(3).max(6).default('INR'),
  RETENTION_3D_MONTHLY_PRICE: z.coerce.number().nonnegative().default(199),
  RETENTION_7D_MONTHLY_PRICE: z.coerce.number().nonnegative().default(349),
  RETENTION_15D_MONTHLY_PRICE: z.coerce.number().nonnegative().default(549),
  RETENTION_30D_MONTHLY_PRICE: z.coerce.number().nonnegative().default(899),
  FREE_RETENTION_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  PREMIUM_RETENTION_HOURS: z.coerce.number().int().min(1).max(720).default(72),
  FREE_DAILY_ASK_AI_LIMIT: z.coerce.number().int().nonnegative().default(10),
  PREMIUM_DAILY_ASK_AI_LIMIT: z.coerce.number().int().nonnegative().default(200),
  FREE_SEARCH_DAYS_LIMIT: z.coerce.number().int().positive().default(1),
  PREMIUM_SEARCH_DAYS_LIMIT: z.coerce.number().int().positive().default(90),

  // Optional Opt-in Cloud AI
  AI_DEFAULT_PROVIDER: z.enum(['gemini', 'openai']).default('gemini'),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_DEFAULT_MODEL: z.string().default('gemini-2.5-flash'),
  OPENAI_API_KEY: z.string().optional().default(''),
  OPENAI_BASE_URL: z.string().default('https://api.openai.com/v1'),
  OPENAI_DEFAULT_MODEL: z.string().default('gpt-4o-mini'),

  // Google Play Billing
  GOOGLE_PLAY_PACKAGE_NAME: z.string().default('com.auvio.app'),
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: z.string().optional().default(''),
  GOOGLE_PLAY_SERVICE_ACCOUNT_PATH: z.string().optional().default(''),
  PREMIUM_MONTHLY_PRODUCT_ID: z.string().default('memora_premium_monthly'),
  PREMIUM_YEARLY_PRODUCT_ID: z.string().default('memora_premium_yearly'),
});

export type AppEnv = z.infer<typeof envSchema>;
export const env: AppEnv = envSchema.parse(process.env);

/**
 * Fails fast on boot when running in NODE_ENV=production with insecure defaults or missing storage configuration.
 */
export function assertProductionEnvReady(cfg: AppEnv = env): void {
  if (cfg.NODE_ENV !== 'production') return;

  const issues: string[] = [];
  if (cfg.JWT_ACCESS_SECRET.length < 32 || cfg.JWT_ACCESS_SECRET.includes('dev-access-secret') || cfg.JWT_ACCESS_SECRET.includes('change-me')) {
    issues.push('JWT_ACCESS_SECRET must be a random string of at least 32 characters in production.');
  }
  if (cfg.JWT_REFRESH_SECRET.length < 32 || cfg.JWT_REFRESH_SECRET.includes('dev-refresh-secret') || cfg.JWT_REFRESH_SECRET.includes('change-me')) {
    issues.push('JWT_REFRESH_SECRET must be a random string of at least 32 characters in production.');
  }
  if (cfg.JWT_ACCESS_SECRET === cfg.JWT_REFRESH_SECRET) {
    issues.push('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be distinct.');
  }
  if (cfg.DATABASE_URL.includes('auvio_dev_password')) {
    issues.push('DATABASE_URL must not use development password in production.');
  }
  if (!cfg.ALLOW_LOCALHOST_DB_IN_PROD && cfg.DATABASE_URL.includes('localhost')) {
    issues.push('DATABASE_URL points to localhost in production (set ALLOW_LOCALHOST_DB_IN_PROD=true if intentional).');
  }
  if (cfg.ALLOW_CLOUD_AUDIO_STORAGE && cfg.AUDIO_STORAGE_DRIVER === 'S3_COMPATIBLE') {
    if (!cfg.S3_ENDPOINT || !cfg.S3_BUCKET || !cfg.S3_ACCESS_KEY || !cfg.S3_SECRET_KEY) {
      issues.push('S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, and S3_SECRET_KEY are required when AUDIO_STORAGE_DRIVER=S3_COMPATIBLE.');
    }
  }
  if (issues.length > 0) {
    throw new Error(`Production environment validation failed:\n- ${issues.join('\n- ')}`);
  }
}
