-- AlterTable
ALTER TABLE "WatchProgress" ADD COLUMN     "watchedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "WatchProgress_userId_updatedAt_idx" ON "WatchProgress"("userId", "updatedAt");

