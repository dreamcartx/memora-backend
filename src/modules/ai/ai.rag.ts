import { PrismaClient } from '@prisma/client';
import { AppError } from '../../lib/errors';
import { AiProviderRegistry } from './ai.providers';

export interface GroundedSourceReference {
  id: string;
  sourceType: 'TRANSCRIPT_SEGMENT' | 'DAILY_SUMMARY' | 'PERSONAL_MEMORY' | 'TASK';
  recordingSessionId: string | null;
  title: string;
  snippet: string;
  timestampMs: number | null;
  date: string;
  origin: 'TRANSCRIPT' | 'SUMMARY' | 'MEMORY' | 'TASK';
  relevanceScore: number;
}

export interface AskAiResult {
  answer: string;
  mode: 'LOCAL_RETRIEVAL' | 'OPT_IN_CLOUD_AI';
  modelUsed: string;
  sources: GroundedSourceReference[];
  uncertaintyNotice: string | null;
  dailyLimit: number;
  dailyUsed: number;
}

export function extractTimeWindow(question: string, now = new Date()): { from: Date; to: Date; label: string } {
  const lower = question.toLowerCase();
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  if (lower.includes('yesterday')) {
    return {
      from: new Date(todayStart.getTime() - 86400_000),
      to: new Date(todayStart.getTime() - 1),
      label: 'yesterday',
    };
  }
  if (lower.includes('today')) {
    return { from: todayStart, to: now, label: 'today' };
  }
  if (lower.includes('three days') || lower.includes('3 days')) {
    return { from: new Date(now.getTime() - 3 * 86400_000), to: now, label: 'the last 3 days' };
  }
  if (lower.includes('this week') || lower.includes('last week') || lower.includes('7 days')) {
    return { from: new Date(now.getTime() - 7 * 86400_000), to: now, label: 'the last 7 days' };
  }
  return { from: new Date(now.getTime() - 90 * 86400_000), to: now, label: 'available stored memories' };
}

export function extractKeywords(question: string): string[] {
  const stopWords = new Set([
    'what', 'did', 'was', 'were', 'the', 'and', 'for', 'about', 'with', 'from',
    'show', 'find', 'tell', 'have', 'this', 'that', 'when', 'which', 'where',
    'last', 'yesterday', 'today', 'week', 'month', 'days', 'three', 'still',
    'work', 'working', 'doing', 'done', 'should', 'tomorrow', 'summarise', 'summarize',
    'someone', 'something', 'anyone', 'discuss', 'discussed',
  ]);
  return question
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stopWords.has(w));
}

function scoreMatch(text: string, keywords: string[], boost: number): number {
  if (keywords.length === 0) return 0.5 + boost;
  const lower = text.toLowerCase();
  const hits = keywords.filter((k) => lower.includes(k)).length;
  return hits === 0 ? 0 : (hits / keywords.length) * 0.72 + boost;
}

export async function retrieveGroundedVoiceSources(
  prisma: PrismaClient,
  userId: string,
  question: string,
  searchDaysLimit: number,
  now = new Date()
): Promise<{ sources: GroundedSourceReference[]; windowLabel: string }> {
  const { from, to, label } = extractTimeWindow(question, now);
  const tierFloor = new Date(now.getTime() - searchDaysLimit * 86400_000);
  const effectiveFrom = from > tierFloor ? from : tierFloor;
  const keywords = extractKeywords(question);

  const [segments, summaries, memories, tasks] = await Promise.all([
    prisma.transcriptSegment.findMany({
      where: {
        transcript: {
          userId,
          deletedAt: null,
          recordingSession: { startedAt: { gte: effectiveFrom, lte: to }, deletedAt: null },
        },
      },
      include: {
        speaker: true,
        transcript: { include: { recordingSession: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 80,
    }),
    prisma.dailySummary.findMany({
      where: { userId, deletedAt: null, summaryDate: { gte: effectiveFrom, lte: to } },
      include: { sections: { orderBy: { sectionOrder: 'asc' } } },
      orderBy: { summaryDate: 'desc' },
      take: 14,
    }),
    prisma.personalMemory.findMany({
      where: { userId, deletedAt: null, createdAt: { gte: effectiveFrom, lte: to } },
      include: { references: true },
      orderBy: [{ isPinned: 'desc' }, { updatedAt: 'desc' }],
      take: 60,
    }),
    prisma.task.findMany({
      where: { userId, deletedAt: null },
      orderBy: { updatedAt: 'desc' },
      take: 40,
    }),
  ]);

  const candidates: GroundedSourceReference[] = [];

  for (const m of memories) {
    const score = scoreMatch(`${m.title} ${m.content} ${m.category} ${m.tags.join(' ')}`, keywords, 0.28);
    if (keywords.length === 0 || score > 0) {
      const ref = m.references[0];
      candidates.push({
        id: m.id,
        sourceType: 'PERSONAL_MEMORY',
        recordingSessionId: ref?.recordingSessionId ?? null,
        title: `${m.title} (${m.category})`,
        snippet: m.content.slice(0, 240),
        timestampMs: ref?.timestampMs ?? null,
        date: m.createdAt.toISOString(),
        origin: 'MEMORY',
        relevanceScore: score,
      });
    }
  }

  for (const seg of segments) {
    const rec = seg.transcript.recordingSession;
    const speaker = seg.speaker?.displayName || seg.speaker?.label || 'Speaker';
    const score = scoreMatch(`${rec.title} ${speaker} ${seg.text}`, keywords, 0.24);
    if (keywords.length === 0 || score > 0) {
      candidates.push({
        id: seg.id,
        sourceType: 'TRANSCRIPT_SEGMENT',
        recordingSessionId: rec.id,
        title: `${rec.title} (${speaker})`,
        snippet: seg.text.slice(0, 240),
        timestampMs: seg.startMs,
        date: rec.startedAt.toISOString(),
        origin: 'TRANSCRIPT',
        relevanceScore: score,
      });
    }
  }

  for (const sum of summaries) {
    const combined = sum.sections.map((s) => `${s.title}: ${s.content}`).join(' ');
    const score = scoreMatch(combined, keywords, 0.22);
    if (keywords.length === 0 || score > 0) {
      const overview = sum.sections.find((s) => s.sectionKey === 'day_overview')?.content ?? combined.slice(0, 240);
      candidates.push({
        id: sum.id,
        sourceType: 'DAILY_SUMMARY',
        recordingSessionId: null,
        title: `Daily Summary (${sum.summaryDate.toISOString().slice(0, 10)})`,
        snippet: overview.slice(0, 240),
        timestampMs: null,
        date: sum.summaryDate.toISOString(),
        origin: 'SUMMARY',
        relevanceScore: score,
      });
    }
  }

  for (const t of tasks) {
    const score = scoreMatch(`${t.title} ${t.description} ${t.status}`, keywords, 0.2);
    if (keywords.length === 0 || score > 0) {
      candidates.push({
        id: t.id,
        sourceType: 'TASK',
        recordingSessionId: t.sourceRecordingId ?? null,
        title: `${t.title} [${t.status}]`,
        snippet: t.description || `Priority: ${t.priority}`,
        timestampMs: t.sourceTimestampMs ?? null,
        date: (t.dueAt ?? t.createdAt).toISOString(),
        origin: 'TASK',
        relevanceScore: score,
      });
    }
  }

  const ranked = candidates
    .sort((a, b) => b.relevanceScore - a.relevanceScore || b.date.localeCompare(a.date))
    .slice(0, 10);

  return { sources: ranked, windowLabel: label };
}

export async function answerVoiceMemoryQuestion(
  prisma: PrismaClient,
  registry: AiProviderRegistry,
  userId: string,
  question: string,
  useCloudAi: boolean
): Promise<AskAiResult> {
  const now = new Date();
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  const [entitlement, settings, todayUsage] = await Promise.all([
    prisma.subscriptionEntitlement.findUnique({ where: { userId } }),
    prisma.userSettings.findUnique({ where: { userId } }),
    prisma.usageRecord.count({
      where: { userId, usageType: 'ASK_AI', recordedDate: todayStart },
    }),
  ]);

  const dailyLimit = entitlement?.dailyAskAiLimit ?? 10;
  if (todayUsage >= dailyLimit) {
    throw new AppError(
      429,
      'ASK_AI_DAILY_LIMIT_REACHED',
      `Daily Ask AI limit (${dailyLimit} queries) reached for your current plan.`
    );
  }

  const searchDays = entitlement?.searchHistoryDays ?? 1;
  const { sources, windowLabel } = await retrieveGroundedVoiceSources(prisma, userId, question, searchDays, now);

  await prisma.usageRecord.create({
    data: {
      userId,
      usageType: 'ASK_AI',
      quantity: 1,
      recordedDate: todayStart,
    },
  });

  if (sources.length === 0) {
    return {
      answer: `I cannot find any recorded transcripts, daily summaries, tasks, or personal memories matching your question for ${windowLabel}.`,
      mode: 'LOCAL_RETRIEVAL',
      modelUsed: 'grounded-retriever',
      sources: [],
      uncertaintyNotice: `Searched up to your plan's ${searchDays}-day history window without inventing any unrecorded conversations.`,
      dailyLimit,
      dailyUsed: todayUsage + 1,
    };
  }

  if (useCloudAi) {
    if (!settings?.cloudAiOptIn) {
      throw new AppError(403, 'CLOUD_AI_OPT_IN_REQUIRED', 'Opt-in to Cloud AI in Privacy Settings before sending transcripts to external providers.');
    }
    const adapter = registry.getAdapter();
    const context = sources
      .map((s, i) => `[${i + 1}] (${s.origin} | ${s.date.slice(0, 10)}) ${s.title}: ${s.snippet}`)
      .join('\n');

    const completion = await adapter.complete({
      systemPrompt:
        'You are a personal memory assistant. Answer ONLY from the user transcript/summary/memory records provided. Cite [1], [2] with dates. Never fabricate conversations.',
      userPrompt: `Question: ${question}\nWindow: ${windowLabel}\n\nRecords:\n${context}`,
      temperature: 0.2,
      maxOutputTokens: 600,
    });

    return {
      answer: completion.text,
      mode: 'OPT_IN_CLOUD_AI',
      modelUsed: completion.modelKey,
      sources,
      uncertaintyNotice: 'Synthesized via opt-in Cloud AI using strictly cited transcript/memory sources.',
      dailyLimit,
      dailyUsed: todayUsage + 1,
    };
  }

  const lines = [`Based on ${sources.length} stored record(s) from ${windowLabel}:`, ''];
  sources.slice(0, 6).forEach((src, i) => {
    const timeTag = src.timestampMs !== null ? ` @ ${Math.floor(src.timestampMs / 1000)}s` : '';
    lines.push(`${i + 1}. [${src.origin} • ${src.date.slice(0, 10)}${timeTag}] ${src.title}: ${src.snippet}`);
  });

  return {
    answer: lines.join('\n'),
    mode: 'LOCAL_RETRIEVAL',
    modelUsed: 'grounded-retriever',
    sources,
    uncertaintyNotice: 'Retrieved directly from stored transcripts, summaries, and memories without fabrication.',
    dailyLimit,
    dailyUsed: todayUsage + 1,
  };
}
