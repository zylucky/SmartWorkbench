-- AlterTable
ALTER TABLE "provider_call_logs" ADD COLUMN     "costAmount" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "provider_call_logs_createdAt_idx" ON "provider_call_logs"("createdAt");
