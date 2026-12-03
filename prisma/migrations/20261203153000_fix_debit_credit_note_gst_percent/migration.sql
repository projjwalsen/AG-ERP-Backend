-- gstPercent is a whole percent (e.g. 18 for 18%). DECIMAL(5,4) capped at
-- 9.9999 and overflowed (P2020) on every UI-created note with GST >= 10%.
-- Match every other gstPercent column in the schema: DECIMAL(5,2).
ALTER TABLE "DebitCreditNote" ALTER COLUMN "gstPercent" SET DATA TYPE DECIMAL(5,2);
