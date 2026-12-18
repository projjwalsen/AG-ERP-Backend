CREATE TYPE "OrderLineType" AS ENUM ('INVENTORY', 'ASSET');

ALTER TABLE "PurchaseOrder"
ADD COLUMN "orderType" "OrderLineType" NOT NULL DEFAULT 'INVENTORY';

ALTER TABLE "SalesOrder"
ADD COLUMN "orderType" "OrderLineType" NOT NULL DEFAULT 'INVENTORY';

ALTER TABLE "PurchaseOrderItem"
ALTER COLUMN "productId" DROP NOT NULL;

ALTER TABLE "PurchaseOrderItem"
ADD COLUMN "assetName" TEXT,
ADD COLUMN "ledgerGroupId" TEXT,
ADD COLUMN "ledgerSubGroupId" TEXT,
ADD COLUMN "ledgerCategory" "LedgerType",
ADD COLUMN "ledgerId" TEXT,
ADD COLUMN "journalId" TEXT;

ALTER TABLE "SalesOrderItem"
ALTER COLUMN "productId" DROP NOT NULL;

ALTER TABLE "SalesOrderItem"
ADD COLUMN "assetName" TEXT,
ADD COLUMN "ledgerGroupId" TEXT,
ADD COLUMN "ledgerSubGroupId" TEXT,
ADD COLUMN "ledgerCategory" "LedgerType",
ADD COLUMN "ledgerId" TEXT,
ADD COLUMN "journalId" TEXT;

ALTER TABLE "PurchaseItem"
ALTER COLUMN "productId" DROP NOT NULL;

ALTER TABLE "PurchaseItem"
ALTER COLUMN "batchNo" SET DEFAULT '';

ALTER TABLE "PurchaseItem"
ADD COLUMN "assetName" TEXT,
ADD COLUMN "ledgerId" TEXT;

ALTER TABLE "SalesItem"
ALTER COLUMN "productId" DROP NOT NULL;

ALTER TABLE "SalesItem"
ALTER COLUMN "batchId" DROP NOT NULL;

ALTER TABLE "SalesItem"
ADD COLUMN "assetName" TEXT,
ADD COLUMN "ledgerId" TEXT;

CREATE UNIQUE INDEX "PurchaseOrderItem_journalId_key" ON "PurchaseOrderItem"("journalId");
CREATE UNIQUE INDEX "SalesOrderItem_journalId_key" ON "SalesOrderItem"("journalId");

CREATE INDEX "PurchaseOrderItem_ledgerGroupId_idx" ON "PurchaseOrderItem"("ledgerGroupId");
CREATE INDEX "PurchaseOrderItem_ledgerSubGroupId_idx" ON "PurchaseOrderItem"("ledgerSubGroupId");
CREATE INDEX "PurchaseOrderItem_ledgerId_idx" ON "PurchaseOrderItem"("ledgerId");
CREATE INDEX "SalesOrderItem_ledgerGroupId_idx" ON "SalesOrderItem"("ledgerGroupId");
CREATE INDEX "SalesOrderItem_ledgerSubGroupId_idx" ON "SalesOrderItem"("ledgerSubGroupId");
CREATE INDEX "SalesOrderItem_ledgerId_idx" ON "SalesOrderItem"("ledgerId");
CREATE INDEX "PurchaseItem_ledgerId_idx" ON "PurchaseItem"("ledgerId");
CREATE INDEX "SalesItem_ledgerId_idx" ON "SalesItem"("ledgerId");

ALTER TABLE "PurchaseOrderItem"
ADD CONSTRAINT "PurchaseOrderItem_ledgerGroupId_fkey"
FOREIGN KEY ("ledgerGroupId") REFERENCES "LedgerGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PurchaseOrderItem"
ADD CONSTRAINT "PurchaseOrderItem_ledgerSubGroupId_fkey"
FOREIGN KEY ("ledgerSubGroupId") REFERENCES "LedgerGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PurchaseOrderItem"
ADD CONSTRAINT "PurchaseOrderItem_ledgerId_fkey"
FOREIGN KEY ("ledgerId") REFERENCES "Ledger"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PurchaseOrderItem"
ADD CONSTRAINT "PurchaseOrderItem_journalId_fkey"
FOREIGN KEY ("journalId") REFERENCES "Journal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "SalesOrderItem"
ADD CONSTRAINT "SalesOrderItem_ledgerGroupId_fkey"
FOREIGN KEY ("ledgerGroupId") REFERENCES "LedgerGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "SalesOrderItem"
ADD CONSTRAINT "SalesOrderItem_ledgerSubGroupId_fkey"
FOREIGN KEY ("ledgerSubGroupId") REFERENCES "LedgerGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "SalesOrderItem"
ADD CONSTRAINT "SalesOrderItem_ledgerId_fkey"
FOREIGN KEY ("ledgerId") REFERENCES "Ledger"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "SalesOrderItem"
ADD CONSTRAINT "SalesOrderItem_journalId_fkey"
FOREIGN KEY ("journalId") REFERENCES "Journal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PurchaseItem"
ADD CONSTRAINT "PurchaseItem_ledgerId_fkey"
FOREIGN KEY ("ledgerId") REFERENCES "Ledger"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "SalesItem"
ADD CONSTRAINT "SalesItem_ledgerId_fkey"
FOREIGN KEY ("ledgerId") REFERENCES "Ledger"("id") ON DELETE SET NULL ON UPDATE CASCADE;
