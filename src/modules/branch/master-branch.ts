import { AgencyType, Prisma } from "@prisma/client";
import { ApiError } from "../../core/middleware/errorHandler";
import { prisma } from "../../config/db";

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
        throw new ApiError("Select at least one branch", 400);
    }

    const branches = await client.branch.findMany({
        where: { id: { in: branchIds }, isActive: true },
        select: { id: true },
    });
    if (branches.length !== branchIds.length) {
        throw new ApiError("One or more branches are invalid or inactive", 400);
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
    if (preferredBranchId) {
        const branch = await client.branch.findFirst({
            where: { id: preferredBranchId, isActive: true },
            select: { id: true },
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
    await client.productBranch.deleteMany({
        where: { productId, branchId: { notIn: branchIds } },
    });
    await assignProductToBranches(client, productId, branchIds);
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
    // Without a branch on the import, keep any assignment the product already has.
    if (!preferredBranchId) {
        const assigned = await client.productBranch.count({ where: { productId, isActive: true } });
        if (assigned > 0) return;
    }
    const branchIds = await resolveAssignmentBranchIds(client, preferredBranchId);
    await assignProductToBranches(client, productId, branchIds);
}

export async function assignImportedAgency(
    client: DbClient,
    agency: { id: string; type?: AgencyType },
    preferredBranchId?: string | null
) {
    if (!preferredBranchId) {
        const assigned = await client.agencyBranch.count({ where: { agencyId: agency.id, isActive: true } });
        if (assigned > 0) return;
    }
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
