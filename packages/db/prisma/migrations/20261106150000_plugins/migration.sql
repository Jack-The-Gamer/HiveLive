-- AlterTable
ALTER TABLE "Plugin" ADD COLUMN     "errorAt" TIMESTAMP(3),
ADD COLUMN     "lastError" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL;

