-- AUVIO / Memora Initial PostgreSQL Migration
-- Generated from prisma/schema.prisma (22 models, 13 enums)

CREATE TYPE "SubscriptionTier" AS ENUM ('FREE', 'PREMIUM');
CREATE TYPE "SubscriptionStatus" AS ENUM ('ACTIVE', 'IN_GRACE_PERIOD', 'ON_HOLD', 'CANCELLED', 'EXPIRED', 'PAUSED');
CREATE TYPE "BillingInterval" AS ENUM ('WEEKLY', 'MONTHLY', 'THREE_MONTHS', 'SIX_MONTHS', 'YEARLY');
CREATE TYPE "RecordingStatus" AS ENUM ('RECORDING', 'PAUSED', 'STOPPED', 'TRANSCRIBING', 'ANALYSING', 'COMPLETED', 'FAILED', 'EXPIRED');
CREATE TYPE "ChunkUploadStatus" AS ENUM ('LOCAL_ONLY', 'UPLOADING', 'UPLOADED', 'FAILED', 'EXPIRED');
CREATE TYPE "TranscriptStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'PARTIAL', 'FAILED');
CREATE TYPE "SummaryStatus" AS ENUM ('EMPTY', 'PARTIAL', 'COMPLETE', 'FAILED');
CREATE TYPE "MemoryCategory" AS ENUM ('CONVERSATION', 'KEY_POINT', 'DECISION', 'COMMITMENT', 'GOAL', 'IDEA', 'LEARNING', 'PROBLEM', 'FOLLOW_UP', 'IMPORTANT_DATE', 'PERSONAL_INFO');
CREATE TYPE "FactConfidenceType" AS ENUM ('CONFIRMED_FACT', 'AI_SUGGESTION', 'AI_INTERPRETATION');
CREATE TYPE "TaskPriority" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'URGENT');
CREATE TYPE "TaskStatus" AS ENUM ('SUGGESTED', 'PENDING', 'IN_PROGRESS', 'COMPLETED', 'DISMISSED');
CREATE TYPE "ModelCategory" AS ENUM ('SPEECH_TO_TEXT', 'TEXT_LLM');
CREATE TYPE "ModelRuntime" AS ENUM ('WHISPER_CPP_GGML', 'LLAMA_CPP_GGUF', 'ONNX_WHISPER', 'MEDIAPIPE_TASK');
CREATE TYPE "DownloadStatus" AS ENUM ('NOT_DOWNLOADED', 'DOWNLOADING', 'PAUSED', 'VERIFYING', 'INSTALLED', 'FAILED', 'REMOVED');
CREATE TYPE "ProcessingJobType" AS ENUM ('TRANSCRIPTION', 'AI_ANALYSIS', 'DAILY_SUMMARY', 'RETENTION_CLEANUP');
CREATE TYPE "ProcessingJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');
CREATE TYPE "DeletionScope" AS ENUM ('RECORDING_ONLY', 'EXPIRED_AUDIO', 'ALL_RECORDINGS', 'ACCOUNT_FULL');
CREATE TYPE "DeletionStatus" AS ENUM ('REQUESTED', 'PROCESSING', 'COMPLETED', 'FAILED');

CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "UserSettings" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "microphoneConsentGranted" BOOLEAN NOT NULL DEFAULT false,
    "microphoneConsentAt" TIMESTAMP(3),
    "cloudBackupEnabled" BOOLEAN NOT NULL DEFAULT false,
    "cloudAiOptIn" BOOLEAN NOT NULL DEFAULT false,
    "cloudAiOptInAt" TIMESTAMP(3),
    "chunkDurationMinutes" INTEGER NOT NULL DEFAULT 10,
    "sampleRateHz" INTEGER NOT NULL DEFAULT 16000,
    "audioCodec" TEXT NOT NULL DEFAULT 'AAC_LC',
    "dailySummaryHour" INTEGER NOT NULL DEFAULT 21,
    "transcriptRetentionDays" INTEGER NOT NULL DEFAULT 90,
    "summaryRetentionDays" INTEGER NOT NULL DEFAULT 365,
    "preExpirationNotifyHours" INTEGER NOT NULL DEFAULT 4,
    "activeSttModelKey" TEXT,
    "activeLlmModelKey" TEXT,
    "themeMode" TEXT NOT NULL DEFAULT 'DARK',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UserSettings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DeviceSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceUuid" TEXT NOT NULL,
    "deviceName" TEXT NOT NULL,
    "refreshTokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DeviceSession_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Subscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tier" "SubscriptionTier" NOT NULL DEFAULT 'FREE',
    "billingInterval" "BillingInterval" NOT NULL DEFAULT 'MONTHLY',
    "retentionDays" INTEGER NOT NULL DEFAULT 1,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'ACTIVE',
    "googlePlayProductId" TEXT,
    "orderId" TEXT,
    "purchaseTokenHash" TEXT,
    "autoRenewing" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "currentPeriodEndAt" TIMESTAMP(3),
    "gracePeriodEndAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "expiredNotifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SubscriptionEntitlement" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tier" "SubscriptionTier" NOT NULL DEFAULT 'FREE',
    "audioRetentionHours" INTEGER NOT NULL DEFAULT 24,
    "dailyAskAiLimit" INTEGER NOT NULL DEFAULT 10,
    "searchHistoryDays" INTEGER NOT NULL DEFAULT 1,
    "advancedInsights" BOOLEAN NOT NULL DEFAULT false,
    "advancedExport" BOOLEAN NOT NULL DEFAULT false,
    "validUntil" TIMESTAMP(3),
    "downgradeNoticeSentAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SubscriptionEntitlement_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RecordingSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT,
    "title" TEXT NOT NULL,
    "recordingDate" DATE NOT NULL,
    "timeSlotCode" TEXT NOT NULL DEFAULT '06_12',
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "durationSeconds" INTEGER NOT NULL DEFAULT 0,
    "sampleRateHz" INTEGER NOT NULL DEFAULT 16000,
    "channels" INTEGER NOT NULL DEFAULT 1,
    "codec" TEXT NOT NULL DEFAULT 'AAC_LC',
    "isEncrypted" BOOLEAN NOT NULL DEFAULT true,
    "status" "RecordingStatus" NOT NULL DEFAULT 'STOPPED',
    "detectedLanguage" TEXT,
    "audioExpiresAt" TIMESTAMP(3) NOT NULL,
    "audioDeletedAt" TIMESTAMP(3),
    "expirationNotified" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RecordingSession_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AudioChunk" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recordingSessionId" TEXT NOT NULL,
    "clientId" TEXT,
    "sequenceIndex" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3) NOT NULL,
    "durationSeconds" INTEGER NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "sha256Checksum" TEXT NOT NULL,
    "encryptionAlg" TEXT NOT NULL DEFAULT 'AES-256-GCM',
    "storageKey" TEXT,
    "uploadStatus" "ChunkUploadStatus" NOT NULL DEFAULT 'LOCAL_ONLY',
    "bytesUploaded" BIGINT NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AudioChunk_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Speaker" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "displayName" TEXT,
    "isUserConfirmed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Speaker_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Transcript" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recordingSessionId" TEXT NOT NULL,
    "fullText" TEXT NOT NULL DEFAULT '',
    "primaryLanguage" TEXT,
    "modelKeyUsed" TEXT,
    "status" "TranscriptStatus" NOT NULL DEFAULT 'PENDING',
    "isUserEdited" BOOLEAN NOT NULL DEFAULT false,
    "hasLowConfidence" BOOLEAN NOT NULL DEFAULT false,
    "wordCount" INTEGER NOT NULL DEFAULT 0,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Transcript_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TranscriptSegment" (
    "id" TEXT NOT NULL,
    "transcriptId" TEXT NOT NULL,
    "speakerId" TEXT,
    "sequenceIndex" INTEGER NOT NULL,
    "startMs" INTEGER NOT NULL,
    "endMs" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "language" TEXT,
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    "isLowConfidence" BOOLEAN NOT NULL DEFAULT false,
    "isUserEdited" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TranscriptSegment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DailySummary" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "summaryDate" DATE NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "status" "SummaryStatus" NOT NULL DEFAULT 'COMPLETE',
    "completenessNotice" TEXT,
    "modelKeyUsed" TEXT,
    "totalAudioSeconds" INTEGER NOT NULL DEFAULT 0,
    "recordingsCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "isUserEdited" BOOLEAN NOT NULL DEFAULT false,
    "isSavedPermanently" BOOLEAN NOT NULL DEFAULT false,
    "isPinned" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DailySummary_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SummarySection" (
    "id" TEXT NOT NULL,
    "dailySummaryId" TEXT NOT NULL,
    "sectionOrder" INTEGER NOT NULL,
    "sectionKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "itemsJson" JSONB,
    "isUserEdited" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SummarySection_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PersonalMemory" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "category" "MemoryCategory" NOT NULL,
    "factType" "FactConfidenceType" NOT NULL DEFAULT 'CONFIRMED_FACT',
    "isPinned" BOOLEAN NOT NULL DEFAULT false,
    "isConfirmed" BOOLEAN NOT NULL DEFAULT true,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "eventDate" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PersonalMemory_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MemoryReference" (
    "id" TEXT NOT NULL,
    "memoryId" TEXT NOT NULL,
    "recordingSessionId" TEXT,
    "transcriptSegmentId" TEXT,
    "sourceLabel" TEXT NOT NULL,
    "excerpt" TEXT,
    "timestampMs" INTEGER,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "isAudioExpired" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MemoryReference_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Task" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "priority" "TaskPriority" NOT NULL DEFAULT 'MEDIUM',
    "status" "TaskStatus" NOT NULL DEFAULT 'PENDING',
    "factType" "FactConfidenceType" NOT NULL DEFAULT 'CONFIRMED_FACT',
    "sourceRecordingId" TEXT,
    "sourceTimestampMs" INTEGER,
    "dueAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Task_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AIModel" (
    "id" TEXT NOT NULL,
    "modelKey" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" "ModelCategory" NOT NULL,
    "runtime" "ModelRuntime" NOT NULL,
    "version" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "supportedLanguages" TEXT[],
    "supportedAbis" TEXT[],
    "minRamMb" INTEGER NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "requiredFreeBytes" BIGINT NOT NULL,
    "downloadUrl" TEXT NOT NULL,
    "sha256Checksum" TEXT NOT NULL,
    "license" TEXT NOT NULL,
    "recommendedTier" TEXT NOT NULL DEFAULT 'Mid-range (6 GB+)',
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AIModel_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "InstalledModel" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "deviceUuid" TEXT NOT NULL,
    "localPath" TEXT NOT NULL,
    "checksumVerified" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "installedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InstalledModel_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ModelDownload" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "deviceUuid" TEXT NOT NULL,
    "status" "DownloadStatus" NOT NULL DEFAULT 'NOT_DOWNLOADED',
    "bytesDownloaded" BIGINT NOT NULL DEFAULT 0,
    "totalBytes" BIGINT NOT NULL DEFAULT 0,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ModelDownload_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AIProcessingJob" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recordingSessionId" TEXT,
    "jobType" "ProcessingJobType" NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" "ProcessingJobStatus" NOT NULL DEFAULT 'QUEUED',
    "modelKey" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AIProcessingJob_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "UsageRecord" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "usageType" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "audioBytes" BIGINT NOT NULL DEFAULT 0,
    "modelBytes" BIGINT NOT NULL DEFAULT 0,
    "tokensUsed" INTEGER NOT NULL DEFAULT 0,
    "recordedDate" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UsageRecord_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "metadata" JSONB,
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "scheduledAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DataDeletionRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "scope" "DeletionScope" NOT NULL,
    "targetId" TEXT,
    "status" "DeletionStatus" NOT NULL DEFAULT 'REQUESTED',
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "DataDeletionRequest_pkey" PRIMARY KEY ("id")
);

-- Indexes & Unique Constraints
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE INDEX "User_email_idx" ON "User"("email");
CREATE INDEX "User_deletedAt_idx" ON "User"("deletedAt");

CREATE UNIQUE INDEX "UserSettings_userId_key" ON "UserSettings"("userId");

CREATE UNIQUE INDEX "DeviceSession_refreshTokenHash_key" ON "DeviceSession"("refreshTokenHash");
CREATE INDEX "DeviceSession_userId_expiresAt_idx" ON "DeviceSession"("userId", "expiresAt");

CREATE UNIQUE INDEX "Subscription_orderId_key" ON "Subscription"("orderId");
CREATE UNIQUE INDEX "Subscription_purchaseTokenHash_key" ON "Subscription"("purchaseTokenHash");
CREATE INDEX "Subscription_userId_status_idx" ON "Subscription"("userId", "status");
CREATE INDEX "Subscription_currentPeriodEndAt_idx" ON "Subscription"("currentPeriodEndAt");

CREATE UNIQUE INDEX "SubscriptionEntitlement_userId_key" ON "SubscriptionEntitlement"("userId");

CREATE UNIQUE INDEX "RecordingSession_userId_clientId_key" ON "RecordingSession"("userId", "clientId");
CREATE INDEX "RecordingSession_userId_recordingDate_idx" ON "RecordingSession"("userId", "recordingDate");
CREATE INDEX "RecordingSession_userId_timeSlotCode_idx" ON "RecordingSession"("userId", "timeSlotCode");
CREATE INDEX "RecordingSession_userId_audioExpiresAt_idx" ON "RecordingSession"("userId", "audioExpiresAt");
CREATE INDEX "RecordingSession_deletedAt_idx" ON "RecordingSession"("deletedAt");

CREATE UNIQUE INDEX "AudioChunk_recordingSessionId_sequenceIndex_key" ON "AudioChunk"("recordingSessionId", "sequenceIndex");
CREATE UNIQUE INDEX "AudioChunk_userId_clientId_key" ON "AudioChunk"("userId", "clientId");
CREATE INDEX "AudioChunk_userId_expiresAt_idx" ON "AudioChunk"("userId", "expiresAt");
CREATE INDEX "AudioChunk_uploadStatus_idx" ON "AudioChunk"("uploadStatus");

CREATE UNIQUE INDEX "Speaker_userId_label_key" ON "Speaker"("userId", "label");
CREATE INDEX "Speaker_userId_idx" ON "Speaker"("userId");

CREATE UNIQUE INDEX "Transcript_recordingSessionId_key" ON "Transcript"("recordingSessionId");
CREATE INDEX "Transcript_userId_status_idx" ON "Transcript"("userId", "status");
CREATE INDEX "Transcript_deletedAt_idx" ON "Transcript"("deletedAt");

CREATE UNIQUE INDEX "TranscriptSegment_transcriptId_sequenceIndex_key" ON "TranscriptSegment"("transcriptId", "sequenceIndex");
CREATE INDEX "TranscriptSegment_transcriptId_startMs_idx" ON "TranscriptSegment"("transcriptId", "startMs");

CREATE UNIQUE INDEX "DailySummary_userId_summaryDate_key" ON "DailySummary"("userId", "summaryDate");
CREATE INDEX "DailySummary_userId_summaryDate_idx" ON "DailySummary"("userId", "summaryDate");

CREATE UNIQUE INDEX "SummarySection_dailySummaryId_sectionKey_key" ON "SummarySection"("dailySummaryId", "sectionKey");
CREATE INDEX "SummarySection_dailySummaryId_sectionOrder_idx" ON "SummarySection"("dailySummaryId", "sectionOrder");

CREATE UNIQUE INDEX "PersonalMemory_userId_clientId_key" ON "PersonalMemory"("userId", "clientId");
CREATE INDEX "PersonalMemory_userId_category_createdAt_idx" ON "PersonalMemory"("userId", "category", "createdAt");
CREATE INDEX "PersonalMemory_deletedAt_idx" ON "PersonalMemory"("deletedAt");

CREATE INDEX "MemoryReference_memoryId_idx" ON "MemoryReference"("memoryId");
CREATE INDEX "MemoryReference_recordingSessionId_idx" ON "MemoryReference"("recordingSessionId");

CREATE UNIQUE INDEX "Task_userId_clientId_key" ON "Task"("userId", "clientId");
CREATE INDEX "Task_userId_status_dueAt_idx" ON "Task"("userId", "status", "dueAt");

CREATE UNIQUE INDEX "AIModel_modelKey_key" ON "AIModel"("modelKey");
CREATE INDEX "AIModel_category_isEnabled_idx" ON "AIModel"("category", "isEnabled");

CREATE UNIQUE INDEX "InstalledModel_userId_modelId_deviceUuid_key" ON "InstalledModel"("userId", "modelId", "deviceUuid");
CREATE INDEX "InstalledModel_userId_isActive_idx" ON "InstalledModel"("userId", "isActive");

CREATE UNIQUE INDEX "ModelDownload_userId_modelId_deviceUuid_key" ON "ModelDownload"("userId", "modelId", "deviceUuid");
CREATE INDEX "ModelDownload_userId_status_idx" ON "ModelDownload"("userId", "status");

CREATE UNIQUE INDEX "AIProcessingJob_userId_idempotencyKey_key" ON "AIProcessingJob"("userId", "idempotencyKey");
CREATE INDEX "AIProcessingJob_userId_status_jobType_idx" ON "AIProcessingJob"("userId", "status", "jobType");

CREATE INDEX "UsageRecord_userId_usageType_recordedDate_idx" ON "UsageRecord"("userId", "usageType", "recordedDate");
CREATE INDEX "Notification_userId_isRead_createdAt_idx" ON "Notification"("userId", "isRead", "createdAt");
CREATE INDEX "DataDeletionRequest_userId_requestedAt_idx" ON "DataDeletionRequest"("userId", "requestedAt");

-- Foreign Keys
ALTER TABLE "UserSettings" ADD CONSTRAINT "UserSettings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DeviceSession" ADD CONSTRAINT "DeviceSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SubscriptionEntitlement" ADD CONSTRAINT "SubscriptionEntitlement_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RecordingSession" ADD CONSTRAINT "RecordingSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AudioChunk" ADD CONSTRAINT "AudioChunk_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AudioChunk" ADD CONSTRAINT "AudioChunk_recordingSessionId_fkey" FOREIGN KEY ("recordingSessionId") REFERENCES "RecordingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Speaker" ADD CONSTRAINT "Speaker_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Transcript" ADD CONSTRAINT "Transcript_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Transcript" ADD CONSTRAINT "Transcript_recordingSessionId_fkey" FOREIGN KEY ("recordingSessionId") REFERENCES "RecordingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TranscriptSegment" ADD CONSTRAINT "TranscriptSegment_transcriptId_fkey" FOREIGN KEY ("transcriptId") REFERENCES "Transcript"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TranscriptSegment" ADD CONSTRAINT "TranscriptSegment_speakerId_fkey" FOREIGN KEY ("speakerId") REFERENCES "Speaker"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "DailySummary" ADD CONSTRAINT "DailySummary_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SummarySection" ADD CONSTRAINT "SummarySection_dailySummaryId_fkey" FOREIGN KEY ("dailySummaryId") REFERENCES "DailySummary"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PersonalMemory" ADD CONSTRAINT "PersonalMemory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MemoryReference" ADD CONSTRAINT "MemoryReference_memoryId_fkey" FOREIGN KEY ("memoryId") REFERENCES "PersonalMemory"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MemoryReference" ADD CONSTRAINT "MemoryReference_recordingSessionId_fkey" FOREIGN KEY ("recordingSessionId") REFERENCES "RecordingSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Task" ADD CONSTRAINT "Task_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InstalledModel" ADD CONSTRAINT "InstalledModel_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InstalledModel" ADD CONSTRAINT "InstalledModel_modelId_fkey" FOREIGN KEY ("modelId") REFERENCES "AIModel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ModelDownload" ADD CONSTRAINT "ModelDownload_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ModelDownload" ADD CONSTRAINT "ModelDownload_modelId_fkey" FOREIGN KEY ("modelId") REFERENCES "AIModel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AIProcessingJob" ADD CONSTRAINT "AIProcessingJob_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AIProcessingJob" ADD CONSTRAINT "AIProcessingJob_recordingSessionId_fkey" FOREIGN KEY ("recordingSessionId") REFERENCES "RecordingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UsageRecord" ADD CONSTRAINT "UsageRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DataDeletionRequest" ADD CONSTRAINT "DataDeletionRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
