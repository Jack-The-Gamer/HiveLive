-- CreateTable
CREATE TABLE "P2pEntry" (
    "infoHash" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "normalizedTitle" TEXT NOT NULL,
    "mediaType" TEXT NOT NULL,
    "year" INTEGER,
    "season" INTEGER,
    "episode" INTEGER,
    "quality" TEXT,
    "language" TEXT,
    "tmdbId" INTEGER,
    "sizeBytes" BIGINT NOT NULL,
    "metadataHash" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "P2pEntry_pkey" PRIMARY KEY ("infoHash")
);

-- CreateTable
CREATE TABLE "P2pAnnouncement" (
    "infoHash" TEXT NOT NULL,
    "peerId" TEXT NOT NULL,
    "seeding" BOOLEAN NOT NULL,
    "lastSeen" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "P2pAnnouncement_pkey" PRIMARY KEY ("infoHash","peerId")
);

-- CreateIndex
CREATE INDEX "P2pEntry_normalizedTitle_idx" ON "P2pEntry"("normalizedTitle");

-- CreateIndex
CREATE INDEX "P2pAnnouncement_peerId_idx" ON "P2pAnnouncement"("peerId");

-- CreateIndex
CREATE INDEX "P2pAnnouncement_lastSeen_idx" ON "P2pAnnouncement"("lastSeen");

-- AddForeignKey
ALTER TABLE "P2pAnnouncement" ADD CONSTRAINT "P2pAnnouncement_infoHash_fkey" FOREIGN KEY ("infoHash") REFERENCES "P2pEntry"("infoHash") ON DELETE CASCADE ON UPDATE CASCADE;
