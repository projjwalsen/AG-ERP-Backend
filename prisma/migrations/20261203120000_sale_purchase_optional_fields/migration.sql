-- Optional purchase LR date, sale transporter, and sale bank account.
ALTER TABLE "PurchaseTransport" ADD COLUMN IF NOT EXISTS "lrDate" TIMESTAMP(3);

ALTER TABLE "SaleTransport" ADD COLUMN IF NOT EXISTS "transporterId" TEXT;
ALTER TABLE "SaleTransport" ADD COLUMN IF NOT EXISTS "transporterName" TEXT;

ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "bankAccountId" TEXT;

CREATE INDEX IF NOT EXISTS "Sale_bankAccountId_idx" ON "Sale"("bankAccountId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Sale_bankAccountId_fkey'
  ) THEN
    ALTER TABLE "Sale"
      ADD CONSTRAINT "Sale_bankAccountId_fkey"
      FOREIGN KEY ("bankAccountId") REFERENCES "BankAccount"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
