-- AlterTable
ALTER TABLE "DownloadClientConfig" ADD COLUMN     "localPath" TEXT,
ADD COLUMN     "remotePath" TEXT;

-- AlterTable
ALTER TABLE "DownloadJob" ADD COLUMN     "libraryItemId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "MediaFile_path_key" ON "MediaFile"("path");

-- AddForeignKey
ALTER TABLE "DownloadJob" ADD CONSTRAINT "DownloadJob_libraryItemId_fkey" FOREIGN KEY ("libraryItemId") REFERENCES "LibraryItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

