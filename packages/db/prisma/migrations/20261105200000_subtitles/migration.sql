-- AlterTable
ALTER TABLE "SubtitleTrack" ADD COLUMN     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "externalId" TEXT,
ADD COLUMN     "forced" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "format" TEXT NOT NULL DEFAULT 'srt',
ADD COLUMN     "hearingImpaired" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "SubtitleTrack_path_key" ON "SubtitleTrack"("path");

-- CreateIndex
CREATE INDEX "SubtitleTrack_mediaFileId_idx" ON "SubtitleTrack"("mediaFileId");

