import { AgencyType, Prisma } from "@prisma/client";
import { ApiError } from "../../core/middleware/errorHandler";
import { prisma } from "../../config/db";
import { restrictedBranchId, restrictedBranchIds } from "../../core/branchScope";

type DbClient = Prisma.TransactionClient | typeof prisma;

const branchSelect = {
    id: true,
    name: true,
    code: true,
    state: true,
} as const;

export function readBranchIds(payload: {
    branchIds?: unknown;
    branches?: unknown;
    branchId?: unknown;
}): string[] {
    const raw: unknown[] = [];
    if (Array.isArray(payload.branchIds)) raw.push(...payload.branchIds);
    if (Array.isArray(payload.branches)) {
        for (const row of payload.branches) {
            if (typeof row === "string") raw.push(row);
            else if (row && typeof row === "object" && "branchId" in row) {
                raw.push((row as { branchId: unknown }).branchId);
            }
        }
    }
    if (typeof payload.branchId === "string") raw.push(payload.branchId);

    return [...new Set(raw.map((value) => String(value || "").trim()).filter(Boolean))];
}

export async function requireActiveBranches(client: DbClient, branchIds: string[]) {
    if (branchIds.length === 0) {
        throw new ApiError("Select a branch", 400);
    }
    // A product or agency belongs to exactly one branch.
    if (branchIds.length > 1) {
        throw new ApiError("Only one branch can be assigned", 400);
    }

    const branches = await client.branch.findMany({
        where: { id: { in: branchIds }, isActive: true },
        select: { id: true },
    });
    if (branches.length !== branchIds.length) {
        throw new ApiError("The selected branch is invalid or inactive", 400);
    }
    return branchIds;
}

export async function findMaharashtraBranch(client: DbClient = prisma) {
    return client.branch.findFirst({
        where: {
            isActive: true,
            OR: [
                { state: { equals: "Maharashtra", mode: "insensitive" } },
                { name: { contains: "Maharashtra", mode: "insensitive" } },
                { code: { endsWith: "-MH", mode: "insensitive" } },
            ],
        },
        select: branchSelect,
        orderBy: { createdAt: "asc" },
    });
}

export async function resolveAssignmentBranchIds(
    client: DbClient,
    preferredBranchId?: string | null
) {
    const branchId = preferredBranchId || restrictedBranchId();
    if (branchId) {
        const branch = await client.branch.findFirst({
            where: { id: branchId, isActive: true },
            select: { id: true },
        });
        if (branch) return [branch.id];
    }
    const scopedIds = restrictedBranchIds();
    if (scopedIds.length) {
        // One branch per product and agency, so a user with several branches gets the first.
        const branch = await client.branch.findFirst({
            where: { id: { in: scopedIds }, isActive: true },
            select: { id: true },
            orderBy: { createdAt: "asc" },
        });
        if (branch) return [branch.id];
    }

    const maharashtra = await findMaharashtraBranch(client);
    if (maharashtra) return [maharashtra.id];

    const fallback = await client.branch.findFirst({
        where: { isActive: true },
        select: { id: true },
        orderBy: { createdAt: "asc" },
    });
    return fallback ? [fallback.id] : [];
}

export async function assignProductToBranches(
    client: DbClient,
    productId: string,
    branchIds: string[]
) {
    const uniqueBranchIds = [...new Set(branchIds.filter(Boolean))];
    if (uniqueBranchIds.length === 0) return;

    await client.productBranch.createMany({
        data: uniqueBranchIds.map((branchId) => ({
            productId,
            branchId,
            isActive: true,
        })),
        skipDuplicates: true,
    });

    for (const branchId of uniqueBranchIds) {
        await client.inventory.upsert({
            where: { branchId_productId: { branchId, productId } },
            update: {},
            create: {
                branchId,
                productId,
                currentStockKG: 0,
                currentStockLTR: 0,
            },
        });
    }
}

export async function replaceProductBranches(
    client: DbClient,
    productId: string,
    branchIds: string[]
) {
    await requireActiveBranches(client, branchIds);
    const elsewhere = { productId, branchId: { notIn: branchIds } };

    // Moving a product with history would leave its stock and entries in a
    // branch where the product is no longer visible.
    if (await client.productBranch.count({ where: elsewhere })) {
        const used = [
            await client.inventoryBatch.findFirst({ where: elsewhere, select: { id: true } }),
            await client.productLedgerEntry.findFirst({
                where: { productLedger: { productId }, branchId: { notIn: branchIds } }, select: { id: true },
            }),
            await client.inventory.findFirst({
                where: {
                    ...elsewhere,
                    OR: [{ currentStockKG: { not: 0 } }, { currentStockLTR: { not: 0 } }],
                },
                select: { id: true },
            }),
            await client.purchaseItem.findFirst({
                where: { productId, purchase: { branchId: { notIn: branchIds } } }, select: { id: true },
            }),
            await client.salesItem.findFirst({
                where: { productId, sale: { branchId: { notIn: branchIds } } }, select: { id: true },
            }),
            await client.purchaseOrderItem.findFirst({
                where: { productId, purchaseOrder: { branchId: { notIn: branchIds } } }, select: { id: true },
            }),
            await client.salesOrderItem.findFirst({
                where: { productId, salesOrder: { branchId: { notIn: branchIds } } }, select: { id: true },
            }),
        ];
        if (used.some(Boolean)) {
            throw new ApiError("Branch cannot be changed: this product already has stock or entries in its current branch", 409);
        }
        await client.productBranch.deleteMany({ where: elsewhere });
        await client.inventory.deleteMany({ where: elsewhere });
    }
    await assignProductToBranches(client, productId, branchIds);
}

/** Moving an agency with history would hide its entries from its new branch. */
export async function requireAgencyMovable(client: DbClient, agencyId: string, branchIds: string[]) {
    const elsewhere = { agencyId, branchId: { notIn: branchIds } };
    if (!await client.agencyBranch.count({ where: elsewhere })) return;

    const select = { id: true } as const;
    const used = [
        await client.purchase.findFirst({ where: elsewhere, select }),
        await client.sale.findFirst({ where: elsewhere, select }),
        await client.transaction.findFirst({
            where: {
                branchId: { notIn: branchIds },
                OR: [{ agencyId }, { thirdPartyAgencyId: agencyId }],
            },
            select,
        }),
        await client.debitCreditNote.findFirst({ where: elsewhere, select }),
        await client.journal.findFirst({ where: elsewhere, select }),
        await client.purchaseOrder.findFirst({ where: elsewhere, select }),
        await client.salesOrder.findFirst({ where: elsewhere, select }),
        await client.ledgerEntry.findFirst({
            where: { branchId: { notIn: branchIds }, ledger: { agencyId } },
            select,
        }),
    ];
    if (used.some(Boolean)) {
        throw new ApiError("Branch cannot be changed: this agency already has entries in its current branch", 409);
    }
}

export async function assignAgencyToBranches(
    client: DbClient,
    agencyId: string,
    branchIds: string[]
) {
    const uniqueBranchIds = [...new Set(branchIds.filter(Boolean))];
    if (uniqueBranchIds.length === 0) return;

    await client.agencyBranch.createMany({
        data: uniqueBranchIds.map((branchId) => ({
            agencyId,
            branchId,
            openingBalance: 0,
            isActive: true,
        })),
        skipDuplicates: true,
    });
}

export async function assignImportedProduct(
    client: DbClient,
    productId: string,
    preferredBranchId?: string | null
) {
    // One branch per product: an import never adds a second one.
    if (await client.productBranch.count({ where: { productId } })) return;
    const branchIds = await resolveAssignmentBranchIds(client, preferredBranchId);
    await assignProductToBranches(client, productId, branchIds);
}

export async function assignImportedAgency(
    client: DbClient,
    agency: { id: string; type?: AgencyType },
    preferredBranchId?: string | null
) {
    if (await client.agencyBranch.count({ where: { agencyId: agency.id } })) return;
    const branchIds = await resolveAssignmentBranchIds(client, preferredBranchId);
    await assignAgencyToBranches(client, agency.id, branchIds);
}

export const productBranchInclude = {
    branches: {
        where: { isActive: true },
        select: {
            branchId: true,
            isActive: true,
            branch: { select: branchSelect },
        },
    },
} as const;
