-- CreateTable
CREATE TABLE "topics" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'hotspot',
    "sourceTitle" TEXT,
    "sourceUrl" TEXT,
    "platform" TEXT,
    "track" TEXT,
    "script" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'draft',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "topics_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "topics_userId_status_idx" ON "topics"("userId", "status");

-- CreateIndex
CREATE INDEX "topics_createdAt_idx" ON "topics"("createdAt");
