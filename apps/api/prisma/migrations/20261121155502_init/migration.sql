-- CreateTable
CREATE TABLE "provider_configs" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "encryptedSecrets" TEXT NOT NULL,
    "options" JSONB NOT NULL DEFAULT '{}',
    "enabledCapabilities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "priority" INTEGER NOT NULL DEFAULT 100,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "health" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "provider_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "capability_routes" (
    "capability" TEXT NOT NULL,
    "chain" TEXT[],
    "failoverEnabled" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "capability_routes_pkey" PRIMARY KEY ("capability")
);

-- CreateTable
CREATE TABLE "render_jobs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "capability" TEXT NOT NULL,
    "providerConfigId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "idempotencyKey" TEXT,
    "input" JSONB,
    "output" JSONB,
    "error" JSONB,
    "bullJobId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "render_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assets" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "meta" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contents" (
    "id" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "track" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "authorFans" TEXT,
    "coverUrl" TEXT,
    "workUrl" TEXT,
    "likeCount" INTEGER NOT NULL DEFAULT 0,
    "commentCount" INTEGER NOT NULL DEFAULT 0,
    "collectCount" INTEGER NOT NULL DEFAULT 0,
    "shareCount" INTEGER NOT NULL DEFAULT 0,
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "topics" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "publishedAt" TIMESTAMP(3),
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ranking_snapshots" (
    "id" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "rankDate" TEXT NOT NULL,
    "track" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ranking_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_call_logs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "capability" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "providerConfigId" TEXT,
    "operation" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "errorCode" TEXT,
    "cost" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_call_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "provider_configs_providerId_idx" ON "provider_configs"("providerId");

-- CreateIndex
CREATE UNIQUE INDEX "render_jobs_idempotencyKey_key" ON "render_jobs"("idempotencyKey");

-- CreateIndex
CREATE INDEX "render_jobs_userId_status_idx" ON "render_jobs"("userId", "status");

-- CreateIndex
CREATE INDEX "render_jobs_capability_createdAt_idx" ON "render_jobs"("capability", "createdAt");

-- CreateIndex
CREATE INDEX "assets_userId_kind_idx" ON "assets"("userId", "kind");

-- CreateIndex
CREATE INDEX "contents_platform_track_fetchedAt_idx" ON "contents"("platform", "track", "fetchedAt");

-- CreateIndex
CREATE INDEX "contents_platform_likeCount_idx" ON "contents"("platform", "likeCount");

-- CreateIndex
CREATE INDEX "ranking_snapshots_rankDate_idx" ON "ranking_snapshots"("rankDate");

-- CreateIndex
CREATE UNIQUE INDEX "ranking_snapshots_platform_rankDate_track_key" ON "ranking_snapshots"("platform", "rankDate", "track");

-- CreateIndex
CREATE INDEX "provider_call_logs_capability_createdAt_idx" ON "provider_call_logs"("capability", "createdAt");

-- CreateIndex
CREATE INDEX "provider_call_logs_providerId_createdAt_idx" ON "provider_call_logs"("providerId", "createdAt");
