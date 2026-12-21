DO $$ BEGIN
    CREATE TYPE "ProductUsage" AS ENUM ('NORMAL', 'WASTAGE');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    CREATE TYPE "DistillationStatus" AS ENUM ('PROCESSING', 'AWAITING_APPROVAL', 'TERMINATED', 'APPROVED', 'REJECTED');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "Product"
ADD COLUMN IF NOT EXISTS "usageType" "ProductUsage" NOT NULL DEFAULT 'NORMAL';

CREATE TABLE IF NOT EXISTS "Distillation" (
    "id" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "outputProductName" TEXT NOT NULL,
    "processingMinutes" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "status" "DistillationStatus" NOT NULL DEFAULT 'PROCESSING',
    "outputProductId" TEXT,
    "outputBatchId" TEXT,
    "outputBatchNo" TEXT,
    "outputQuantity" DECIMAL(18,3),
    "outputUnit" "ProductUnit" NOT NULL DEFAULT 'KG',
    "outputDensity" DECIMAL(10,4),
    "basePrice" DECIMAL(18,10),
    "remarks" TEXT,
    "createdById" TEXT NOT NULL,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Distillation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "DistillationInput" (
    "id" TEXT NOT NULL,
    "distillationId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "unit" "ProductUnit" NOT NULL,
    "unitCost" DECIMAL(18,2) NOT NULL,
    "totalCost" DECIMAL(18,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DistillationInput_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "DistillationWastage" (
    "id" TEXT NOT NULL,
    "distillationId" TEXT NOT NULL,
    "productId" TEXT,
    "batchId" TEXT,
    "isNewProduct" BOOLEAN NOT NULL DEFAULT false,
    "newProductName" TEXT,
    "newProductSku" TEXT,
    "quantity" DECIMAL(18,3) NOT NULL,
    "unit" "ProductUnit" NOT NULL DEFAULT 'KG',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DistillationWastage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "DistillationOverhead" (
    "id" TEXT NOT NULL,
    "distillationId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "cost" DECIMAL(18,2) NOT NULL,
    "categoryId" TEXT,
    "journalId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DistillationOverhead_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "Distillation_branchId_status_idx" ON "Distillation"("branchId", "status");
CREATE INDEX IF NOT EXISTS "Distillation_endsAt_idx" ON "Distillation"("endsAt");
CREATE INDEX IF NOT EXISTS "DistillationInput_distillationId_idx" ON "DistillationInput"("distillationId");
CREATE INDEX IF NOT EXISTS "DistillationInput_productId_batchId_idx" ON "DistillationInput"("productId", "batchId");
CREATE INDEX IF NOT EXISTS "DistillationWastage_distillationId_idx" ON "DistillationWastage"("distillationId");
CREATE INDEX IF NOT EXISTS "DistillationOverhead_distillationId_idx" ON "DistillationOverhead"("distillationId");

DO $$ BEGIN
    ALTER TABLE "Distillation" ADD CONSTRAINT "Distillation_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "Distillation" ADD CONSTRAINT "Distillation_outputProductId_fkey" FOREIGN KEY ("outputProductId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "Distillation" ADD CONSTRAINT "Distillation_outputBatchId_fkey" FOREIGN KEY ("outputBatchId") REFERENCES "InventoryBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "Distillation" ADD CONSTRAINT "Distillation_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "Distillation" ADD CONSTRAINT "Distillation_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "DistillationInput" ADD CONSTRAINT "DistillationInput_distillationId_fkey" FOREIGN KEY ("distillationId") REFERENCES "Distillation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "DistillationInput" ADD CONSTRAINT "DistillationInput_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "DistillationInput" ADD CONSTRAINT "DistillationInput_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "InventoryBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "DistillationWastage" ADD CONSTRAINT "DistillationWastage_distillationId_fkey" FOREIGN KEY ("distillationId") REFERENCES "Distillation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "DistillationWastage" ADD CONSTRAINT "DistillationWastage_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "DistillationWastage" ADD CONSTRAINT "DistillationWastage_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "InventoryBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "DistillationOverhead" ADD CONSTRAINT "DistillationOverhead_distillationId_fkey" FOREIGN KEY ("distillationId") REFERENCES "Distillation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
