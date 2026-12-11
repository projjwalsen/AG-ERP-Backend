-- AlterEnum: add THIRD_PARTY settlement type
-- Must be committed before the value can be used in DML (next migration).
ALTER TYPE "SettlementType" ADD VALUE IF NOT EXISTS 'THIRD_PARTY';
