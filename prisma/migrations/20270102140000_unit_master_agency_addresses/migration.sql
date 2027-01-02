-- CreateEnum
CREATE TYPE "AgencyAddressType" AS ENUM ('BILLING', 'SHIPPING', 'BOTH');

-- AlterTable
ALTER TABLE "Sale" ADD COLUMN     "billingAddress" JSONB,
ADD COLUMN     "shippingAddress" JSONB;

-- CreateTable
CREATE TABLE "AgencyAddress" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "type" "AgencyAddressType" NOT NULL,
    "label" TEXT,
    "addressLine1" TEXT NOT NULL,
    "addressLine2" TEXT,
    "city" TEXT,
    "state" TEXT,
    "stateCode" TEXT,
    "pinCode" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgencyAddress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Unit" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "baseUnit" "ProductUnit" NOT NULL,
    "conversionFactor" DECIMAL(18,6) NOT NULL DEFAULT 1,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Unit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgencyAddress_agencyId_idx" ON "AgencyAddress"("agencyId");

-- CreateIndex
CREATE UNIQUE INDEX "Unit_symbol_key" ON "Unit"("symbol");

-- AddForeignKey
ALTER TABLE "AgencyAddress" ADD CONSTRAINT "AgencyAddress_agencyId_fkey" FOREIGN KEY ("agencyId") REFERENCES "Agency"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The units stock is kept in.
INSERT INTO "Unit" ("id", "name", "symbol", "baseUnit", "conversionFactor", "isSystem", "updatedAt")
VALUES
    (gen_random_uuid()::text, 'Kilogram', 'KG', 'KG', 1, true, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Litre', 'LTR', 'LTR', 1, true, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Metric Ton', 'MT', 'KG', 1000, true, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Numbers', 'NOS', 'NOS', 1, true, CURRENT_TIMESTAMP)
ON CONFLICT ("symbol") DO NOTHING;
