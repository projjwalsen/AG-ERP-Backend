-- CreateEnum
CREATE TYPE "JournalGroupType" AS ENUM ('ASSET', 'LIABILITY', 'EXPENSES', 'INCOME');

-- AlterTable JournalHead
ALTER TABLE "JournalHead" ADD COLUMN "groupType" "JournalGroupType";
CREATE INDEX "JournalHead_groupType_idx" ON "JournalHead"("groupType");

-- AlterTable JournalCategory
ALTER TABLE "JournalCategory" ADD COLUMN "isTdsApplicable" BOOLEAN;
ALTER TABLE "JournalCategory" ADD COLUMN "isTcsApplicable" BOOLEAN;

-- AlterTable Journal
ALTER TABLE "Journal" ADD COLUMN "isTdsApplicable" BOOLEAN;
ALTER TABLE "Journal" ADD COLUMN "tdsPercent" DECIMAL(5,2);
ALTER TABLE "Journal" ADD COLUMN "tdsAmount" DECIMAL(18,2);
ALTER TABLE "Journal" ADD COLUMN "isTcsApplicable" BOOLEAN;
ALTER TABLE "Journal" ADD COLUMN "tcsPercent" DECIMAL(5,2);
ALTER TABLE "Journal" ADD COLUMN "tcsAmount" DECIMAL(18,2);

-- AlterTable Purchase
ALTER TABLE "Purchase" ADD COLUMN "isTdsApplicable" BOOLEAN;
ALTER TABLE "Purchase" ADD COLUMN "tdsPercent" DECIMAL(5,2);
ALTER TABLE "Purchase" ADD COLUMN "tdsAmount" DECIMAL(18,2);
ALTER TABLE "Purchase" ADD COLUMN "isTcsApplicable" BOOLEAN;
ALTER TABLE "Purchase" ADD COLUMN "tcsPercent" DECIMAL(5,2);
ALTER TABLE "Purchase" ADD COLUMN "tcsAmount" DECIMAL(18,2);

-- AlterTable Sale
ALTER TABLE "Sale" ADD COLUMN "isTdsApplicable" BOOLEAN;
ALTER TABLE "Sale" ADD COLUMN "tdsPercent" DECIMAL(5,2);
ALTER TABLE "Sale" ADD COLUMN "tdsAmount" DECIMAL(18,2);
ALTER TABLE "Sale" ADD COLUMN "isTcsApplicable" BOOLEAN;
ALTER TABLE "Sale" ADD COLUMN "tcsPercent" DECIMAL(5,2);
