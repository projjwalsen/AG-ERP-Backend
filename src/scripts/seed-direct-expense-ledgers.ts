import { ProductType, ProductUnit, ProductUsage } from "@prisma/client";
import { prisma } from "../config/db";
import { JournalService } from "../modules/journal/journal.service";
import { ProductService } from "../modules/product_master/product.service";
import { resolveAssignmentBranchIds } from "../modules/branch/master-branch";

async function main() {
    const actor = await prisma.user.findFirst({
        where: { email: "admin@ashtavinayaka.com", isActive: true }
    });
    if (!actor) throw new Error("Admin user not found");

    for (const name of ["Water", "Electricity"]) {
        const category = await JournalService.createDirectExpenseLedger(actor, name);
        console.log(`Ledger: ${category.name} (${category.id})`);
    }

    const existing = await prisma.product.findFirst({
        where: { name: { equals: "Wastage 1", mode: "insensitive" } }
    });
    if (existing) {
        const updated = await prisma.product.update({
            where: { id: existing.id },
            data: { usageType: ProductUsage.WASTAGE, isActive: true }
        });
        console.log(`Product already existed, set to wastage: ${updated.name}`);
    } else {
        const product = await ProductService.createProduct(actor, {
            name: "Wastage 1",
            category: "Wastage",
            productType: ProductType.BOTH,
            usageType: ProductUsage.WASTAGE,
            baseUnit: ProductUnit.KG,
            operationalUnit: ProductUnit.KG,
            sellPricePerUnit: 0,
            branchIds: await resolveAssignmentBranchIds(prisma, actor.branchId)
        });
        console.log(`Product: ${product.name} ${product.usageType}`);
    }
}

main()
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
