-- Built-in client: seeding limits, a cap on active downloads, and optional router port mapping.
ALTER TABLE "DownloadClientConfig" ADD COLUMN "seedRatio" DOUBLE PRECISION;
ALTER TABLE "DownloadClientConfig" ADD COLUMN "seedHours" INTEGER;
ALTER TABLE "DownloadClientConfig" ADD COLUMN "maxActive" INTEGER;
ALTER TABLE "DownloadClientConfig" ADD COLUMN "mapPort" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "DownloadJob" ADD COLUMN "seedingSince" TIMESTAMP(3);
ALTER TABLE "DownloadJob" ADD COLUMN "downloadHold" TEXT;
