-- AlterTable
ALTER TABLE "MediaFile" ADD COLUMN     "durationSecs" DOUBLE PRECISION,
ADD COLUMN     "height" INTEGER,
ADD COLUMN     "probe" JSONB,
ADD COLUMN     "probedAt" TIMESTAMP(3),
ADD COLUMN     "width" INTEGER;

