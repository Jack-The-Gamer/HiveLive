/*
  Warnings:

  - Added the required column `title` to the `DownloadJob` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "DownloadClientConfig" ADD COLUMN     "savePath" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "DownloadJob" ADD COLUMN     "downloadedPath" TEXT,
ADD COLUMN     "errorMessage" TEXT,
ADD COLUMN     "infoHash" TEXT,
ADD COLUMN     "sizeBytes" BIGINT,
ADD COLUMN     "title" TEXT NOT NULL;

-- CreateIndex
CREATE INDEX "DownloadJob_status_idx" ON "DownloadJob"("status");

-- CreateIndex
CREATE INDEX "DownloadJob_infoHash_idx" ON "DownloadJob"("infoHash");
