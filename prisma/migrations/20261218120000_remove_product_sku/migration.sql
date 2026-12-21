DROP INDEX IF EXISTS "Product_sku_idx";
DROP INDEX IF EXISTS "Product_sku_key";
ALTER TABLE "Product" DROP COLUMN IF EXISTS "sku";
