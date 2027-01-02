CREATE INDEX IF NOT EXISTS "Transaction_status_direction_transactionDate_idx"
    ON "Transaction"("status", "direction", "transactionDate");

CREATE INDEX IF NOT EXISTS "Transaction_branchId_status_direction_transactionDate_idx"
    ON "Transaction"("branchId", "status", "direction", "transactionDate");

CREATE INDEX IF NOT EXISTS "Purchase_status_invoiceDate_idx"
    ON "Purchase"("status", "invoiceDate");

CREATE INDEX IF NOT EXISTS "Purchase_branchId_status_invoiceDate_idx"
    ON "Purchase"("branchId", "status", "invoiceDate");

CREATE INDEX IF NOT EXISTS "Sale_status_invoiceDate_idx"
    ON "Sale"("status", "invoiceDate");

CREATE INDEX IF NOT EXISTS "Sale_branchId_status_invoiceDate_idx"
    ON "Sale"("branchId", "status", "invoiceDate");
