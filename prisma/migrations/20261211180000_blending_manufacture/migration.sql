-- CreateEnum
CREATE TYPE "ManufactureType" AS ENUM ('BLENDING');

-- AlterTable: ProductManufacture — blending fields + optional recipe
ALTER TABLE "ProductManufacture" ALTER COLUMN "recipeId" DROP NOT NULL;
ALTER TABLE "ProductManufacture" ADD COLUMN "manufactureType" "ManufactureType" NOT NULL DEFAULT 'BLENDING';
ALTER TABLE "ProductManufacture" ADD COLUMN "outputDensity" DECIMAL(10,4);
ALTER TABLE "ProductManufacture" ADD COLUMN "overheadCost" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- AlterTable: snapshot density on each consumption line
ALTER TABLE "ProductManufactureConsumption" ADD COLUMN "density" DECIMAL(10,4);

-- CreateIndex
CREATE INDEX "ProductManufacture_manufactureType_idx" ON "ProductManufacture"("manufactureType");
