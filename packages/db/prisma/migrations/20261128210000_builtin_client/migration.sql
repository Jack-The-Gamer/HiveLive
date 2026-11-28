-- AlterTable
ALTER TABLE "DownloadClientConfig" ADD COLUMN     "downloadLimitKib" INTEGER,
ADD COLUMN     "uploadLimitKib" INTEGER;

-- CreateTable
CREATE TABLE "BuiltinTorrent" (
    "infoHash" TEXT NOT NULL,
    "sourceEnc" TEXT NOT NULL,
    "torrentFileEnc" TEXT,
    "name" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL DEFAULT 0,
    "progress" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "bitfield" BYTEA,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "uploadedBytes" BIGINT NOT NULL DEFAULT 0,
    "tags" TEXT[],
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BuiltinTorrent_pkey" PRIMARY KEY ("infoHash")
);

