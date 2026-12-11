-- AlterTable
ALTER TABLE "Purchase" ADD COLUMN IF NOT EXISTS "attachmentOriginalName" TEXT;
ALTER TABLE "Purchase" ADD COLUMN IF NOT EXISTS "attachmentStoredName" TEXT;
ALTER TABLE "Purchase" ADD COLUMN IF NOT EXISTS "attachmentMimeType" TEXT;
ALTER TABLE "Purchase" ADD COLUMN IF NOT EXISTS "attachmentSizeBytes" INTEGER;
ALTER TABLE "Purchase" ADD COLUMN IF NOT EXISTS "attachmentUploadedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "attachmentOriginalName" TEXT;
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "attachmentStoredName" TEXT;
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "attachmentMimeType" TEXT;
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "attachmentSizeBytes" INTEGER;
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "attachmentUploadedAt" TIMESTAMP(3);
