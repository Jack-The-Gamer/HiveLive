-- CreateEnum
CREATE TYPE "MatchStatus" AS ENUM ('UNMATCHED', 'MATCHED', 'NEEDS_REVIEW');

-- AlterTable
ALTER TABLE "LibraryItem" ADD COLUMN     "cast" JSONB,
ADD COLUMN     "matchStatus" "MatchStatus" NOT NULL DEFAULT 'UNMATCHED',
ADD COLUMN     "metadataNote" TEXT,
ADD COLUMN     "metadataProvider" TEXT,
ADD COLUMN     "metadataUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "rating" DOUBLE PRECISION,
ADD COLUMN     "tagline" TEXT;

-- CreateTable
CREATE TABLE "AppSetting" (
    "key" TEXT NOT NULL,
    "value" JSONB,
    "valueEnc" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key")
);

