-- The bank or cash account a journal is paid from or received into. Empty on existing journals.
ALTER TABLE "Journal" ADD COLUMN IF NOT EXISTS "paymentLedgerId" TEXT;

CREATE INDEX IF NOT EXISTS "Journal_paymentLedgerId_idx" ON "Journal"("paymentLedgerId");

ALTER TABLE "Journal" DROP CONSTRAINT IF EXISTS "Journal_paymentLedgerId_fkey";
ALTER TABLE "Journal" ADD CONSTRAINT "Journal_paymentLedgerId_fkey" FOREIGN KEY ("paymentLedgerId") REFERENCES "Ledger"("id") ON DELETE SET NULL ON UPDATE CASCADE;
