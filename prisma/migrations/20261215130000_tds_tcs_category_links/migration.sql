-- AlterTable Purchase
ALTER TABLE "Purchase" ADD COLUMN IF NOT EXISTS "tdsCategoryId" TEXT;
ALTER TABLE "Purchase" ADD COLUMN IF NOT EXISTS "tcsCategoryId" TEXT;

-- AlterTable Sale
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "tdsCategoryId" TEXT;
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "tcsCategoryId" TEXT;

-- AlterTable Journal
ALTER TABLE "Journal" ADD COLUMN IF NOT EXISTS "tdsCategoryId" TEXT;
ALTER TABLE "Journal" ADD COLUMN IF NOT EXISTS "tcsCategoryId" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Purchase_tdsCategoryId_fkey') THEN
    ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_tdsCategoryId_fkey"
      FOREIGN KEY ("tdsCategoryId") REFERENCES "JournalCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Purchase_tcsCategoryId_fkey') THEN
    ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_tcsCategoryId_fkey"
      FOREIGN KEY ("tcsCategoryId") REFERENCES "JournalCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Sale_tdsCategoryId_fkey') THEN
    ALTER TABLE "Sale" ADD CONSTRAINT "Sale_tdsCategoryId_fkey"
      FOREIGN KEY ("tdsCategoryId") REFERENCES "JournalCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Sale_tcsCategoryId_fkey') THEN
    ALTER TABLE "Sale" ADD CONSTRAINT "Sale_tcsCategoryId_fkey"
      FOREIGN KEY ("tcsCategoryId") REFERENCES "JournalCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Journal_tdsCategoryId_fkey') THEN
    ALTER TABLE "Journal" ADD CONSTRAINT "Journal_tdsCategoryId_fkey"
      FOREIGN KEY ("tdsCategoryId") REFERENCES "JournalCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Journal_tcsCategoryId_fkey') THEN
    ALTER TABLE "Journal" ADD CONSTRAINT "Journal_tcsCategoryId_fkey"
      FOREIGN KEY ("tcsCategoryId") REFERENCES "JournalCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
