ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "isRcm" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Journal"
ADD COLUMN IF NOT EXISTS "gstPercent" DECIMAL(5,2),
ADD COLUMN IF NOT EXISTS "isRcm" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "referenceSaleId" TEXT,
ADD COLUMN IF NOT EXISTS "referencePurchaseId" TEXT,
ADD COLUMN IF NOT EXISTS "rcmAccount" TEXT,
ADD COLUMN IF NOT EXISTS "rcmSourceJournalId" TEXT;

CREATE INDEX IF NOT EXISTS "Journal_referenceSaleId_idx" ON "Journal"("referenceSaleId");
CREATE INDEX IF NOT EXISTS "Journal_referencePurchaseId_idx" ON "Journal"("referencePurchaseId");
CREATE INDEX IF NOT EXISTS "Journal_rcmSourceJournalId_idx" ON "Journal"("rcmSourceJournalId");

ALTER TABLE "Journal" DROP CONSTRAINT IF EXISTS "Journal_referenceSaleId_fkey";
ALTER TABLE "Journal" ADD CONSTRAINT "Journal_referenceSaleId_fkey" FOREIGN KEY ("referenceSaleId") REFERENCES "Sale"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Journal" DROP CONSTRAINT IF EXISTS "Journal_referencePurchaseId_fkey";
ALTER TABLE "Journal" ADD CONSTRAINT "Journal_referencePurchaseId_fkey" FOREIGN KEY ("referencePurchaseId") REFERENCES "Purchase"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Journal" DROP CONSTRAINT IF EXISTS "Journal_rcmSourceJournalId_fkey";
ALTER TABLE "Journal" ADD CONSTRAINT "Journal_rcmSourceJournalId_fkey" FOREIGN KEY ("rcmSourceJournalId") REFERENCES "Journal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
