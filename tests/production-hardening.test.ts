import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../src/app';
import { AppEnv, assertProductionEnvReady, env } from '../src/config/env';
import { S3CompatibleEncryptedAudioStorage } from '../src/modules/recordings/audioStorage';

describe('Production Readiness: Env Guards, S3 SigV4 Storage & Readiness Probe', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects insecure defaults in production and accepts hardened production configuration', () => {
    const badProd: AppEnv = {
      ...env,
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: 'auvio-dev-access-secret-please-override-in-prod',
      JWT_REFRESH_SECRET: 'auvio-dev-refresh-secret-please-override-in-prod',
      DATABASE_URL: 'postgresql://auvio:auvio_dev_password@localhost:5432/auvio',
    };
    expect(() => assertProductionEnvReady(badProd)).toThrow(/Production environment validation failed/);

    const goodProd: AppEnv = {
      ...env,
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: '9a3f7d2b8c1e4f6a0b9c8d7e6f5a4b3c2d1e0f9a8b7c',
      JWT_REFRESH_SECRET: '1f2e3d4c5b6a79887766554433221100ffeeddccbbaa',
      DATABASE_URL: 'postgresql://memora_prod:strongpass@db.neon.tech:5432/memora?sslmode=require',
      AUDIO_STORAGE_DRIVER: 'S3_COMPATIBLE',
      S3_ENDPOINT: 'https://r2.example.cloudflarestorage.com',
      S3_BUCKET: 'memora-audio-prod',
      S3_ACCESS_KEY: 'AKIAEXAMPLE123456',
      S3_SECRET_KEY: 'SecretKeyExample1234567890',
    };
    expect(() => assertProductionEnvReady(goodProd)).not.toThrow();
  });

  it('signs AWS Signature V4 requests cleanly for S3_COMPATIBLE put/get/delete audio chunks', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    const sampleBytes = Buffer.from('ENCRYPTED_AES256_AAC_CHUNK');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          method: init?.method ?? 'GET',
          headers: (init?.headers as Record<string, string>) ?? {},
        });
        return new Response(new Uint8Array(sampleBytes), { status: 200 });
      })
    );

    const s3 = new S3CompatibleEncryptedAudioStorage({
      endpoint: 'https://s3.us-east-1.amazonaws.com',
      region: 'us-east-1',
      bucket: 'memora-prod-audio',
      accessKey: 'TEST_KEY',
      secretKey: 'TEST_SECRET',
      forcePathStyle: true,
    });

    const putRes = await s3.putChunk('user_1/rec_1/0.enc', sampleBytes);
    expect(putRes.bytesWritten).toBe(sampleBytes.length);

    const downloaded = await s3.getChunk('user_1/rec_1/0.enc');
    expect(downloaded).toEqual(sampleBytes);

    await s3.deleteChunk('user_1/rec_1/0.enc');

    expect(calls.map((c) => c.method)).toEqual(['PUT', 'GET', 'DELETE']);
    expect(calls[0].url).toBe('https://s3.us-east-1.amazonaws.com/memora-prod-audio/user_1/rec_1/0.enc');
    expect(calls[0].headers.Authorization).toContain('AWS4-HMAC-SHA256 Credential=TEST_KEY/');
    expect(calls[0].headers.Authorization).toContain('SignedHeaders=host;x-amz-content-sha256;x-amz-date');
  });

  it('exposes /ready database readiness probe returning 200 when connected and 503 when DB fails', async () => {
    const okPrisma = {
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ '?column?': 1 }]),
    } as unknown as PrismaClient;
    const okRes = await request(createApp({ prisma: okPrisma })).get('/ready');
    expect(okRes.status).toBe(200);
    expect(okRes.body.database).toBe('connected');

    const failPrisma = {
      $queryRawUnsafe: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    } as unknown as PrismaClient;
    const failRes = await request(createApp({ prisma: failPrisma })).get('/ready');
    expect(failRes.status).toBe(503);
    expect(failRes.body.database).toBe('disconnected');
  });
});
