import { Router } from 'express';
import { PrismaClient, TranscriptStatus } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../../lib/errors';
import { requireAuth } from '../../middleware/auth';
import { validateBody } from '../../middleware/validate';

const upsertTranscriptSchema = z.object({
  recordingSessionId: z.string().min(1),
  primaryLanguage: z.string().max(24).optional().nullable(),
  modelKeyUsed: z.string().max(100).optional().nullable(),
  status: z.nativeEnum(TranscriptStatus).default(TranscriptStatus.COMPLETED),
  segments: z
    .array(
      z.object({
        sequenceIndex: z.number().int().nonnegative(),
        startMs: z.number().int().nonnegative(),
        endMs: z.number().int().nonnegative(),
        text: z.string().min(1).max(5000),
        speakerLabel: z.string().max(64).optional().default('Speaker 1'),
        language: z.string().max(24).optional().nullable(),
        confidence: z.number().min(0).max(1).optional().default(1.0),
        isLowConfidence: z.boolean().optional().default(false),
      })
    )
    .max(2000),
});

const editSegmentSchema = z.object({
  text: z.string().min(1).max(5000).trim(),
  speakerDisplayName: z.string().min(1).max(64).trim().optional(),
});

export function createTranscriptsRouter(prisma: PrismaClient, authMw = requireAuth): Router {
  const router = Router();

  router.get('/recording/:recordingSessionId', authMw, async (req, res, next) => {
    try {
      const transcript = await prisma.transcript.findFirst({
        where: {
          recordingSessionId: req.params.recordingSessionId,
          userId: req.user!.id,
          deletedAt: null,
        },
        include: {
          segments: {
            include: { speaker: true },
            orderBy: { sequenceIndex: 'asc' },
          },
        },
      });
      if (!transcript) {
        return next(new AppError(404, 'TRANSCRIPT_NOT_FOUND', 'Transcript not found for this recording.'));
      }
      res.json({ transcript });
    } catch (err) {
      next(err);
    }
  });

  // Upsert chronological transcript segments without duplicates
  router.post('/', authMw, validateBody(upsertTranscriptSchema), async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const { recordingSessionId, primaryLanguage, modelKeyUsed, status, segments } = req.body;

      const session = await prisma.recordingSession.findFirst({
        where: { id: recordingSessionId, userId, deletedAt: null },
      });
      if (!session) {
        return next(new AppError(404, 'RECORDING_NOT_FOUND', 'Recording session not found.'));
      }

      const orderedSegments = [...segments].sort((a, b) => a.startMs - b.startMs || a.sequenceIndex - b.sequenceIndex);
      const fullText = orderedSegments.map((s) => s.text.trim()).join(' ');
      const wordCount = fullText ? fullText.split(/\s+/).length : 0;
      const hasLowConfidence = orderedSegments.some((s) => s.isLowConfidence || s.confidence < 0.6);

      const speakerLabels = Array.from(new Set(orderedSegments.map((s) => s.speakerLabel || 'Speaker 1')));
      const speakerMap = new Map<string, string>();
      for (const label of speakerLabels) {
        const sp = await prisma.speaker.upsert({
          where: { userId_label: { userId, label } },
          update: {},
          create: { userId, label, displayName: label },
        });
        speakerMap.set(label, sp.id);
      }

      const transcript = await prisma.$transaction(async (tx) => {
        const upserted = await tx.transcript.upsert({
          where: { recordingSessionId },
          update: {
            fullText,
            primaryLanguage: primaryLanguage ?? null,
            modelKeyUsed: modelKeyUsed ?? null,
            status,
            hasLowConfidence,
            wordCount,
          },
          create: {
            userId,
            recordingSessionId,
            fullText,
            primaryLanguage: primaryLanguage ?? null,
            modelKeyUsed: modelKeyUsed ?? null,
            status,
            hasLowConfidence,
            wordCount,
          },
        });

        await tx.transcriptSegment.deleteMany({ where: { transcriptId: upserted.id } });
        if (orderedSegments.length > 0) {
          await tx.transcriptSegment.createMany({
            data: orderedSegments.map((seg, idx) => ({
              transcriptId: upserted.id,
              speakerId: speakerMap.get(seg.speakerLabel || 'Speaker 1') ?? null,
              sequenceIndex: idx,
              startMs: seg.startMs,
              endMs: seg.endMs,
              text: seg.text.trim(),
              language: seg.language ?? primaryLanguage ?? null,
              confidence: seg.confidence,
              isLowConfidence: seg.isLowConfidence || seg.confidence < 0.6,
            })),
          });
        }

        return tx.transcript.findUnique({
          where: { id: upserted.id },
          include: { segments: { include: { speaker: true }, orderBy: { sequenceIndex: 'asc' } } },
        });
      });

      res.status(201).json({ transcript });
    } catch (err) {
      next(err);
    }
  });

  // Allow users to edit individual transcript segments or rename speaker labels
  router.patch('/segments/:segmentId', authMw, validateBody(editSegmentSchema), async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const segment = await prisma.transcriptSegment.findFirst({
        where: { id: req.params.segmentId, transcript: { userId, deletedAt: null } },
        include: { transcript: true },
      });
      if (!segment) {
        return next(new AppError(404, 'SEGMENT_NOT_FOUND', 'Transcript segment not found.'));
      }

      let speakerId = segment.speakerId;
      if (req.body.speakerDisplayName) {
        const sp = await prisma.speaker.upsert({
          where: { userId_label: { userId, label: req.body.speakerDisplayName } },
          update: { displayName: req.body.speakerDisplayName, isUserConfirmed: true },
          create: { userId, label: req.body.speakerDisplayName, displayName: req.body.speakerDisplayName, isUserConfirmed: true },
        });
        speakerId = sp.id;
      }

      const updatedSeg = await prisma.transcriptSegment.update({
        where: { id: segment.id },
        data: {
          text: req.body.text,
          speakerId,
          isUserEdited: true,
          isLowConfidence: false,
        },
        include: { speaker: true },
      });

      const allSegments = await prisma.transcriptSegment.findMany({
        where: { transcriptId: segment.transcriptId },
        orderBy: { sequenceIndex: 'asc' },
      });
      const fullText = allSegments.map((s) => s.text).join(' ');
      await prisma.transcript.update({
        where: { id: segment.transcriptId },
        data: {
          fullText,
          wordCount: fullText ? fullText.split(/\s+/).length : 0,
          isUserEdited: true,
        },
      });

      res.json({ segment: updatedSeg });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
