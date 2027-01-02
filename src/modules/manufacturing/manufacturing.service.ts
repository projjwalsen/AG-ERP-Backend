import {
    EntryType,
    LedgerNature,
    LedgerType,
    ManufactureType,
    ProductManufactureStatus,
    ProductType,
    ProductUnit,
    VoucherType
} from "@prisma/client";
import { prisma } from "../../config/db";
import { ApiError } from "../../core/middleware/errorHandler";
import { assertPositiveDensity, getAvailableQuantityForUnit } from "../../core/utils/density.utils";
import { InventoryService } from "../inventory/inventory.service";
import { ProductLedgerService } from "../accounting/productLedger/productLedger.service";
import { LedgerService } from "../accounting/ledger/ledger.service";

type BlendItemInput = {
    productId: string;
    batchId: string;
    quantity: number;
    unit: ProductUnit;
    density?: number;
};

type BlendInput = {
    branchId: string;
    outputProductId: string;
    outputQuantity: number;
    outputUnit: ProductUnit;
    overheadCost?: number;
    remarks?: string;
    items: BlendItemInput[];
};

const round = (value: number, decimals = 2) => Number(value.toFixed(decimals));
const roundQty = (value: number) => Number(value.toFixed(3));
const QUANTITY_TOLERANCE = 0.001;

const consumptionInclude = {
    product: { select: { name: true, density: true } },
    batch: { select: { id: true, batchNo: true, purchasePrice: true } }
};

const manufactureInclude = {
    outputProduct: true,
    consumptions: { include: consumptionInclude },
    voucher: { include: { entries: true } }
};

const withConsumptionProductName = (manufacture: any) => ({
    ...manufacture,
    outputQuantity: manufacture.outputQuantity != null ? roundQty(Number(manufacture.outputQuantity)) : manufacture.outputQuantity,
    consumptions: manufacture.consumptions?.map((row: any) => {
        const { product, batch, ...rest } = row;
        return {
            ...rest,
            quantity: rest.quantity != null ? roundQty(Number(rest.quantity)) : rest.quantity,
            productName: product?.name || null,
            batchNo: batch?.batchNo || null,
            density: rest.density != null
                ? Number(rest.density)
                : (product?.density != null ? Number(product.density) : null)
        };
    })
});

export class ManufacturingService {
    private static actor(actor: any) {
        if (!actor?.id) throw new ApiError("Unauthorized", 401);
    }

    private static branch(actor: any, branchId: string) {
        if (actor.branchAccessType !== "ALL" && actor.branchId !== branchId) {
            throw new ApiError("Forbidden: You do not have access to this branch", 403);
        }
    }

    private static validateBlendInput(input: BlendInput) {
        if (!input.branchId || !input.outputProductId || !input.outputUnit) {
            throw new ApiError("Branch, output product and output unit are required", 400);
        }
        if (!(Number(input.outputQuantity) > 0)) {
            throw new ApiError("Output quantity must be greater than 0", 400);
        }
        if (input.overheadCost != null && Number(input.overheadCost) < 0) {
            throw new ApiError("Overhead cost cannot be negative", 400);
        }
        if (!Array.isArray(input.items) || input.items.length === 0) {
            throw new ApiError("At least one composition item is required", 400);
        }

        const batchKeys = new Set<string>();
        let inputTotal = 0;

        for (const item of input.items) {
            // KG and LTR quantities are stored to 3 decimal places (10.254).
            item.quantity = roundQty(Number(item.quantity));
            if (!item.productId || !item.batchId || !item.unit || !(item.quantity > 0)) {
                throw new ApiError("Each composition item needs productId, batchId, unit and a positive quantity", 400);
            }
            if (item.unit !== input.outputUnit) {
                throw new ApiError("All composition units must match the output unit", 400);
            }
            if (item.productId === input.outputProductId) {
                throw new ApiError("Composition cannot include the output product", 400);
            }
            if (item.density != null) assertPositiveDensity(item.density);
            const key = `${item.productId}:${item.batchId}`;
            if (batchKeys.has(key)) {
                throw new ApiError("Duplicate product+batch rows are not allowed; merge quantities into one row", 400);
            }
            batchKeys.add(key);
            inputTotal += item.quantity;
        }

        input.outputQuantity = roundQty(Number(input.outputQuantity));
        const compositionTotal = roundQty(inputTotal);
        if (Math.abs(compositionTotal - input.outputQuantity) > QUANTITY_TOLERANCE) {
            throw new ApiError(
                `Output quantity (${input.outputQuantity}) must equal the sum of composition quantities (${compositionTotal})`,
                400
            );
        }
    }

    private static async resolveBlendCalculation(tx: any, input: BlendInput) {
        const outputProduct = await tx.product.findUnique({ where: { id: input.outputProductId } });
        if (!outputProduct) throw new ApiError("Output product not found", 404);
        if (outputProduct.productType === ProductType.PURCHASED) {
            throw new ApiError("Output product must be MANUFACTURED or BOTH", 400);
        }

        const productIds = [...new Set(input.items.map(item => item.productId))];
        const products = await tx.product.findMany({
            where: { id: { in: productIds } },
            select: { id: true, name: true, density: true }
        });
        if (products.length !== productIds.length) {
            throw new ApiError("One or more composition products were not found", 404);
        }
        const productById = new Map<string, { id: string; name: string; density: any }>(
            products.map((p: any) => [p.id, p])
        );

        const batchIds = input.items.map(item => item.batchId);
        const batches = await tx.inventoryBatch.findMany({
            where: { id: { in: batchIds } },
            select: {
                id: true,
                batchNo: true,
                branchId: true,
                productId: true,
                purchasePrice: true,
                availableQtyKG: true,
                availableQtyLTR: true,
                isActive: true
            }
        });
        if (batches.length !== new Set(batchIds).size) {
            throw new ApiError("One or more batches were not found", 404);
        }
        const batchById = new Map<string, {
            id: string;
            batchNo: string;
            branchId: string;
            productId: string;
            purchasePrice: any;
            availableQtyKG: any;
            availableQtyLTR: any;
            isActive: boolean;
        }>(batches.map((b: any) => [b.id, b]));

        const allocations: any[] = [];
        const insufficient: any[] = [];
        let rawMaterialCost = 0;
        let densityWeightedSum = 0;
        let quantityForDensity = 0;

        for (const item of input.items) {
            const product = productById.get(item.productId);
            const batch = batchById.get(item.batchId);
            if (!product || !batch) {
                throw new ApiError("One or more composition products or batches were not found", 404);
            }
            if (batch.branchId !== input.branchId) {
                throw new ApiError(`Batch ${batch.batchNo} does not belong to the selected branch`, 400);
            }
            if (batch.productId !== item.productId) {
                throw new ApiError(`Batch ${batch.batchNo} does not belong to product ${product.name}`, 400);
            }
            if (!batch.isActive) {
                throw new ApiError(`Batch ${batch.batchNo} is inactive`, 400);
            }

            const density = item.density != null
                ? Number(item.density)
                : (product.density != null ? Number(product.density) : null);
            if (!(density != null && density > 0)) {
                throw new ApiError(`Density is required for product ${product.name}`, 400);
            }
            assertPositiveDensity(density, `Density for product ${product.name}`);

            const qty = roundQty(Number(item.quantity));
            const available = getAvailableQuantityForUnit(batch.availableQtyKG, batch.availableQtyLTR, item.unit);
            if (available + 0.000001 < qty) {
                insufficient.push({
                    productId: item.productId,
                    productName: product.name,
                    batchId: batch.id,
                    batchNo: batch.batchNo,
                    requiredQuantity: qty,
                    availableQuantity: available,
                    shortage: roundQty(qty - available),
                    unit: item.unit
                });
                continue;
            }

            const unitCost = Number(batch.purchasePrice);
            const totalCost = round(qty * unitCost);
            rawMaterialCost += totalCost;
            densityWeightedSum += qty * density;
            quantityForDensity += qty;

            allocations.push({
                productId: item.productId,
                productName: product.name,
                batchId: batch.id,
                batchNo: batch.batchNo,
                quantity: qty,
                unit: item.unit,
                density,
                unitCost,
                totalCost
            });
        }

        const overheadCost = round(Number(input.overheadCost || 0));
        const outputQuantity = roundQty(Number(input.outputQuantity));
        const totalManufacturingCost = round(rawMaterialCost + overheadCost);
        const unitManufacturingCost = outputQuantity > 0 ? round(totalManufacturingCost / outputQuantity) : 0;
        const outputDensity = quantityForDensity > 0
            ? Number((densityWeightedSum / quantityForDensity).toFixed(4))
            : null;

        return {
            outputProduct,
            allocations,
            insufficient,
            rawMaterialCost: round(rawMaterialCost),
            overheadCost,
            totalManufacturingCost,
            unitManufacturingCost,
            outputDensity,
            outputQuantity,
            outputUnit: input.outputUnit
        };
    }

    static async previewManufacture(actor: any, input: BlendInput) {
        this.actor(actor);
        this.branch(actor, input.branchId);
        this.validateBlendInput(input);
        const calculation = await this.resolveBlendCalculation(prisma, input);
        return {
            manufactureType: ManufactureType.BLENDING,
            branchId: input.branchId,
            outputProductId: input.outputProductId,
            outputProductName: calculation.outputProduct.name,
            outputQuantity: calculation.outputQuantity,
            outputUnit: calculation.outputUnit,
            outputDensity: calculation.outputDensity,
            overheadCost: calculation.overheadCost,
            rawMaterialCost: calculation.rawMaterialCost,
            totalManufacturingCost: calculation.totalManufacturingCost,
            unitManufacturingCost: calculation.unitManufacturingCost,
            canManufacture: calculation.insufficient.length === 0,
            allocations: calculation.allocations,
            insufficient: calculation.insufficient
        };
    }

    static async createManufacture(actor: any, input: BlendInput) {
        this.actor(actor);
        this.branch(actor, input.branchId);
        this.validateBlendInput(input);

        return prisma.$transaction(async tx => {
            const calculation = await this.resolveBlendCalculation(tx, input);
            if (calculation.insufficient.length) {
                throw new ApiError(
                    `Insufficient stock: ${calculation.insufficient.map((item: any) =>
                        `${item.productName} (${item.batchNo}) requires ${item.requiredQuantity} ${item.unit}, available ${item.availableQuantity} ${item.unit}`
                    ).join("; ")}`,
                    400
                );
            }

            const manufacture = await tx.productManufacture.create({
                data: {
                    manufactureType: ManufactureType.BLENDING,
                    recipeId: null,
                    outputProductId: input.outputProductId,
                    branchId: input.branchId,
                    outputBatchNo: `BLD-${Date.now()}`,
                    outputQuantity: calculation.outputQuantity,
                    outputUnit: calculation.outputUnit,
                    outputDensity: calculation.outputDensity,
                    overheadCost: calculation.overheadCost,
                    totalManufacturingCost: calculation.totalManufacturingCost,
                    unitManufacturingCost: calculation.unitManufacturingCost,
                    remarks: input.remarks?.trim() || null,
                    createdById: actor.id,
                    consumptions: {
                        create: calculation.allocations.map((allocation: any) => ({
                            productId: allocation.productId,
                            batchId: allocation.batchId,
                            quantity: allocation.quantity,
                            unit: allocation.unit,
                            density: allocation.density,
                            unitCost: allocation.unitCost,
                            totalCost: allocation.totalCost
                        }))
                    }
                },
                include: manufactureInclude
            });

            return withConsumptionProductName(manufacture);
        });
    }

    static async listManufactures(actor: any, status?: ProductManufactureStatus, branchId?: string) {
        this.actor(actor);
        if (branchId) this.branch(actor, branchId);
        const manufactures = await prisma.productManufacture.findMany({
            where: {
                ...(status ? { status } : {}),
                ...(branchId ? { branchId } : {})
            },
            include: {
                outputProduct: true,
                consumptions: { include: consumptionInclude }
            },
            orderBy: { createdAt: "desc" }
        });
        return manufactures.map(withConsumptionProductName);
    }

    static async getManufacture(actor: any, manufactureId: string) {
        this.actor(actor);
        const manufacture = await prisma.productManufacture.findUnique({
            where: { id: manufactureId },
            include: {
                outputProduct: true,
                branch: { select: { id: true, name: true, code: true } },
                consumptions: { include: consumptionInclude }
            }
        });
        if (!manufacture) throw new ApiError("Manufacturing document not found", 404);
        this.branch(actor, manufacture.branchId);
        return withConsumptionProductName(manufacture);
    }

    static async updateManufacture(actor: any, manufactureId: string, input: BlendInput) {
        this.actor(actor);
        this.branch(actor, input.branchId);
        this.validateBlendInput(input);

        return prisma.$transaction(async tx => {
            const existing = await tx.productManufacture.findUnique({
                where: { id: manufactureId },
                select: { id: true, status: true, branchId: true }
            });
            if (!existing) throw new ApiError("Manufacturing document not found", 404);
            this.branch(actor, existing.branchId);
            if (existing.status !== ProductManufactureStatus.DRAFT) {
                throw new ApiError("Only draft manufacturing documents can be edited", 400);
            }

            const calculation = await this.resolveBlendCalculation(tx, input);
            if (calculation.insufficient.length) {
                throw new ApiError(
                    `Insufficient stock: ${calculation.insufficient.map((item: any) =>
                        `${item.productName} (${item.batchNo}) requires ${item.requiredQuantity} ${item.unit}, available ${item.availableQuantity} ${item.unit}`
                    ).join("; ")}`,
                    400
                );
            }

            await tx.productManufactureConsumption.deleteMany({ where: { manufactureId } });

            const manufacture = await tx.productManufacture.update({
                where: { id: manufactureId },
                data: {
                    outputProductId: input.outputProductId,
                    branchId: input.branchId,
                    outputQuantity: calculation.outputQuantity,
                    outputUnit: calculation.outputUnit,
                    outputDensity: calculation.outputDensity,
                    overheadCost: calculation.overheadCost,
                    totalManufacturingCost: calculation.totalManufacturingCost,
                    unitManufacturingCost: calculation.unitManufacturingCost,
                    remarks: input.remarks?.trim() || null,
                    consumptions: {
                        create: calculation.allocations.map((allocation: any) => ({
                            productId: allocation.productId,
                            batchId: allocation.batchId,
                            quantity: allocation.quantity,
                            unit: allocation.unit,
                            density: allocation.density,
                            unitCost: allocation.unitCost,
                            totalCost: allocation.totalCost
                        }))
                    }
                },
                include: manufactureInclude
            });

            return withConsumptionProductName(manufacture);
        });
    }

    static async approveManufacture(actor: any, manufactureId: string) {
        this.actor(actor);
        return prisma.$transaction(async tx => {
            const existing = await tx.productManufacture.findUnique({
                where: { id: manufactureId },
                include: {
                    outputProduct: true,
                    consumptions: { include: consumptionInclude }
                }
            });
            if (!existing) throw new ApiError("Manufacturing document not found", 404);
            this.branch(actor, existing.branchId);

            const claimed = await tx.productManufacture.updateMany({
                where: { id: manufactureId, status: ProductManufactureStatus.DRAFT },
                data: {
                    status: ProductManufactureStatus.APPROVED,
                    approvedById: actor.id,
                    approvedAt: new Date()
                }
            });
            if (!claimed.count) throw new ApiError("Only draft manufacturing documents can be approved", 409);

            if (!existing.consumptions?.length) {
                throw new ApiError("Manufacturing document has no composition lines to consume", 400);
            }

            const blendInput: BlendInput = {
                branchId: existing.branchId,
                outputProductId: existing.outputProductId,
                outputQuantity: Number(existing.outputQuantity),
                outputUnit: existing.outputUnit,
                overheadCost: Number(existing.overheadCost || 0),
                items: existing.consumptions.map((c: any) => ({
                    productId: c.productId,
                    batchId: c.batchId,
                    quantity: Number(c.quantity),
                    unit: c.unit,
                    density: c.density != null ? Number(c.density) : undefined
                }))
            };

            const calculation = await this.resolveBlendCalculation(tx, blendInput);
            if (calculation.insufficient.length) {
                throw new ApiError(
                    `Insufficient stock: ${calculation.insufficient.map((item: any) =>
                        `${item.productName} (${item.batchNo}) requires ${item.requiredQuantity} ${item.unit}, available ${item.availableQuantity} ${item.unit}`
                    ).join("; ")}`,
                    400
                );
            }

            const totalCost = calculation.totalManufacturingCost;
            const unitCost = calculation.unitManufacturingCost;
            const outputDensity = calculation.outputDensity;

            const outputBatch = await InventoryService.addStock(tx, {
                branchId: existing.branchId,
                productId: existing.outputProductId,
                batchNo: existing.outputBatchNo,
                quantity: Number(existing.outputQuantity),
                unit: existing.outputUnit,
                purchasePrice: unitCost,
                transactionDate: existing.createdAt
            });

            if (outputDensity != null) {
                await tx.product.update({
                    where: { id: existing.outputProductId },
                    data: { density: outputDensity }
                });
            }

            const outputLedger = await ProductLedgerService.getOrCreateProductLedger(existing.outputProductId, tx);
            await ProductLedgerService.createManufactureInMovement(tx, {
                productLedgerId: outputLedger.id,
                manufacture: {
                    ...existing,
                    totalManufacturingCost: totalCost,
                    unitManufacturingCost: unitCost
                },
                batchId: outputBatch.id,
                batchNo: existing.outputBatchNo
            });

            const accountingEntries: any[] = [];
            const wipLedger = await LedgerService.getOrCreateLedger(tx, {
                code: `MFG_WIP_${existing.branchId}`,
                name: "Manufacturing WIP",
                category: LedgerType.JOURNAL,
                groupCode: "DIRECT_EXPENSE",
                nature: LedgerNature.DEBIT,
                branchId: existing.branchId,
                createdById: actor.id
            });
            accountingEntries.push({
                ledgerId: wipLedger.id,
                entryType: EntryType.DEBIT,
                amount: totalCost,
                branchId: existing.branchId,
                narration: `Blending WIP ${existing.id}`
            });

            for (const allocation of calculation.allocations) {
                await InventoryService.removeStock(tx, {
                    branchId: existing.branchId,
                    productId: allocation.productId,
                    batchId: allocation.batchId,
                    quantity: allocation.quantity,
                    unit: allocation.unit,
                    transactionDate: existing.createdAt
                });

                await tx.productManufactureConsumption.updateMany({
                    where: {
                        manufactureId: existing.id,
                        productId: allocation.productId,
                        batchId: allocation.batchId
                    },
                    data: {
                        unitCost: allocation.unitCost,
                        totalCost: allocation.totalCost,
                        density: allocation.density
                    }
                });

                const ledger = await ProductLedgerService.getOrCreateProductLedger(allocation.productId, tx);
                await ProductLedgerService.createManufactureOutMovement(tx, {
                    productLedgerId: ledger.id,
                    manufacture: existing,
                    consumption: allocation,
                    batchNo: allocation.batchNo
                });

                const productLedger = await LedgerService.getOrCreateLedger(tx, {
                    code: `PRODUCT_${allocation.productId}`,
                    name: allocation.productName,
                    category: LedgerType.PRODUCT,
                    groupCode: "ASSETS",
                    nature: LedgerNature.DEBIT,
                    branchId: existing.branchId,
                    productId: allocation.productId,
                    createdById: actor.id
                });
                accountingEntries.push({
                    ledgerId: productLedger.id,
                    entryType: EntryType.CREDIT,
                    amount: allocation.totalCost,
                    branchId: existing.branchId,
                    productId: allocation.productId,
                    narration: `Raw material consumed for blending ${existing.id}`
                });
            }

            if (calculation.overheadCost > 0) {
                const overheadLedger = await LedgerService.getOrCreateLedger(tx, {
                    code: `MFG_OVERHEAD_${existing.branchId}`,
                    name: "Manufacturing Overhead",
                    category: LedgerType.JOURNAL,
                    groupCode: "DIRECT_EXPENSE",
                    nature: LedgerNature.DEBIT,
                    branchId: existing.branchId,
                    createdById: actor.id
                });
                accountingEntries.push({
                    ledgerId: overheadLedger.id,
                    entryType: EntryType.CREDIT,
                    amount: calculation.overheadCost,
                    branchId: existing.branchId,
                    narration: `Blending overhead for ${existing.id}`
                });
            }

            const finishedLedger = await LedgerService.getOrCreateLedger(tx, {
                code: `PRODUCT_${existing.outputProductId}`,
                name: existing.outputProduct.name,
                category: LedgerType.PRODUCT,
                groupCode: "ASSETS",
                nature: LedgerNature.DEBIT,
                branchId: existing.branchId,
                productId: existing.outputProductId,
                createdById: actor.id
            });
            accountingEntries.push({
                ledgerId: finishedLedger.id,
                entryType: EntryType.DEBIT,
                amount: totalCost,
                branchId: existing.branchId,
                productId: existing.outputProductId,
                narration: `Finished goods received for blending ${existing.id}`
            });
            accountingEntries.push({
                ledgerId: wipLedger.id,
                entryType: EntryType.CREDIT,
                amount: totalCost,
                branchId: existing.branchId,
                narration: `Blending WIP cleared for ${existing.id}`
            });

            const voucher = await LedgerService.createVoucher({
                voucherType: VoucherType.JOURNAL,
                sourceId: existing.id,
                branchId: existing.branchId,
                narration: `Blending ${existing.outputProduct.name}`,
                voucherDate: existing.createdAt,
                entries: accountingEntries
            }, tx);

            const updatedManufacture = await tx.productManufacture.update({
                where: { id: existing.id },
                data: {
                    totalManufacturingCost: totalCost,
                    unitManufacturingCost: unitCost,
                    outputDensity,
                    overheadCost: calculation.overheadCost,
                    outputBatchId: outputBatch.id,
                    voucherId: voucher.id
                },
                include: manufactureInclude
            });

            return withConsumptionProductName(updatedManufacture);
        });
    }

    static async rejectManufacture(actor: any, manufactureId: string, remarks?: string) {
        this.actor(actor);
        const existing = await prisma.productManufacture.findUnique({ where: { id: manufactureId } });
        if (!existing) throw new ApiError("Manufacturing document not found", 404);
        this.branch(actor, existing.branchId);

        const result = await prisma.productManufacture.updateMany({
            where: { id: manufactureId, status: ProductManufactureStatus.DRAFT },
            data: {
                status: ProductManufactureStatus.REJECTED,
                remarks: remarks?.trim() || undefined
            }
        });
        if (!result.count) throw new ApiError("Only draft manufacturing documents can be rejected", 400);

        const manufacture = await prisma.productManufacture.findUnique({
            where: { id: manufactureId },
            include: {
                outputProduct: true,
                consumptions: { include: consumptionInclude }
            }
        });
        return withConsumptionProductName(manufacture);
    }
}
