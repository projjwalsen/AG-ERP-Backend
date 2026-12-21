ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "advanceRefNo" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Transaction_advanceRefNo_key" ON "Transaction"("advanceRefNo");
