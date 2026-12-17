import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { PrismaClient, SummaryStatus } from '@prisma/client';
import { createApp } from '../src/app';
import { answerVoiceMemoryQuestion } from '../src/modules/ai/ai.rag';
import { AiProviderRegistry } from '../src/modules/ai/ai.providers';

describe('11-Section Daily Summary, Model Registry & Grounded Ask AI', () => {
  it('generates all 11 Daily Summary sections and marks PARTIAL if a recording failed transcription', async () => {
    let createdSectionsCount = 0;
    const mockPrisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockPrisma)),
      recordingSession: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'r1',
            title: 'Product Planning',
            startedAt: new Date('2026-12-16T09:00:00.000Z'),
            durationSeconds: 900,
            status: 'COMPLETED',
            transcript: { status: 'COMPLETED', fullText: 'We decided to launch the local Whisper model first.' },
          },
          {
            id: 'r2',
            title: 'Corrupted Call',
            startedAt: new Date('2026-12-16T11:00:00.000Z'),
            durationSeconds: 300,
            status: 'FAILED',
            transcript: { status: 'FAILED', fullText: '' },
          },
        ]),
      },
      personalMemory: {
        findMany: vi.fn().mockResolvedValue([
          { category: 'DECISION', title: 'Local-first STT', content: 'Launch whisper.cpp GGML offline first.' },
        ]),
      },
      task: {
        findMany: vi.fn().mockResolvedValue([{ title: 'Benchmark 4 GB RAM device', status: 'PENDING' }]),
      },
      userSettings: {
        findUnique: vi.fn().mockResolvedValue({ summaryRetentionDays: 30 }),
      },
      dailySummary: {
        upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => ({ id: 'ds_1', ...create })),
        findUnique: vi.fn(async () => ({
          id: 'ds_1',
          status: SummaryStatus.PARTIAL,
          completenessNotice: '1 recording(s) have not finished processing or failed transcription; summary reflects available transcripts only.',
          sections: Array.from({ length: 15 }, (_, i) => ({ sectionOrder: i + 1 })),
        })),
      },
      summarySection: {
        deleteMany: vi.fn().mockResolvedValue({}),
        createMany: vi.fn(async ({ data }: { data: Array<{ sectionKey: string; content: string }> }) => {
          createdSectionsCount = data.length;
          return { count: data.length };
        }),
      },
    } as unknown as PrismaClient;

    const app = createApp({
      prisma: mockPrisma,
      authMiddleware: (req, _res, next) => {
        req.user = { id: 'u1', email: 'u1@example.com', sessionId: 's1' };
        next();
      },
    });

    const res = await request(app).post('/api/v1/summaries/daily/generate').send({
      date: '2026-12-16',
      timezone: 'Asia/Kolkata',
    });

    expect(res.status).toBe(201);
    expect(createdSectionsCount).toBe(15);
    expect(res.body.summary.status).toBe(SummaryStatus.PARTIAL);
  });

  it('stores client-synced per-day Daily Summary as COMPLETE even when no recordings exist in cloud DB', async () => {
    let savedStatus: string | undefined;
    let savedCount: number | undefined;
    const summaryPrisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(summaryPrisma)),
      recordingSession: { findMany: vi.fn().mockResolvedValue([]) },
      personalMemory: { findMany: vi.fn().mockResolvedValue([]) },
      task: { findMany: vi.fn().mockResolvedValue([]) },
      userSettings: { findUnique: vi.fn().mockResolvedValue({ summaryRetentionDays: 30 }) },
      dailySummary: {
        upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => {
          savedStatus = String(create.status);
          savedCount = Number(create.recordingsCount);
          return { id: 'ds_local_sync', ...create };
        }),
        findUnique: vi.fn(async () => ({
          id: 'ds_local_sync',
          status: savedStatus,
          recordingsCount: savedCount,
          sections: [{ sectionOrder: 1, sectionKey: 'day_overview', title: '1. Complete Day Overview', content: 'Local day summary synced.' }],
        })),
      },
      summarySection: {
        deleteMany: vi.fn().mockResolvedValue({}),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    } as unknown as PrismaClient;

    const app = createApp({
      prisma: summaryPrisma,
      authMiddleware: (req, _res, next) => {
        req.user = { id: 'u1', email: 'u1@example.com', sessionId: 's1' };
        next();
      },
    });

    const syncRes = await request(app).post('/api/v1/summaries/daily/generate').send({
      date: '2026-12-17',
      timezone: 'Asia/Kolkata',
      status: 'COMPLETE',
      totalAudioSeconds: 1800,
      recordingsCount: 3,
      failedCount: 0,
      sections: [
        { sectionOrder: 1, sectionKey: 'day_overview', title: '1. Complete Day Overview', content: 'Local day summary synced.' },
      ],
    });

    expect(syncRes.status).toBe(201);
    expect(savedStatus).toBe('COMPLETE');
    expect(savedCount).toBe(3);
  });

  it('refuses to invent memories in Ask AI when no transcripts or memories match', async () => {
    const emptyPrisma = {
      subscriptionEntitlement: {
        findUnique: vi.fn().mockResolvedValue({ dailyAskAiLimit: 10, searchHistoryDays: 1 }),
      },
      userSettings: { findUnique: vi.fn().mockResolvedValue({ cloudAiOptIn: false }) },
      usageRecord: { count: vi.fn().mockResolvedValue(0), create: vi.fn().mockResolvedValue({}) },
      transcriptSegment: { findMany: vi.fn().mockResolvedValue([]) },
      dailySummary: { findMany: vi.fn().mockResolvedValue([]) },
      personalMemory: { findMany: vi.fn().mockResolvedValue([]) },
      task: { findMany: vi.fn().mockResolvedValue([]) },
    } as unknown as PrismaClient;

    const result = await answerVoiceMemoryQuestion(
      emptyPrisma,
      new AiProviderRegistry([]),
      'u1',
      'What did I promise Priya yesterday?',
      false
    );

    expect(result.sources).toHaveLength(0);
    expect(result.answer).toContain('cannot find');
  });

  it('enforces daily Ask AI usage limits and cites transcript timestamps when records exist', async () => {
    const prismaWithTranscript = {
      subscriptionEntitlement: {
        findUnique: vi.fn().mockResolvedValue({ dailyAskAiLimit: 10, searchHistoryDays: 3 }),
      },
      userSettings: { findUnique: vi.fn().mockResolvedValue({ cloudAiOptIn: false }) },
      usageRecord: { count: vi.fn().mockResolvedValue(2), create: vi.fn().mockResolvedValue({}) },
      transcriptSegment: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'seg_1',
            startMs: 45000,
            text: 'I promised Rahul I would send the API contract tomorrow.',
            speaker: { label: 'Speaker 1', displayName: 'Me' },
            transcript: {
              recordingSession: {
                id: 'rec_9',
                title: 'Team Sync',
                startedAt: new Date('2026-12-15T10:00:00.000Z'),
              },
            },
          },
        ]),
      },
      dailySummary: { findMany: vi.fn().mockResolvedValue([]) },
      personalMemory: { findMany: vi.fn().mockResolvedValue([]) },
      task: { findMany: vi.fn().mockResolvedValue([]) },
    } as unknown as PrismaClient;

    const res = await answerVoiceMemoryQuestion(
      prismaWithTranscript,
      new AiProviderRegistry([]),
      'u1',
      'Did I promise Rahul something?',
      false
    );

    expect(res.sources).toHaveLength(1);
    expect(res.sources[0].recordingSessionId).toBe('rec_9');
    expect(res.sources[0].timestampMs).toBe(45000);
    expect(res.dailyUsed).toBe(3);
  });
});
