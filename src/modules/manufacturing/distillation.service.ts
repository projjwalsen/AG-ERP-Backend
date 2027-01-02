import {
    DistillationStatus,
    EntryType,
    JournalDirection,
    JournalStatus,
    LedgerNature,
    LedgerType,
    PaymentMode,
    PaymentType,
    ProductType,
    ProductUnit,
    ProductUsage,
    VoucherType,
} from "@prisma/client";
import { prisma } from "../../config/db";
import { assertBranchAccess } from "../../core/branchAccess.util";
import { ApiError } from "../../core/middleware/errorHandler";
import { assertPositiveDensity, getAvailableQuantityForUnit } from "../../core/utils/density.utils";
import { InventoryService } from "../inventory/inventory.service";
import { LedgerService } from "../accounting/ledger/ledger.service";
import { ProductLedgerService } from "../accounting/productLedger/productLedger.service";
import { assignProductToBranches } from "../branch/master-branch";

type DistillationItemInput = {
    productId: string;
    batchId: string;
    quantity: number;
    unit: ProductUnit;
};

type CreateDistillationInput = {
    branchId: string;
    outputProductName?: string;
    outputProductId?: string;
    processingMinutes: number;
    outputUnit?: ProductUnit;
    remarks?: string;
    items: DistillationItemInput[];
};

type WastageLineInput = {
    productId?: string;
    isNewProduct?: boolean;
    newProductName?: string;
    quantity: number;
    unit?: ProductUnit;
};

type OverheadLineInput = {
    description?: string;
    categoryId?: string;
    cost: number;
};

type ApproveDistillationInput = {
    outputProductName: string;
    outputQuantity: number;
    outputDensity?: number;
    basePrice: number;
    outputUnit?: ProductUnit;
    category?: string;
    wastages: WastageLineInput[];
    overheads?: OverheadLineInput[];
    remarks?: string;
};

const round = (value: number, decimals = 2) => Number(value.toFixed(decimals));
const roundQty = (value: number) => Number(value.toFixed(3));

const distillationInclude = {
    branch: { select: { id: true, name: true, code: true } },
    createdBy: { select: { id: true, name: true } },
    approvedBy: { select: { id: true, name: true } },
    outputProduct: { select: { id: true, name: true, density: true, sellPricePerUnit: true, baseUnit: true } },
    inputs: {
        include: {
            product: { select: { id: true, name: true, density: true } },
            batch: { select: { id: true, batchNo: true, purchasePrice: true } },
        },
    },
    wastages: {
        include: {
            product: { select: { id: true, name: true } },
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
        assertBranchAccess(actor, branchId, "Forbidden: You do not have access to this branch");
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
        unit: ProductUnit,
        branchId: string
    ) {
        if (!line.isNewProduct && line.productId) {
            const product = await tx.product.findUnique({ where: { id: line.productId } });
            if (!product) throw new ApiError("Wastage product not found", 404);
            if (product.usageType !== ProductUsage.WASTAGE) {
                throw new ApiError("Wastage can only be posted to a wastage product", 400);
            }
            return product;
        }

        const name = line.newProductName!.trim();

        const product = await tx.product.create({
            data: {
                name,
                category: "Wastage",
                productType: ProductType.BOTH,
                usageType: ProductUsage.WASTAGE,
                baseUnit: unit,
                operationalUnit: unit,
                sellPricePerUnit: 0,
                isActive: true,
            },
        });
        await ProductLedgerService.getOrCreateProductLedger(product.id, tx);
        await assignProductToBranches(tx, product.id, [branchId]);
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
            const product = await this.resolveOrCreateWastageProduct(tx, actor, line, unit, distillation.branchId);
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
                    newProductSku: null,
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

        let outputProductName = input.outputProductName?.trim() || "";
        let outputProductId: string | null = null;
        if (input.outputProductId) {
            const existingProduct = await prisma.product.findUnique({
                where: { id: input.outputProductId },
            });
            if (!existingProduct || !existingProduct.isActive) {
                throw new ApiError("Output product not found", 404);
            }
            outputProductName = existingProduct.name;
            outputProductId = existingProduct.id;
        } else if (!outputProductName) {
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

            const distillation = await tx.distillation.create({
                data: {
                    branchId: input.branchId,
                    outputProductName,
                    outputProductId,
                    processingMinutes: minutes,
                    startedAt,
                    endsAt,
                    status: DistillationStatus.AWAITING_APPROVAL,
                    inputsDeducted: false,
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

            if (
                existing.status !== DistillationStatus.PROCESSING &&
                existing.status !== DistillationStatus.AWAITING_APPROVAL
            ) {
                throw new ApiError("This distillation can no longer be terminated", 400);
            }

            if (existing.inputsDeducted !== false) {
                await this.applyWastages(tx, actor, existing, wastages);
            }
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

    private static async postOverheadJournal(
        tx: any,
        actor: any,
        distillation: { id: string; branchId: string },
        categoryId: string,
        cost: number,
        description: string
    ) {
        const category = await tx.journalCategory.findUnique({
            where: { id: categoryId },
            include: { journalHead: true },
        });
        if (!category || !category.isActive) {
            throw new ApiError("Direct expense ledger not found", 404);
        }
        if (!category.journalHead?.ledgerId) {
            throw new ApiError("Direct expense ledger is not linked to a journal group", 400);
        }

        let cashLedger = await tx.ledger.findFirst({
            where: {
                category: LedgerType.CASH,
                branchId: distillation.branchId,
                isActive: true,
            },
        });
        if (!cashLedger) {
            cashLedger = await LedgerService.getOrCreateLedger(tx, {
                code: `CASH-JOURNAL-${distillation.branchId.slice(0, 8).toUpperCase()}`,
                name: "Cash-in-Hand",
                category: LedgerType.CASH,
                groupCode: "CASH_IN_HAND",
                nature: LedgerNature.DEBIT,
                branchId: distillation.branchId,
            });
        }

        const journal = await tx.journal.create({
            data: {
                branchId: distillation.branchId,
                journalHeadId: category.journalHeadId,
                categoryId: category.id,
                amount: cost,
                direction: JournalDirection.OUTWARD,
                paymentMode: PaymentMode.OFFLINE,
                paymentThrough: PaymentType.CASH,
                remarks: `Distillation overhead ${distillation.id}: ${description}`.slice(0, 500),
                status: JournalStatus.PENDING,
                createdById: actor.id,
            },
        });

        const voucher = await LedgerService.createVoucher(
            {
                voucherType: VoucherType.CASH_PAYMENT,
                sourceId: journal.id,
                branchId: distillation.branchId,
                narration: journal.remarks,
                voucherDate: new Date(),
                entries: [
                    {
                        ledgerId: category.journalHead.ledgerId,
                        entryType: EntryType.DEBIT,
                        amount: cost,
                    },
                    {
                        ledgerId: cashLedger.id,
                        entryType: EntryType.CREDIT,
                        amount: cost,
                    },
                ],
            },
            tx
        );

        return tx.journal.update({
            where: { id: journal.id },
            data: {
                status: JournalStatus.APPROVED,
                approvedById: actor.id,
                approvedAt: new Date(),
                voucherId: voucher.id,
            },
        });
    }

    static async approve(actor: any, id: string, input: ApproveDistillationInput) {
        this.actor(actor);
        if (input.outputDensity != null) assertPositiveDensity(input.outputDensity, "Output density");
        if (!(Number(input.outputQuantity) > 0)) {
            throw new ApiError("Output quantity must be greater than 0", 400);
        }
        if (!(Number(input.basePrice) >= 0)) {
            throw new ApiError("Base price is required", 400);
        }
        if (!input.outputUnit || !Object.values(ProductUnit).includes(input.outputUnit)) {
            throw new ApiError("Output product unit is required", 400);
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

            if (existing.inputsDeducted === false) {
                for (const row of existing.inputs || []) {
                    const batch = await tx.inventoryBatch.findUnique({
                        where: { id: row.batchId },
                        include: { product: true },
                    });
                    if (!batch || !batch.isActive) {
                        throw new ApiError(
                            `Batch for ${row.product?.name || "material"} is not available`,
                            400
                        );
                    }
                    const available = getAvailableQuantityForUnit(
                        batch.availableQtyKG,
                        batch.availableQtyLTR,
                        row.unit
                    );
                    const qty = roundQty(Number(row.quantity));
                    if (available + 1e-9 < qty) {
                        throw new ApiError(
                            `Insufficient stock for ${batch.product.name} (${batch.batchNo}): need ${qty} ${row.unit}, available ${available} ${row.unit}`,
                            400
                        );
                    }
                    await InventoryService.removeStock(tx, {
                        branchId: existing.branchId,
                        productId: row.productId,
                        batchId: row.batchId,
                        quantity: qty,
                        unit: row.unit,
                        transactionDate: new Date(),
                    });
                }
            }

            const unit = input.outputUnit || existing.outputUnit || ProductUnit.KG;
            const outputName = (input.outputProductName?.trim() || existing.outputProductName || "").trim();
            const density =
                input.outputDensity != null
                    ? assertPositiveDensity(input.outputDensity, "Output density")
                    : null;

            const materialCost = round(
                (existing.inputs || []).reduce((sum, row) => sum + Number(row.totalCost || 0), 0)
            );
            const overheadLines = (input.overheads || []).filter((line) => Number(line.cost) > 0);
            for (const line of overheadLines) {
                if (!line.categoryId) {
                    throw new ApiError("Select a direct expense ledger for each overhead", 400);
                }
                if (Number(line.cost) < 0) {
                    throw new ApiError("Overhead cost cannot be negative", 400);
                }
            }
            const overheadCost = round(
                overheadLines.reduce((sum, line) => sum + Number(line.cost || 0), 0)
            );
            const outputQty = roundQty(Number(input.outputQuantity));
            const unitCost = outputQty > 0 ? round((materialCost + overheadCost) / outputQty) : 0;

            let productId = existing.outputProductId;
            if (productId) {
                const linked = await tx.product.findUnique({ where: { id: productId } });
                if (!linked || !linked.isActive) {
                    throw new ApiError("Output product not found", 404);
                }
            } else {
                if (!outputName) {
                    throw new ApiError("Output product name is required", 400);
                }
                const product = await tx.product.create({
                    data: {
                        name: outputName,
                        category: input.category?.trim() || "Distilled",
                        productType: ProductType.MANUFACTURED,
                        usageType: ProductUsage.NORMAL,
                        baseUnit: unit,
                        operationalUnit: unit === ProductUnit.KG ? ProductUnit.LTR : unit,
                        density,
                        sellPricePerUnit: Number(input.basePrice),
                        isActive: true,
                    },
                });
                productId = product.id;
                await assignProductToBranches(tx, product.id, [existing.branchId]);
            }
            if (!productId) throw new ApiError("Output product is required", 400);
            await ProductLedgerService.getOrCreateProductLedger(productId, tx);

            const batchNo = `DST-${Date.now()}`;
            const outputBatch = await InventoryService.addStock(tx, {
                branchId: existing.branchId,
                productId,
                batchNo,
                quantity: outputQty,
                unit,
                purchasePrice: unitCost,
                transactionDate: new Date(),
            });

            await this.applyWastages(tx, actor, existing, input.wastages);

            for (const overhead of overheadLines) {
                const category = await tx.journalCategory.findUnique({
                    where: { id: overhead.categoryId },
                });
                const description = overhead.description?.trim() || category?.name || "Direct expense";
                const cost = round(Number(overhead.cost));
                const journal = await this.postOverheadJournal(
                    tx,
                    actor,
                    existing,
                    overhead.categoryId as string,
                    cost,
                    description
                );
                await tx.distillationOverhead.create({
                    data: {
                        distillationId: existing.id,
                        description,
                        cost,
                        categoryId: overhead.categoryId,
                        journalId: journal.id,
                    },
                });
            }

            const updated = await tx.distillation.update({
                where: { id },
                data: {
                    status: DistillationStatus.APPROVED,
                    inputsDeducted: true,
                    outputProductName: outputName,
                    outputProductId: productId,
                    outputBatchId: outputBatch.id,
                    outputBatchNo: batchNo,
                    outputQuantity: outputQty,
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
