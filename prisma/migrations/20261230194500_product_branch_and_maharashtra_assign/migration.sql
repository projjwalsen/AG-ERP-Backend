-- CreateTable
CREATE TABLE IF NOT EXISTS "ProductBranch" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductBranch_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ProductBranch_productId_branchId_key" ON "ProductBranch"("productId", "branchId");
CREATE INDEX IF NOT EXISTS "ProductBranch_productId_idx" ON "ProductBranch"("productId");
CREATE INDEX IF NOT EXISTS "ProductBranch_branchId_idx" ON "ProductBranch"("branchId");

ALTER TABLE "ProductBranch" DROP CONSTRAINT IF EXISTS "ProductBranch_productId_fkey";
ALTER TABLE "ProductBranch" ADD CONSTRAINT "ProductBranch_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ProductBranch" DROP CONSTRAINT IF EXISTS "ProductBranch_branchId_fkey";
ALTER TABLE "ProductBranch" ADD CONSTRAINT "ProductBranch_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Assign every existing agency and product to the Maharashtra branch.
INSERT INTO "AgencyBranch" ("id", "agencyId", "branchId", "openingBalance", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, a."id", b."id", 0, true, NOW(), NOW()
FROM "Agency" a
CROSS JOIN "Branch" b
WHERE
    b."state" ILIKE 'Maharashtra'
    OR b."name" ILIKE '%Maharashtra%'
    OR b."code" ILIKE '%-MH'
ON CONFLICT ("agencyId", "branchId") DO NOTHING;

INSERT INTO "ProductBranch" ("id", "productId", "branchId", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, p."id", b."id", true, NOW(), NOW()
FROM "Product" p
CROSS JOIN "Branch" b
WHERE
    b."state" ILIKE 'Maharashtra'
    OR b."name" ILIKE '%Maharashtra%'
    OR b."code" ILIKE '%-MH'
ON CONFLICT ("productId", "branchId") DO NOTHING;

INSERT INTO "Inventory" ("id", "branchId", "productId", "currentStockKG", "currentStockLTR", "createdAt", "lastUpdated")
SELECT gen_random_uuid()::text, b."id", p."id", 0, 0, NOW(), NOW()
FROM "Product" p
CROSS JOIN "Branch" b
WHERE
    b."state" ILIKE 'Maharashtra'
    OR b."name" ILIKE '%Maharashtra%'
    OR b."code" ILIKE '%-MH'
ON CONFLICT ("branchId", "productId") DO NOTHING;
