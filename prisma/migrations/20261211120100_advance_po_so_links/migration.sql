-- AlterTable: link advances to PO / SO
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "purchaseOrderId" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "salesOrderId" TEXT;

-- Migrate historical LUMPSUM rows that actually used third party
UPDATE "Transaction"
SET "settlementType" = 'THIRD_PARTY'
WHERE "settlementType" = 'LUMPSUM'
  AND "thirdPartyAgencyId" IS NOT NULL;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Transaction_purchaseOrderId_idx" ON "Transaction"("purchaseOrderId");
CREATE INDEX IF NOT EXISTS "Transaction_salesOrderId_idx" ON "Transaction"("salesOrderId");

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Transaction_purchaseOrderId_fkey'
  ) THEN
    ALTER TABLE "Transaction"
      ADD CONSTRAINT "Transaction_purchaseOrderId_fkey"
      FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Transaction_salesOrderId_fkey'
  ) THEN
    ALTER TABLE "Transaction"
      ADD CONSTRAINT "Transaction_salesOrderId_fkey"
      FOREIGN KEY ("salesOrderId") REFERENCES "SalesOrder"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
