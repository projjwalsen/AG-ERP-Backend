import {
    DistillationStatus,
    ProductType,
    ProductUnit,
} from "@prisma/client";
import { prisma } from "../../config/db";
import { ApiError } from "../../core/middleware/errorHandler";
import { getAvailableQuantityForUnit } from "../../core/utils/density.utils";
import { InventoryService } from "../inventory/inventory.service";
import { ProductLedgerService } from "../accounting/productLedger/productLedger.service";

type DistillationItemInput = {
    productId: string;
    batchId: string;
    quantity: number;
    unit: ProductUnit;
};

type CreateDistillationInput = {
    branchId: string;
    outputProductName: string;
    processingMinutes: number;
    outputUnit?: ProductUnit;
    remarks?: string;
    items: DistillationItemInput[];
};

type WastageLineInput = {
    productId?: string;
    isNewProduct?: boolean;
    newProductName?: string;
    newProductSku?: string;
    quantity: number;
    unit?: ProductUnit;
};

type OverheadLineInput = {
    description: string;
    cost: number;
};

type ApproveDistillationInput = {
    outputProductName: string;
    outputQuantity: number;
    outputDensity?: number;
    basePrice: number;
    outputUnit?: ProductUnit;
    sku?: string;
    category?: string;
    wastages: WastageLineInput[];
    overheads?: OverheadLineInput[];
    remarks?: string;
};

const round = (value: number, decimals = 2) => Number(value.toFixed(decimals));
const roundQty = (value: number) => Number(value.toFixed(3));

const distillationInclude = {
    branch: { select: { id: true, name: true, code: true } },
    outputProduct: { select: { id: true, name: true, sku: true, density: true } },
    inputs: {
        include: {
            product: { select: { id: true, name: true, sku: true, density: true } },
            batch: { select: { id: true, batchNo: true, purchasePrice: true } },
        },
    },
    wastages: {
        include: {
            product: { select: { id: true, name: true, sku: true } },
            batch: { select: { id: true, batchNo: true } },
        },
    },
    overheads: true,
};

export class DistillationService {
    private static actor(actor: any) {
        if (!actor?.id) throw new ApiError("Unauthorized", 401);
    }

    private static branch(actor: any, branchId: string) {
        if (actor.branchAccessType !== "ALL" && actor.branchId !== branchId) {
            throw new ApiError("Forbidden: You do not have access to this branch", 403);
        }
    }

    private static async refreshStatus(tx: any, distillation: any) {
        if (
            distillation.status === DistillationStatus.PROCESSING &&
            new Date(distillation.endsAt).getTime() <= Date.now()
        ) {
            await tx.distillation.update({
                where: { id: distillation.id },
                data: { status: DistillationStatus.AWAITING_APPROVAL },
            });
            return { ...distillation, status: DistillationStatus.AWAITING_APPROVAL };
        }
        return distillation;
    }

    private static serialize(distillation: any) {
        return {
            ...distillation,
            processingMinutes: Number(distillation.processingMinutes),
            outputQuantity:
                distillation.outputQuantity != null ? Number(distillation.outputQuantity) : null,
            outputDensity:
                distillation.outputDensity != null ? Number(distillation.outputDensity) : null,
            basePrice: distillation.basePrice != null ? Number(distillation.basePrice) : null,
            inputs: distillation.inputs?.map((row: any) => ({
                ...row,
                quantity: Number(row.quantity),
                unitCost: Number(row.unitCost),
                totalCost: Number(row.totalCost),
                productName: row.product?.name || null,
                batchNo: row.batch?.batchNo || null,
            })),
            wastages: distillation.wastages?.map((row: any) => ({
                ...row,
                quantity: Number(row.quantity),
                productName: row.product?.name || row.newProductName || null,
                batchNo: row.batch?.batchNo || null,
            })),
            overheads: distillation.overheads?.map((row: any) => ({
                ...row,
                cost: Number(row.cost),
            })),
        };
    }

    private static validateWastages(wastages: WastageLineInput[]) {
        if (!Array.isArray(wastages) || wastages.length === 0) {
            throw new ApiError("At least one wastage product is required", 400);
        }
        for (const line of wastages) {
            if (!(Number(line.quantity) > 0)) {
                throw new ApiError("Wastage quantity must be greater than 0", 400);
            }
            if (line.isNewProduct) {
                if (!line.newProductName?.trim()) {
                    throw new ApiError("New wastage product name is required", 400);
                }
            } else if (!line.productId) {
                throw new ApiError("Select an existing wastage product or create a new one", 400);
            }
        }
    }

    private static async resolveOrCreateWastageProduct(
        tx: any,
        actor: any,
        line: WastageLineInput,
        unit: ProductUnit
    ) {
        if (!line.isNewProduct && line.productId) {
            const product = await tx.product.findUnique({ where: { id: line.productId } });
            if (!product) throw new ApiError("Wastage product not found", 404);
            return product;
        }

        const name = line.newProductName!.trim();
        const sku =
            (line.newProductSku?.trim() ||
                `WST-${Date.now()}-${Math.floor(Math.random() * 1000)}`).toUpperCase();
        const existing = await tx.product.findUnique({ where: { sku } });
        if (existing) throw new ApiError(`Wastage SKU already exists: ${sku}`, 400);

        const product = await tx.product.create({
            data: {
                sku,
                name,
                category: "Wastage",
                productType: ProductType.BOTH,
                baseUnit: unit,
                operationalUnit: unit,
                sellPricePerUnit: 0,
                isActive: true,
            },
        });
        await ProductLedgerService.getOrCreateProductLedger(product.id, tx);
        return product;
    }

    private static async applyWastages(
        tx: any,
        actor: any,
        distillation: any,
        wastages: WastageLineInput[]
    ) {
        this.validateWastages(wastages);
        const created: any[] = [];
        for (const line of wastages) {
            const unit = line.unit || distillation.outputUnit || ProductUnit.KG;
            const product = await this.resolveOrCreateWastageProduct(tx, actor, line, unit);
            const batchNo = `DST-WST-${Date.now()}-${created.length + 1}`;
            const batch = await InventoryService.addStock(tx, {
                branchId: distillation.branchId,
                productId: product.id,
                batchNo,
                quantity: roundQty(Number(line.quantity)),
                unit,
                purchasePrice: 0,
                transactionDate: new Date(),
            });
            const row = await tx.distillationWastage.create({
                data: {
                    distillationId: distillation.id,
                    productId: product.id,
                    batchId: batch.id,
                    isNewProduct: Boolean(line.isNewProduct),
                    newProductName: line.isNewProduct ? product.name : null,
                    newProductSku: line.isNewProduct ? product.sku : null,
                    quantity: roundQty(Number(line.quantity)),
                    unit,
                },
            });
            created.push(row);
        }
        return created;
    }

    static async create(actor: any, input: CreateDistillationInput) {
        this.actor(actor);
        this.branch(actor, input.branchId);

        if (!input.outputProductName?.trim()) {
            throw new ApiError("Output product name is required", 400);
        }
        const minutes = Number(input.processingMinutes);
        if (!Number.isFinite(minutes) || minutes <= 0) {
            throw new ApiError("Processing time (minutes) must be greater than 0", 400);
        }
        if (!Array.isArray(input.items) || input.items.length === 0) {
            throw new ApiError("At least one material is required", 400);
        }

        const outputUnit = input.outputUnit || ProductUnit.KG;
        const startedAt = new Date();
        const endsAt = new Date(startedAt.getTime() + minutes * 60_000);

        return prisma.$transaction(async (tx) => {
            const prepared: Array<{
                productId: string;
                batchId: string;
                quantity: number;
                unit: ProductUnit;
                unitCost: number;
                totalCost: number;
            }> = [];

            for (const item of input.items) {
                if (!item.productId || !item.batchId || !item.unit || !(Number(item.quantity) > 0)) {
                    throw new ApiError(
                        "Each material needs productId, batchId, unit and a positive quantity",
                        400
                    );
                }
                const batch = await tx.inventoryBatch.findUnique({
                    where: { id: item.batchId },
                    include: { product: true },
                });
                if (!batch || batch.branchId !== input.branchId || batch.productId !== item.productId) {
                    throw new ApiError("Invalid batch for selected product/branch", 400);
                }
                if (!batch.isActive) {
                    throw new ApiError(`Batch ${batch.batchNo} is inactive`, 400);
                }
                const available = getAvailableQuantityForUnit(
                    batch.availableQtyKG,
                    batch.availableQtyLTR,
                    item.unit
                );
                const qty = roundQty(Number(item.quantity));
                if (available + 1e-9 < qty) {
                    throw new ApiError(
                        `Insufficient stock for ${batch.product.name} (${batch.batchNo}): need ${qty} ${item.unit}, available ${available} ${item.unit}`,
                        400
                    );
                }
                const unitCost = Number(batch.purchasePrice) || 0;
                prepared.push({
                    productId: item.productId,
                    batchId: item.batchId,
                    quantity: qty,
                    unit: item.unit,
                    unitCost,
                    totalCost: round(unitCost * qty),
                });
            }

            for (const row of prepared) {
                await InventoryService.removeStock(tx, {
                    branchId: input.branchId,
                    productId: row.productId,
                    batchId: row.batchId,
                    quantity: row.quantity,
                    unit: row.unit,
                    transactionDate: startedAt,
                });
            }

            const distillation = await tx.distillation.create({
                data: {
                    branchId: input.branchId,
                    outputProductName: input.outputProductName.trim(),
                    processingMinutes: minutes,
                    startedAt,
                    endsAt,
                    status: DistillationStatus.PROCESSING,
                    outputUnit,
                    remarks: input.remarks?.trim() || null,
                    createdById: actor.id,
                    inputs: {
                        create: prepared.map((row) => ({
                            productId: row.productId,
                            batchId: row.batchId,
                            quantity: row.quantity,
                            unit: row.unit,
                            unitCost: row.unitCost,
                            totalCost: row.totalCost,
                        })),
                    },
                },
                include: distillationInclude,
            });

            return this.serialize(distillation);
        });
    }

    static async list(actor: any, branchId?: string) {
        this.actor(actor);
        if (branchId) this.branch(actor, branchId);

        const rows = await prisma.distillation.findMany({
            where: branchId ? { branchId } : {},
            include: distillationInclude,
            orderBy: { createdAt: "desc" },
        });

        const refreshed = [];
        for (const row of rows) {
            const next = await this.refreshStatus(prisma, row);
            if (next.status !== row.status) {
                const reloaded = await prisma.distillation.findUnique({
                    where: { id: row.id },
                    include: distillationInclude,
                });
                refreshed.push(this.serialize(reloaded));
            } else {
                refreshed.push(this.serialize(next));
            }
        }
        return refreshed;
    }

    static async getById(actor: any, id: string) {
        this.actor(actor);
        const row = await prisma.distillation.findUnique({
            where: { id },
            include: distillationInclude,
        });
        if (!row) throw new ApiError("Distillation not found", 404);
        this.branch(actor, row.branchId);
        const refreshed = await this.refreshStatus(prisma, row);
        if (refreshed.status !== row.status) {
            const reloaded = await prisma.distillation.findUnique({
                where: { id },
                include: distillationInclude,
            });
            return this.serialize(reloaded);
        }
        return this.serialize(refreshed);
    }

    static async terminate(actor: any, id: string, wastages: WastageLineInput[], remarks?: string) {
        this.actor(actor);
        return prisma.$transaction(async (tx) => {
            let existing = await tx.distillation.findUnique({
                where: { id },
                include: distillationInclude,
            });
            if (!existing) throw new ApiError("Distillation not found", 404);
            this.branch(actor, existing.branchId);
            existing = await this.refreshStatus(tx, existing);

            if (existing.status !== DistillationStatus.PROCESSING) {
                throw new ApiError("Only in-progress distillations can be terminated", 400);
            }

            await this.applyWastages(tx, actor, existing, wastages);
            const updated = await tx.distillation.update({
                where: { id },
                data: {
                    status: DistillationStatus.TERMINATED,
                    remarks: remarks?.trim() || existing.remarks,
                },
                include: distillationInclude,
            });
            return this.serialize(updated);
        });
    }

    static async reject(actor: any, id: string, wastages: WastageLineInput[], remarks?: string) {
        this.actor(actor);
        return prisma.$transaction(async (tx) => {
            let existing = await tx.distillation.findUnique({
                where: { id },
                include: distillationInclude,
            });
            if (!existing) throw new ApiError("Distillation not found", 404);
            this.branch(actor, existing.branchId);
            existing = await this.refreshStatus(tx, existing);

            if (existing.status !== DistillationStatus.AWAITING_APPROVAL) {
                throw new ApiError("Only awaiting-approval distillations can be rejected", 400);
            }

            await this.applyWastages(tx, actor, existing, wastages);
            const updated = await tx.distillation.update({
                where: { id },
                data: {
                    status: DistillationStatus.REJECTED,
                    approvedById: actor.id,
                    approvedAt: new Date(),
                    remarks: remarks?.trim() || existing.remarks,
                },
                include: distillationInclude,
            });
            return this.serialize(updated);
        });
    }

    static async approve(actor: any, id: string, input: ApproveDistillationInput) {
        this.actor(actor);
        if (!input.outputProductName?.trim()) {
            throw new ApiError("Output product name is required", 400);
        }
        if (!(Number(input.outputQuantity) > 0)) {
            throw new ApiError("Output quantity must be greater than 0", 400);
        }
        if (!(Number(input.basePrice) >= 0)) {
            throw new ApiError("Base price is required", 400);
        }
        this.validateWastages(input.wastages || []);

        return prisma.$transaction(async (tx) => {
            let existing = await tx.distillation.findUnique({
                where: { id },
                include: distillationInclude,
            });
            if (!existing) throw new ApiError("Distillation not found", 404);
            this.branch(actor, existing.branchId);
            existing = await this.refreshStatus(tx, existing);

            if (existing.status !== DistillationStatus.AWAITING_APPROVAL) {
                throw new ApiError("Only awaiting-approval distillations can be approved", 400);
            }

            const unit = input.outputUnit || existing.outputUnit || ProductUnit.KG;
            const sku = (
                input.sku?.trim() ||
                `DST-${Date.now()}`
            ).toUpperCase();
            const existingSku = await tx.product.findUnique({ where: { sku } });
            if (existingSku) throw new ApiError(`SKU already exists: ${sku}`, 400);

            const density =
                input.outputDensity != null && Number(input.outputDensity) > 0
                    ? Number(input.outputDensity)
                    : null;

            const product = await tx.product.create({
                data: {
                    sku,
                    name: input.outputProductName.trim(),
                    category: input.category?.trim() || "Distilled",
                    productType: ProductType.MANUFACTURED,
                    baseUnit: unit,
                    operationalUnit: unit === ProductUnit.KG ? ProductUnit.LTR : unit,
                    density,
                    sellPricePerUnit: Number(input.basePrice),
                    isActive: true,
                },
            });
            await ProductLedgerService.getOrCreateProductLedger(product.id, tx);

            const batchNo = `DST-${Date.now()}`;
            const outputBatch = await InventoryService.addStock(tx, {
                branchId: existing.branchId,
                productId: product.id,
                batchNo,
                quantity: roundQty(Number(input.outputQuantity)),
                unit,
                purchasePrice: Number(input.basePrice),
                transactionDate: new Date(),
            });

            await this.applyWastages(tx, actor, existing, input.wastages);

            if (Array.isArray(input.overheads)) {
                for (const overhead of input.overheads) {
                    if (!overhead.description?.trim()) continue;
                    const cost = Number(overhead.cost) || 0;
                    if (cost < 0) throw new ApiError("Overhead cost cannot be negative", 400);
                    await tx.distillationOverhead.create({
                        data: {
                            distillationId: existing.id,
                            description: overhead.description.trim(),
                            cost,
                        },
                    });
                }
            }

            const updated = await tx.distillation.update({
                where: { id },
                data: {
                    status: DistillationStatus.APPROVED,
                    outputProductName: input.outputProductName.trim(),
                    outputProductId: product.id,
                    outputBatchId: outputBatch.id,
                    outputBatchNo: batchNo,
                    outputQuantity: roundQty(Number(input.outputQuantity)),
                    outputUnit: unit,
                    outputDensity: density,
                    basePrice: Number(input.basePrice),
                    remarks: input.remarks?.trim() || existing.remarks,
                    approvedById: actor.id,
                    approvedAt: new Date(),
                },
                include: distillationInclude,
            });

            return this.serialize(updated);
        });
    }
}
