import { Router } from 'express';
import { PrismaClient, SummaryStatus } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../../lib/errors';
import { requireAuth } from '../../middleware/auth';
import { validateBody } from '../../middleware/validate';

export const DAILY_SUMMARY_SECTION_DEFS = [
  { order: 1, key: 'day_overview', title: '1. Complete Day Overview' },
  { order: 2, key: 'slot_00_06', title: '2. 12 AM – 6 AM (What, How & When)' },
  { order: 3, key: 'slot_06_12', title: '3. 6 AM – 12 PM (What, How & When)' },
  { order: 4, key: 'slot_12_18', title: '4. 12 PM – 6 PM (What, How & When)' },
  { order: 5, key: 'slot_18_24', title: '5. 6 PM – 12 AM (What, How & When)' },
  { order: 6, key: 'important_conversations', title: '6. Important Conversations' },
  { order: 7, key: 'work_completed', title: '7. Work Completed' },
  { order: 8, key: 'ideas_and_thoughts', title: '8. Ideas and Thoughts' },
  { order: 9, key: 'decisions', title: '9. Decisions' },
  { order: 10, key: 'tasks_and_commitments', title: '10. Tasks and Commitments' },
  { order: 11, key: 'learning', title: '11. Learning' },
  { order: 12, key: 'people_and_interactions', title: '12. People and Interactions' },
  { order: 13, key: 'productivity_insights', title: '13. Productivity Insights' },
  { order: 14, key: 'tomorrows_priorities', title: "14. Tomorrow's Priorities" },
  { order: 15, key: 'important_moments', title: '15. Important Moments' },
] as const;

const upsertSummarySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  timezone: z.string().max(64).default('Asia/Kolkata'),
  modelKeyUsed: z.string().max(100).optional().nullable(),
  status: z.nativeEnum(SummaryStatus).optional(),
  completenessNotice: z.string().max(1000).nullable().optional(),
  totalAudioSeconds: z.number().int().nonnegative().optional(),
  recordingsCount: z.number().int().nonnegative().optional(),
  failedCount: z.number().int().nonnegative().optional(),
  sections: z
    .array(
      z.object({
        sectionOrder: z.number().int().min(1).max(15),
        sectionKey: z.string().min(1).max(64),
        title: z.string().min(1).max(120),
        content: z.string().max(5000),
        itemsJson: z.unknown().optional(),
      })
    )
    .optional(),
});

const editSectionSchema = z.object({
  content: z.string().min(1).max(5000),
});

export function createSummariesRouter(prisma: PrismaClient, authMw = requireAuth): Router {
  const router = Router();

  router.get('/daily', authMw, async (req, res, next) => {
    try {
      const now = new Date();
      const summaries = await prisma.dailySummary.findMany({
        where: {
          userId: req.user!.id,
          deletedAt: null,
          OR: [{ isPinned: true }, { isSavedPermanently: true }, { expiresAt: null }, { expiresAt: { gt: now } }],
        },
        include: { sections: { orderBy: { sectionOrder: 'asc' } } },
        orderBy: { summaryDate: 'desc' },
        take: 30,
      });
      res.json({ summaries });
    } catch (err) {
      next(err);
    }
  });

  router.get('/daily/:date', authMw, async (req, res, next) => {
    try {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(req.params.date)) {
        return next(new AppError(400, 'INVALID_DATE', 'Expected date in YYYY-MM-DD format.'));
      }
      const summaryDate = new Date(`${req.params.date}T00:00:00.000Z`);
      const summary = await prisma.dailySummary.findUnique({
        where: { userId_summaryDate: { userId: req.user!.id, summaryDate } },
        include: { sections: { orderBy: { sectionOrder: 'asc' } } },
      });
      res.json({ summary });
    } catch (err) {
      next(err);
    }
  });

  // Synthesize or persist an 11-section Daily Summary for a date, respecting completeness & empty-day honesty
  router.post('/daily/generate', authMw, validateBody(upsertSummarySchema), async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const {
        date,
        timezone,
        modelKeyUsed,
        status: clientStatus,
        completenessNotice: clientNotice,
        totalAudioSeconds: clientAudioSec,
        recordingsCount: clientRecCount,
        failedCount: clientFailedCount,
        sections: clientSections,
      } = req.body;
      const summaryDate = new Date(`${date}T00:00:00.000Z`);

      const [recordings, memories, tasks] = await Promise.all([
        prisma.recordingSession.findMany({
          where: { userId, recordingDate: summaryDate, deletedAt: null },
          include: { transcript: true },
          orderBy: { startedAt: 'asc' },
        }),
        prisma.personalMemory.findMany({
          where: {
            userId,
            deletedAt: null,
            createdAt: {
              gte: summaryDate,
              lt: new Date(summaryDate.getTime() + 86400_000),
            },
          },
          orderBy: { createdAt: 'asc' },
        }),
        prisma.task.findMany({
          where: { userId, deletedAt: null, status: { in: ['PENDING', 'IN_PROGRESS', 'SUGGESTED'] } },
          orderBy: { updatedAt: 'desc' },
          take: 10,
        }),
      ]);

      const hasClientSummary = Array.isArray(clientSections) && clientSections.length > 0;
      const totalAudioSeconds = clientAudioSec ?? recordings.reduce((acc, r) => acc + r.durationSeconds, 0);
      const recordingsCount = clientRecCount ?? recordings.length;
      const failedCount =
        clientFailedCount ?? recordings.filter((r) => r.status === 'FAILED' || r.transcript?.status === 'FAILED').length;
      const transcribedCount = recordings.filter((r) => r.transcript && r.transcript.status === 'COMPLETED').length;

      let status: SummaryStatus = SummaryStatus.COMPLETE;
      let completenessNotice: string | null = null;

      if (hasClientSummary) {
        status = clientStatus ?? (recordingsCount > 0 ? SummaryStatus.COMPLETE : SummaryStatus.EMPTY);
        completenessNotice = clientNotice ?? null;
      } else if (recordings.length === 0) {
        status = SummaryStatus.EMPTY;
        completenessNotice = 'No recordings available for this day.';
      } else if (failedCount > 0 || transcribedCount < recordings.length) {
        status = SummaryStatus.PARTIAL;
        completenessNotice = `${recordings.length - transcribedCount} recording(s) have not finished processing or failed transcription; summary reflects available transcripts only.`;
      }

      const defaultSections = hasClientSummary
        ? clientSections
        : buildDefaultElevenSections(recordings, memories, tasks);

      const settings = await prisma.userSettings.findUnique({ where: { userId } });
      const summaryRetentionDays = Math.max(30, settings?.summaryRetentionDays ?? 30);
      const expiresAt = new Date(Date.now() + summaryRetentionDays * 86400_000);

      const summary = await prisma.$transaction(async (tx) => {
        const upserted = await tx.dailySummary.upsert({
          where: { userId_summaryDate: { userId, summaryDate } },
          update: {
            timezone,
            status,
            completenessNotice,
            modelKeyUsed: modelKeyUsed ?? 'grounded-transcript-synthesizer',
            totalAudioSeconds,
            recordingsCount,
            failedCount,
            expiresAt,
          },
          create: {
            userId,
            summaryDate,
            timezone,
            status,
            completenessNotice,
            modelKeyUsed: modelKeyUsed ?? 'grounded-transcript-synthesizer',
            totalAudioSeconds,
            recordingsCount,
            failedCount,
            isSavedPermanently: false,
            isPinned: false,
            expiresAt,
          },
        });

        await tx.summarySection.deleteMany({ where: { dailySummaryId: upserted.id } });
        await tx.summarySection.createMany({
          data: defaultSections.map((s: { sectionOrder: number; sectionKey: string; title: string; content: string; itemsJson?: unknown }) => ({
            dailySummaryId: upserted.id,
            sectionOrder: s.sectionOrder,
            sectionKey: s.sectionKey,
            title: s.title,
            content: s.content,
            itemsJson: (s.itemsJson ?? null) as object,
          })),
        });

        return tx.dailySummary.findUnique({
          where: { id: upserted.id },
          include: { sections: { orderBy: { sectionOrder: 'asc' } } },
        });
      });

      res.status(201).json({ summary });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/daily/sections/:sectionId', authMw, validateBody(editSectionSchema), async (req, res, next) => {
    try {
      const existing = await prisma.summarySection.findFirst({
        where: { id: req.params.sectionId, dailySummary: { userId: req.user!.id } },
      });
      if (!existing) {
        return next(new AppError(404, 'SECTION_NOT_FOUND', 'Summary section not found.'));
      }
      const updated = await prisma.summarySection.update({
        where: { id: existing.id },
        data: { content: req.body.content, isUserEdited: true },
      });
      await prisma.dailySummary.update({
        where: { id: existing.dailySummaryId },
        data: { isUserEdited: true },
      });
      res.json({ section: updated });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/daily/:id/pin', authMw, async (req, res, next) => {
    try {
      const existing = await prisma.dailySummary.findFirst({
        where: { id: req.params.id, userId: req.user!.id },
      });
      if (!existing) {
        return next(new AppError(404, 'SUMMARY_NOT_FOUND', 'Daily summary not found.'));
      }
      const nextPinned = !existing.isPinned;
      const updated = await prisma.dailySummary.update({
        where: { id: existing.id },
        data: {
          isPinned: nextPinned,
          isSavedPermanently: nextPinned,
          expiresAt: nextPinned ? null : new Date(Date.now() + 30 * 86400_000),
        },
      });
      res.json({ summary: updated });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/daily/:id', authMw, async (req, res, next) => {
    try {
      const existing = await prisma.dailySummary.findFirst({
        where: { id: req.params.id, userId: req.user!.id },
      });
      if (!existing) {
        return next(new AppError(404, 'SUMMARY_NOT_FOUND', 'Daily summary not found.'));
      }
      await prisma.dailySummary.delete({ where: { id: existing.id } });
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

function buildDefaultElevenSections(
  recordings: Array<{ title: string; timeSlotCode?: string; startedAt: Date; durationSeconds: number; transcript: { fullText: string } | null }>,
  memories: Array<{ category: string; title: string; content: string }>,
  tasks: Array<{ title: string; status: string }>
) {
  if (recordings.length === 0) {
    return DAILY_SUMMARY_SECTION_DEFS.map((def) => ({
      sectionOrder: def.order,
      sectionKey: def.key,
      title: def.title,
      content: def.key === 'day_overview' ? 'No recordings available for this day.' : 'No recorded data for this section.',
    }));
  }

  const slotDefs = [
    { key: 'slot_00_06', order: 2, title: '2. 12 AM – 6 AM (What, How & When)', label: '12 AM – 6 AM', check: (h: number) => h < 6 },
    { key: 'slot_06_12', order: 3, title: '3. 6 AM – 12 PM (What, How & When)', label: '6 AM – 12 PM', check: (h: number) => h >= 6 && h < 12 },
    { key: 'slot_12_18', order: 4, title: '4. 12 PM – 6 PM (What, How & When)', label: '12 PM – 6 PM', check: (h: number) => h >= 12 && h < 18 },
    { key: 'slot_18_24', order: 5, title: '5. 6 PM – 12 AM (What, How & When)', label: '6 PM – 12 AM', check: (h: number) => h >= 18 },
  ];

  const slotSections = slotDefs.map((slot) => {
    const recs = recordings.filter((r) => {
      if (r.timeSlotCode) return `slot_${r.timeSlotCode}` === slot.key;
      return slot.check(r.startedAt.getUTCHours());
    });
    const content =
      recs.length === 0
        ? `No recordings captured during ${slot.label}.`
        : recs
            .map((r) => {
              const excerpt = r.transcript?.fullText?.slice(0, 300)?.trim() || `Session '${r.title}' (${r.durationSeconds}s)`;
              return `• When: ${r.startedAt.toISOString().slice(11, 16)} (${Math.max(1, Math.round(r.durationSeconds / 60))}m) • ${r.title}\n  What & How: ${excerpt}`;
            })
            .join('\n\n');
    return { sectionOrder: slot.order, sectionKey: slot.key, title: slot.title, content };
  });

  const byCat = (cat: string) => memories.filter((m) => m.category === cat);
  const formatMems = (list: typeof memories, emptyMsg: string) =>
    list.length > 0 ? list.map((m) => `• ${m.title}: ${m.content}`).join('\n') : emptyMsg;

  const totalMin = Math.round(recordings.reduce((a, b) => a + b.durationSeconds, 0) / 60);
  const convLines = recordings
    .map((r) => `• [${r.startedAt.toISOString().slice(11, 16)}] ${r.title} (${Math.max(1, Math.round(r.durationSeconds / 60))}m)`)
    .join('\n');

  return [
    {
      sectionOrder: 1,
      sectionKey: 'day_overview',
      title: '1. Complete Day Overview',
      content: `Recorded ${recordings.length} conversation/activity session(s) totalling ${totalMin} minute(s). Extracted ${memories.length} structured memory item(s). Stored for 1 Month (30 days).`,
    },
    ...slotSections,
    {
      sectionOrder: 6,
      sectionKey: 'important_conversations',
      title: '6. Important Conversations',
      content: convLines,
    },
    {
      sectionOrder: 7,
      sectionKey: 'work_completed',
      title: '7. Work Completed',
      content: formatMems(byCat('KEY_POINT'), 'No completed work items extracted from today’s transcripts.'),
    },
    {
      sectionOrder: 8,
      sectionKey: 'ideas_and_thoughts',
      title: '8. Ideas and Thoughts',
      content: formatMems(byCat('IDEA'), 'No ideas captured in today’s recordings.'),
    },
    {
      sectionOrder: 9,
      sectionKey: 'decisions',
      title: '9. Decisions',
      content: formatMems(byCat('DECISION'), 'No explicit decisions identified in today’s recordings.'),
    },
    {
      sectionOrder: 10,
      sectionKey: 'tasks_and_commitments',
      title: '10. Tasks and Commitments',
      content:
        tasks.length > 0
          ? tasks.map((t) => `• [${t.status}] ${t.title}`).join('\n')
          : formatMems(byCat('COMMITMENT'), 'No tasks or commitments extracted.'),
    },
    {
      sectionOrder: 11,
      sectionKey: 'learning',
      title: '11. Learning',
      content: formatMems(byCat('LEARNING'), 'No learning highlights captured today.'),
    },
    {
      sectionOrder: 12,
      sectionKey: 'people_and_interactions',
      title: '12. People and Interactions',
      content: formatMems(byCat('CONVERSATION'), 'No named interactions verified in transcripts.'),
    },
    {
      sectionOrder: 13,
      sectionKey: 'productivity_insights',
      title: '13. Productivity Insights',
      content: `Observed ${recordings.length} recording(s) across ${totalMin}m of captured audio. Summaries are strictly grounded in available transcripts.`,
    },
    {
      sectionOrder: 14,
      sectionKey: 'tomorrows_priorities',
      title: "14. Tomorrow's Priorities",
      content:
        tasks.filter((t) => t.status !== 'COMPLETED').length > 0
          ? tasks
              .filter((t) => t.status !== 'COMPLETED')
              .slice(0, 5)
              .map((t) => `• ${t.title}`)
              .join('\n')
          : 'No pending follow-up priorities recorded.',
    },
    {
      sectionOrder: 15,
      sectionKey: 'important_moments',
      title: '15. Important Moments',
      content: formatMems(byCat('PERSONAL_INFO').concat(byCat('IMPORTANT_DATE')), 'No highlighted moments saved yet.'),
    },
  ];
}
