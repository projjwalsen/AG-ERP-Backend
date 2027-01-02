import { OutstandingType, Prisma, ProductUnit, TransactionDirection } from "@prisma/client";
import { ApiError } from "../../core/middleware/errorHandler";
import { branchIdFilter } from "../../core/branchAccess.util";
import { getSalesRegisterSummary } from "../reports/register-summary";
import { prisma } from "../../config/db";
import { RBACService } from "../rbac/rbac.service";
import { InventoryService } from "../inventory/inventory.service";
import { SalesToInvMapper } from "../../core/utils/saleToInvMapper";
import { InvoiceRenderer } from "../../core/utils/invoiceRenderer";
import { randomUUID } from "crypto";
import { ProductLedgerService } from "../accounting/productLedger/productLedger.service";
import { LedgerService } from "../accounting/ledger/ledger.service";
import { TransactionService } from "../transaction/transac.service";
import { JournalService } from "../journal/journal.service";
import { RcmService, readFlag } from "../rcm/rcm.service";
import { resolveSaleAddresses } from "../agency/agency-address";
import { buildSaleNarration } from "../../core/utils/narration";
import {
    attachmentPublicMeta,
    deleteInvoiceAttachment,
    resolveInvoiceAttachmentPath,
    saveInvoiceAttachment
} from "../../core/utils/localAttachmentStorage";

/**
 * GST split rule: the branch state code is taken from the first two digits
 * of the branch GSTIN (e.g. "27..." = Maharashtra) — never assumed. The
 * stored stateCode is only a fallback when the branch has no usable GSTIN.
 * If it matches the agency state code, GST splits into CGST + SGST;
 * otherwise the whole GST is IGST.
 */
function getBranchStateCode(branch: {
    gstin?: string | null;
    stateCode?: string | null;
}): string | undefined {
    const fromGstin = branch.gstin?.trim().slice(0, 2);
    if (fromGstin && /^\d{2}$/.test(fromGstin)) {
        return fromGstin;
    }
    return branch.stateCode?.trim() || undefined;
}

function hasSameGstState(
    branch: { gstin?: string | null; stateCode?: string | null },
    agency: { stateCode?: string | null }
): boolean {
    const branchStateCode = getBranchStateCode(branch);
    const agencyStateCode = agency.stateCode?.trim();
    return Boolean(
        branchStateCode && agencyStateCode && branchStateCode === agencyStateCode
    );
}

type SalesItemPayload = {
    productId?: string;
    batchId?: string;
    salesOrderItemId?: string;
    assetName?: string;

    quantity: number;
    unit: ProductUnit;

    unitPrice?: number;

    taxableAmount?: number;

    gstPercent?: number;

    cgstAmount?: number;
    sgstAmount?: number;
    igstAmount?: number;

    gstAmount?: number;

    totalAmount?: number;
}

type SaleTransportPayload = {

    /** Delivery */

    deliveryNote?: string;

    buyerOrderNo?: string;

    buyerOrderDate?: string;

    termsOfDelivery?: string;

    /** Dispatch */

    despatchDocNo?: string;

    despatchDocDate?: string;

    despatchThrough?: string;

    destination?: string;

    vehicleOrFlightNo?: string;

    transporterId?: string;

    transporterName?: string;

    billOfLadingNo?: string;

    /** Export */

    portOfLoading?: string;

    portOfDischarge?: string;

    countryTo?: string;

    shippingNo?: string;

    shippingDate?: string;

    portCode?: string;
};

type CreateSalesPayload = {

    agencyId:string;
    branchId:string;

    invoiceNo?:string;
    voucherNo?:string;
    remarks?:string;
    invoiceDate?:string;

    voucherType?: string;
    otherReference?:string;

    irn?: string;
    ackNo?: string;
    ackDate?: string;
    qrCodeImage?: string;
    modeOfPayment?: string;
    referenceNo?: string;
    referenceDate?: string;

    transport?: SaleTransportPayload;
    bankAccountId?: string;
    salesOrderId?: string;
    /** An address of the customer, or "MAIN" for the one on the customer itself. */
    billingAddressId?: string | null;
    shippingAddressId?: string | null;
    roundOffAmount?:number;
    isTdsApplicable?: boolean | null;
    tdsPercent?: number | null;
    tdsAmount?: number | null;
    tdsCategoryId?: string | null;
    isTcsApplicable?: boolean | null;
    tcsPercent?: number | null;
    tcsAmount?: number;
    tcsCategoryId?: string | null;
    applyAdvance?: boolean | string | number | null;
    /** Reverse charge: the customer is billed without the GST. */
    isRcm?: boolean | string | number | null;
    voucherDate?: string;
    approvedAt?: string;

    items:SalesItemPayload[];
    importedTotals?: {
        subTotal: number;
        totalCGST: number;
        totalSGST: number;
        totalIGST: number;
        totalGST: number;
        roundOff: number;
        tcs?: number;
        grandTotal: number;
    };

    deferStockValidation?: boolean;
}

export class SalesService {

    /**
     * Collapse repeated lines for the same product and batch.
     * A sale item represents a product/batch allocation, so repeated lines
     * are safely combined before validation and persistence.
     */
    private static mergeDuplicateBatchItems(
        items: SalesItemPayload[]
    ): SalesItemPayload[] {
        const merged = new Map<string, SalesItemPayload>();
        const sumFields: (keyof SalesItemPayload)[] = [
            "quantity",
            "taxableAmount",
            "cgstAmount",
            "sgstAmount",
            "igstAmount",
            "gstAmount",
            "totalAmount"
        ];

        for (const item of items) {
            const key = `${item.productId}-${item.batchId}-${item.unit}`;
            const existing = merged.get(key);

            if (!existing) {
                merged.set(key, { ...item });
                continue;
            }

            for (const field of sumFields) {
                const current = Number(existing[field] || 0);
                const incoming = Number(item[field] || 0);
                (existing as any)[field] = current + incoming;
            }
        }

        return [...merged.values()];
    }

    private static normalizeDecimalValue(
        value: number | undefined,
        field: string,
        scale: 2 | 3 | 0,
        invoiceNo?: string,
        required = false
    ): number | undefined {
        if (value === undefined || value === null) {
            if (required) {
                throw new ApiError(
                    `Invalid numeric value for ${field} in invoice ${invoiceNo || "unknown"}`,
                    400
                );
            }

            return undefined;
        }

        const numericValue = Number(value);

        if (!Number.isFinite(numericValue)) {
            throw new ApiError(
                `Invalid numeric value for ${field} in invoice ${invoiceNo || "unknown"}: ${String(value)}`,
                400
            );
        }

        const roundedValue = Number(numericValue.toFixed(scale));
        const maximumValue =
            scale === 3
                ? 999999999999999.999
                : scale === 2
                    ? 9999999999999999.99
                    : 99999;

        if (Math.abs(roundedValue) > maximumValue) {
            throw new ApiError(
                `Value out of range for ${field} in invoice ${invoiceNo || "unknown"}: ${numericValue}`,
                400
            );
        }

        return roundedValue;
    }

    private static normalizeSaleNumericFields(
        payload: CreateSalesPayload
    ) {
        const invoiceNo = payload.invoiceNo;

        payload.items = payload.items.map((item, index) => ({
            ...item,
            quantity: this.normalizeDecimalValue(
                item.quantity,
                `items[${index}].quantity`,
                3,
                invoiceNo,
                true
            )!,
            unitPrice: this.normalizeDecimalValue(
                item.unitPrice,
                `items[${index}].unitPrice`,
                2,
                invoiceNo
            ),
            taxableAmount: this.normalizeDecimalValue(
                item.taxableAmount,
                `items[${index}].taxableAmount`,
                2,
                invoiceNo
            ),
            gstPercent: this.normalizeDecimalValue(
                item.gstPercent,
                `items[${index}].gstPercent`,
                2,
                invoiceNo
            ),
            cgstAmount: this.normalizeDecimalValue(
                item.cgstAmount,
                `items[${index}].cgstAmount`,
                2,
                invoiceNo
            ),
            sgstAmount: this.normalizeDecimalValue(
                item.sgstAmount,
                `items[${index}].sgstAmount`,
                2,
                invoiceNo
            ),
            igstAmount: this.normalizeDecimalValue(
                item.igstAmount,
                `items[${index}].igstAmount`,
                2,
                invoiceNo
            ),
            gstAmount: this.normalizeDecimalValue(
                item.gstAmount,
                `items[${index}].gstAmount`,
                2,
                invoiceNo
            ),
            totalAmount: this.normalizeDecimalValue(
                item.totalAmount,
                `items[${index}].totalAmount`,
                2,
                invoiceNo
            )
        }));

        payload.roundOffAmount = this.normalizeDecimalValue(
            payload.roundOffAmount ?? 0,
            "roundOffAmount",
            2,
            invoiceNo,
            true
        );

        payload.tcsAmount = this.normalizeDecimalValue(
            payload.tcsAmount ?? 0,
            "tcsAmount",
            2,
            invoiceNo,
            true
        );

        if (payload.importedTotals) {
            payload.importedTotals = {
                subTotal: this.normalizeDecimalValue(
                    payload.importedTotals.subTotal,
                    "importedTotals.subTotal",
                    2,
                    invoiceNo,
                    true
                )!,
                totalCGST: this.normalizeDecimalValue(
                    payload.importedTotals.totalCGST,
                    "importedTotals.totalCGST",
                    2,
                    invoiceNo,
                    true
                )!,
                totalSGST: this.normalizeDecimalValue(
                    payload.importedTotals.totalSGST,
                    "importedTotals.totalSGST",
                    2,
                    invoiceNo,
                    true
                )!,
                totalIGST: this.normalizeDecimalValue(
                    payload.importedTotals.totalIGST,
                    "importedTotals.totalIGST",
                    2,
                    invoiceNo,
                    true
                )!,
                totalGST: this.normalizeDecimalValue(
                    payload.importedTotals.totalGST,
                    "importedTotals.totalGST",
                    2,
                    invoiceNo,
                    true
                )!,
                roundOff: this.normalizeDecimalValue(
                    payload.importedTotals.roundOff,
                    "importedTotals.roundOff",
                    2,
                    invoiceNo,
                    true
                )!,
                tcs: this.normalizeDecimalValue(
                    payload.importedTotals.tcs ?? 0,
                    "importedTotals.tcs",
                    2,
                    invoiceNo,
                    true
                )!,
                grandTotal: this.normalizeDecimalValue(
                    payload.importedTotals.grandTotal,
                    "importedTotals.grandTotal",
                    2,
                    invoiceNo,
                    true
                )!
            };
        }
    }

    /**
     * ===========================
     * Auto generate sales invoice number
     * 
     * Example:
     * SAL-PET-SA8X2
     * SAL-DIE-QW91L
     *
     * Format:
     * [PRODUCT2]-[BATCH2][UNIQUE]
    */
    static async generateInvoiceNo(
        productName: string,
        batchNo: string
    ) {
        const productPrefix = productName
            .replace(/[^A-Z0-9]/gi, "")
            .substring(0, 3)
            .toUpperCase()
            .padEnd(3, "X");

        const batchPrefix = batchNo
            .replace(/[^A-Z0-9]/gi, "")
            .substring(0, 2)
            .toUpperCase()
            .padEnd(2, "X");

        /** Using Date.now to handle uniqueness */
        const unique = randomUUID()
            .replace(/-/g, "")
            .substring(0, 10)
            .toUpperCase();

        return `SAL-${productPrefix}-${batchPrefix}${unique}`;
    }

    /**
     * ===========================
     * Create sales invoice
     * 
     * Steps:
     * 1. Validate payload
     * 2. Generate invoice number
     * 3. Create sales record
     */
    static async createAssetSale(
        actor: any,
        payload: CreateSalesPayload
    ) {
        if (!payload.salesOrderId) {
            throw new ApiError("Asset sale needs a sales order", 400);
        }
        if (!payload.agencyId || !payload.branchId) {
            throw new ApiError("Agency and branch are required", 400);
        }
        const order = await prisma.salesOrder.findUnique({
            where: { id: payload.salesOrderId },
            include: { items: true }
        });
        if (!order || order.orderType !== "ASSET") {
            throw new ApiError("Selected sales order is not an asset order", 400);
        }
        if (order.status === "REJECTED") {
            throw new ApiError("Rejected sales order cannot be sold", 400);
        }
        if (order.agencyId !== payload.agencyId || order.branchId !== payload.branchId) {
            throw new ApiError("Sale agency and branch must match the sales order", 400);
        }

        const [agency, branch] = await Promise.all([
            prisma.agency.findUnique({ where: { id: payload.agencyId } }),
            prisma.branch.findUnique({ where: { id: payload.branchId } })
        ]);
        if (!agency) throw new ApiError("Invalid Agency Id", 400);
        if (agency.type !== "CLIENT" && agency.type !== "BOTH") {
            throw new ApiError("Agency must be of type CLIENT or BOTH", 400);
        }
        if (!branch || !branch.isActive) throw new ApiError("Branch is not active", 400);

        const money = (value: number) => Math.round(Number(value || 0) * 100) / 100;
        const sameState = hasSameGstState(branch, agency);
        let subtotalAmount = 0;
        let totalCGSTAmount = 0;
        let totalSGSTAmount = 0;
        let totalIGSTAmount = 0;
        let totalGSTAmount = 0;
        const used = new Set<string>();
        const processedItems = [];
        const requested = payload.items?.length
            ? payload.items
            : order.items.map(row => ({ salesOrderItemId: row.id }));

        for (const [index, item] of requested.entries()) {
            const namedAsset = "assetName" in item ? item.assetName : undefined;
            const source = order.items.find(row =>
                (item.salesOrderItemId && row.id === item.salesOrderItemId) ||
                (namedAsset && row.assetName?.toLowerCase() === namedAsset.trim().toLowerCase())
            );
            if (!source?.assetName || !source.ledgerId) {
                throw new ApiError(`Asset on line ${index + 1} is not on this sales order`, 400);
            }
            if (used.has(source.id)) {
                throw new ApiError(`Asset ${source.assetName} is repeated`, 400);
            }
            used.add(source.id);

            const quantity = Number(source.quantity);
            const sellingPrice = Number(source.sellingPrice);
            const gstPercent = Number(source.gstPercent || 0);
            if (quantity <= 0) throw new ApiError(`Invalid quantity for ${source.assetName}`, 400);
            if (sellingPrice < 0) throw new ApiError(`Invalid price for ${source.assetName}`, 400);
            if (!Number.isFinite(gstPercent) || gstPercent < 0) {
                throw new ApiError(`Invalid GST percent for ${source.assetName}`, 400);
            }

            const taxableAmount = money(quantity * sellingPrice);
            const cgstPercent = sameState ? gstPercent / 2 : 0;
            const sgstPercent = sameState ? gstPercent / 2 : 0;
            const igstPercent = sameState ? 0 : gstPercent;
            const cgstAmount = sameState ? money((taxableAmount * cgstPercent) / 100) : 0;
            const sgstAmount = sameState ? money((taxableAmount * sgstPercent) / 100) : 0;
            const igstAmount = sameState ? 0 : money((taxableAmount * igstPercent) / 100);
            const gstAmount = money(cgstAmount + sgstAmount + igstAmount);

            subtotalAmount = money(subtotalAmount + taxableAmount);
            totalCGSTAmount = money(totalCGSTAmount + cgstAmount);
            totalSGSTAmount = money(totalSGSTAmount + sgstAmount);
            totalIGSTAmount = money(totalIGSTAmount + igstAmount);
            totalGSTAmount = money(totalGSTAmount + gstAmount);

            processedItems.push({
                assetName: source.assetName,
                ledgerId: source.ledgerId,
                quantity,
                unit: source.unit === ProductUnit.KG || source.unit === ProductUnit.LTR || source.unit === ProductUnit.NOS
                    ? source.unit
                    : ProductUnit.NOS,
                sellingPrice: money(sellingPrice),
                taxableAmount,
                gstPercent,
                cgstPercent,
                sgstPercent,
                igstPercent,
                cgstAmount,
                sgstAmount,
                igstAmount,
                gstAmount,
                totalAmount: money(taxableAmount + gstAmount)
            });
        }

        const roundOffAmount = payload.roundOffAmount ?? 0;
        const tcsAmount = payload.tcsAmount ?? 0;
        const grandTotal = money(subtotalAmount + totalGSTAmount + roundOffAmount + tcsAmount);
        const invoiceNo = payload.invoiceNo?.trim()
            || await this.generateInvoiceNo(processedItems[0].assetName, "ASSET");
        const isRcm = readFlag(payload.isRcm);
        if (isRcm) await RcmService.assertAccountsExist(prisma);
        const addresses = await resolveSaleAddresses(prisma, agency, payload);

        const sale = await prisma.sale.create({
            data: {
                ...addresses,
                salesOrderId: order.id,
                isRcm,
                applyAdvance: TransactionService.readApplyAdvance(payload.applyAdvance),
                agencyId: payload.agencyId,
                branchId: payload.branchId,
                invoiceNo,
                invoiceDate: payload.invoiceDate ? new Date(payload.invoiceDate) : new Date(),
                voucherType: "SALE",
                otherReference: payload.otherReference?.trim(),
                roundOffAmount,
                isTdsApplicable: payload.isTdsApplicable ?? null,
                tdsPercent: payload.isTdsApplicable ? (payload.tdsPercent ?? null) : null,
                tdsAmount: payload.isTdsApplicable ? (payload.tdsAmount ?? null) : null,
                tdsCategoryId: payload.isTdsApplicable ? (payload.tdsCategoryId ?? null) : null,
                isTcsApplicable: payload.isTcsApplicable ?? (tcsAmount ? true : null),
                tcsPercent: payload.isTcsApplicable || tcsAmount ? (payload.tcsPercent ?? null) : null,
                tcsAmount,
                tcsCategoryId: (payload.isTcsApplicable || tcsAmount)
                    ? (payload.tcsCategoryId ?? null)
                    : null,
                remarks: payload.remarks?.trim(),
                createdById: actor.id,
                subTotalAmount: subtotalAmount,
                totalGSTAmount,
                totalCGSTAmount,
                totalSGSTAmount,
                totalIGSTAmount,
                grandTotal,
                bankAccountId: payload.bankAccountId,
                items: { create: processedItems }
            },
            include: {
                agency: true,
                branch: true,
                items: { include: { ledger: true, product: true, batch: true } },
                salesOrder: { include: { items: true } }
            }
        });
        if (isRcm) await RcmService.sync(prisma, { type: "SALE", id: sale.id }, actor.id);
        return sale;
    }

    static async createSale(
        actor: any,
        payload: CreateSalesPayload
    ) {
        if(!actor?.id){
            throw new ApiError("Unauthorized", 401);
        }
        if (payload.salesOrderId) {
            const linkedOrder = await prisma.salesOrder.findUnique({
                where: { id: payload.salesOrderId },
                select: { orderType: true }
            });
            if (linkedOrder?.orderType === "ASSET") {
                return this.createAssetSale(actor, payload);
            }
        }

        if(
            !payload.agencyId ||
            !payload.branchId
        ) {
            throw new ApiError("Agency & Branch Id are required", 400);
        }

        payload.items = payload.items || [];
        this.normalizeSaleNumericFields(payload);
        payload.items = this.mergeDuplicateBatchItems(payload.items);
        this.normalizeSaleNumericFields(payload);

        if(
            !payload.items ||
            payload.items.length === 0
        ) {
            throw new ApiError("At least one sales item is required", 400);
        }

        /** Agency / Branch validation */
        const [agency, branch] = await Promise.all([
            prisma.agency.findUnique({
                where: {
                    id: payload.agencyId
                }
            }),
            prisma.branch.findUnique({
                where: {
                    id: payload.branchId
                }
            })
        ]);

        if(!agency) {
            throw new ApiError("Invalid Agency Id", 400);
        }

        if(
            agency.type !== "CLIENT" &&
            agency.type !== "BOTH"
        ) {
            throw new ApiError("Agency must be of type CLIENT or BOTH", 400);
        }

        if(!branch) {
            throw new ApiError("Invalid Branch Id", 400);
        }

        if(!branch.isActive){
            throw new ApiError("Branch is not active", 400);
        }

        const addresses = await resolveSaleAddresses(prisma, agency, payload);

        const bankAccountId = payload.bankAccountId?.trim() || undefined;
        if (bankAccountId) {
            const bankAccount = await prisma.bankAccount.findFirst({
                where: {
                    id: bankAccountId,
                    branchId: payload.branchId,
                    isActive: true
                }
            });
            if (!bankAccount) {
                throw new ApiError(
                    "Bank account is not available for this branch",
                    400
                );
            }
        }
        payload.bankAccountId = bankAccountId;

        const setting = await prisma.setting.findFirst();
        const allowNegativeStock = setting?.allowNegativeInventory ?? false;

        /** Validate items */
        const validatedItems = [];
        const batchIds = [...new Set(payload.items.map(item => item.batchId).filter(Boolean))];
        const batches = await prisma.inventoryBatch.findMany({
            where: {
                id: {
                    in: batchIds
                }
            },
            include: {
                product: true
            }
        });

        const batchMap = new Map(
            batches.map(batch => [batch.id, batch])
        );

        for (const item of payload.items) {

            if (
                !item.productId ||
                !item.batchId
            ) {
                throw new ApiError(
                    "Product & Batch Id required",
                    400
                );
            }

            if (
                !item.quantity ||
                item.quantity <= 0
            ) {
                throw new ApiError(
                    "Invalid quantity",
                    400
                );
            }

            const batch = batchMap.get(item.batchId);

            if (!batch) {
                throw new ApiError(
                    `Invalid Batch Id ${item.batchId}. Not found !`,
                    400
                );
            }

            if (
                !allowNegativeStock &&
                Number(batch.availableQtyKG) <
                    (item.unit === ProductUnit.MT
                        ? Number(item.quantity) * 1000
                        : Number(item.quantity))
            ) {
                throw new ApiError(
                    `Insufficient stock for product ${batch.product.name} in batch ${batch.batchNo}`,
                    400
                );
            }

            if (
                !allowNegativeStock &&
                item.unit === ProductUnit.LTR &&
                Number(batch.availableQtyLTR) < Number(item.quantity)
            ) {
                throw new ApiError(
                    `Insufficient stock for product ${batch.product.name} in batch ${batch.batchNo}`,
                    400
                );
            }

            if (!batch) {
                throw new ApiError(
                    `Invalid Batch Id ${item.batchId}. Not found !`,
                    400
                );
            }

            if (!batch.isActive) {
                throw new ApiError(
                    `Batch ${batch.batchNo} inactive`,
                    400
                );
            }

            if (batch.productId !== item.productId) {
                throw new ApiError(
                    "Batch product mismatch",
                    400
                );
            }

            if (batch.branchId !== payload.branchId) {
                throw new ApiError(
                    "Batch branch mismatch",
                    400
                );
            }

            /** GST calculation */
            const systemSellingPrice =
                item.unit === ProductUnit.LTR
                    ? Number(
                        batch.product.sellPriceLTR ||
                        batch.product.sellPricePerUnit
                    )
                    : item.unit === ProductUnit.MT
                    ? Number(batch.product.sellPricePerUnit) * 1000
                    : Number(
                        batch.product.sellPricePerUnit
                    );

            const sellingPrice =
                item.unitPrice
                    ? Number(item.unitPrice)
                    : systemSellingPrice;

            const gstPercent =
                payload.importedTotals
                    ? Number(item.gstPercent ?? 0)
                    : Number(batch.product.applicableGST) || 0;

            const taxableAmount =
                payload.importedTotals
                    ? Number(item.taxableAmount ?? 0)
                    : Number(item.quantity) * sellingPrice;

            let cgstPercent = 0;
            let sgstPercent = 0;
            let igstPercent = 0;

            let cgstAmount = 0;
            let sgstAmount = 0;
            let igstAmount = 0;

            let gstAmount = 0;
            let totalAmount = 0;

            if (payload.importedTotals) {

                cgstAmount = Number(item.cgstAmount ?? 0);

                sgstAmount = Number(item.sgstAmount ?? 0);

                igstAmount = Number(item.igstAmount ?? 0);

                gstAmount = Number(item.gstAmount ?? 0);

                totalAmount = Number(item.totalAmount ?? 0);

                if (gstPercent > 0) {

                    if (cgstAmount > 0 || sgstAmount > 0) {

                        cgstPercent = gstPercent / 2;
                        sgstPercent = gstPercent / 2;

                    } else {

                        igstPercent = gstPercent;

                    }

                }

            } else {

                if (hasSameGstState(branch, agency)) {

                    cgstPercent = gstPercent / 2;
                    sgstPercent = gstPercent / 2;

                    cgstAmount =
                        (taxableAmount * cgstPercent) / 100;

                    sgstAmount =
                        (taxableAmount * sgstPercent) / 100;

                } else {

                    igstPercent = gstPercent;

                    igstAmount =
                        (taxableAmount * igstPercent) / 100;

                }

                gstAmount =
                    cgstAmount +
                    sgstAmount +
                    igstAmount;

                totalAmount =
                    taxableAmount +
                    gstAmount;
            }

            validatedItems.push({
                item,
                batch,
                product: batch.product,

                sellingPrice,

                taxableAmount,

                gstPercent,

                cgstPercent,
                sgstPercent,
                igstPercent,

                cgstAmount,
                sgstAmount,
                igstAmount,

                gstAmount,
                totalAmount
            });

        }

        const firstItem = validatedItems[0];
        const invoiceNo =
            payload.invoiceNo?.trim()
                ??
            await this.generateInvoiceNo(
                firstItem.product.name,
                firstItem.batch.batchNo
            );

        let subtotalAmount = 0;
        let totalGSTAmount = 0;

        let totalCGSTAmount = 0;
        let totalSGSTAmount = 0;
        let totalIGSTAmount = 0;

        let grandTotal = 0;

        const money = (value: number) =>
            Math.round(Number(value || 0) * 100) / 100;

        for(const item of validatedItems) {
            subtotalAmount =
                money(subtotalAmount + item.taxableAmount);

            totalGSTAmount =
                money(totalGSTAmount + item.gstAmount);

            totalCGSTAmount =
                money(totalCGSTAmount + item.cgstAmount);
            totalSGSTAmount =
                money(totalSGSTAmount + item.sgstAmount);
            totalIGSTAmount =
                money(totalIGSTAmount + item.igstAmount);

            grandTotal =
                money(grandTotal + item.totalAmount);
        }

        if (payload.importedTotals) {
            const expectedGrandTotal =
                money(
                    subtotalAmount +
                    totalGSTAmount +
                    (payload.roundOffAmount ?? 0) +
                    (payload.tcsAmount ?? 0)
                );

            if (
                Math.abs(
                    money(payload.importedTotals.subTotal) -
                    subtotalAmount
                ) > 0.01 ||
                Math.abs(
                    money(payload.importedTotals.totalGST) -
                    totalGSTAmount
                ) > 0.01 ||
                Math.abs(
                    money(payload.importedTotals.grandTotal) -
                    expectedGrandTotal
                ) > 0.01
            ) {
                throw new ApiError(
                    `Sale import total mismatch for invoice ${invoiceNo}. Items ${subtotalAmount} + GST ${totalGSTAmount} + TCS ${payload.tcsAmount ?? 0} + RoundOff ${payload.roundOffAmount ?? 0} = ${expectedGrandTotal}, but imported Grand Total is ${payload.importedTotals.grandTotal}`,
                    400
                );
            }

            subtotalAmount =
                payload.importedTotals.subTotal;

            totalCGSTAmount =
                payload.importedTotals.totalCGST;

            totalSGSTAmount =
                payload.importedTotals.totalSGST;

            totalIGSTAmount =
                payload.importedTotals.totalIGST;

            totalGSTAmount =
                payload.importedTotals.totalGST;

            grandTotal =
                payload.importedTotals.grandTotal;

        } else {

            grandTotal +=
                (payload.roundOffAmount ?? 0) +
                (payload.tcsAmount ?? 0);

        }

        for (const [index, data] of validatedItems.entries()) {
            data.item.quantity = this.normalizeDecimalValue(
                Number(data.item.quantity), `items[${index}].quantity`, 3,
                invoiceNo, true
            )!;
            data.sellingPrice = this.normalizeDecimalValue(
                data.sellingPrice, `items[${index}].sellingPrice`, 2,
                invoiceNo, true
            )!;
            data.taxableAmount = this.normalizeDecimalValue(
                data.taxableAmount, `items[${index}].taxableAmount`, 2,
                invoiceNo, true
            )!;
            data.gstPercent = this.normalizeDecimalValue(
                data.gstPercent, `items[${index}].gstPercent`, 2,
                invoiceNo, true
            )!;
            data.cgstPercent = this.normalizeDecimalValue(
                data.cgstPercent, `items[${index}].cgstPercent`, 2,
                invoiceNo, true
            )!;
            data.sgstPercent = this.normalizeDecimalValue(
                data.sgstPercent, `items[${index}].sgstPercent`, 2,
                invoiceNo, true
            )!;
            data.igstPercent = this.normalizeDecimalValue(
                data.igstPercent, `items[${index}].igstPercent`, 2,
                invoiceNo, true
            )!;
            data.cgstAmount = this.normalizeDecimalValue(
                data.cgstAmount, `items[${index}].cgstAmount`, 2,
                invoiceNo, true
            )!;
            data.sgstAmount = this.normalizeDecimalValue(
                data.sgstAmount, `items[${index}].sgstAmount`, 2,
                invoiceNo, true
            )!;
            data.igstAmount = this.normalizeDecimalValue(
                data.igstAmount, `items[${index}].igstAmount`, 2,
                invoiceNo, true
            )!;
            data.gstAmount = this.normalizeDecimalValue(
                data.gstAmount, `items[${index}].gstAmount`, 2,
                invoiceNo, true
            )!;
            data.totalAmount = this.normalizeDecimalValue(
                data.totalAmount, `items[${index}].totalAmount`, 2,
                invoiceNo, true
            )!;
        }

        payload.roundOffAmount = this.normalizeDecimalValue(
            payload.roundOffAmount ?? 0, "roundOffAmount", 2, invoiceNo, true
        )!;
        subtotalAmount = this.normalizeDecimalValue(
            subtotalAmount, "subTotalAmount", 2, invoiceNo, true
        )!;
        totalGSTAmount = this.normalizeDecimalValue(
            totalGSTAmount, "totalGSTAmount", 2, invoiceNo, true
        )!;
        totalCGSTAmount = this.normalizeDecimalValue(
            totalCGSTAmount, "totalCGSTAmount", 2, invoiceNo, true
        )!;
        totalSGSTAmount = this.normalizeDecimalValue(
            totalSGSTAmount, "totalSGSTAmount", 2, invoiceNo, true
        )!;
        totalIGSTAmount = this.normalizeDecimalValue(
            totalIGSTAmount, "totalIGSTAmount", 2, invoiceNo, true
        )!;
        grandTotal = this.normalizeDecimalValue(
            grandTotal, "grandTotal", 2, invoiceNo, true
        )!;

        const isRcm = readFlag(payload.isRcm);
        if (isRcm) await RcmService.assertAccountsExist(prisma);

        /**
         * Create sales record
        */
        const sale = await prisma.sale.create({
            data: {
                ...addresses,
                isRcm,

                agencyId: payload.agencyId,

                branchId: payload.branchId,

                salesOrderId: payload.salesOrderId || null,

                applyAdvance: TransactionService.readApplyAdvance(payload.applyAdvance),

                invoiceNo,

                invoiceDate:
                    payload.invoiceDate
                    ? new Date(payload.invoiceDate)
                    : new Date(),

                voucherType:
                    "SALE",

                otherReference:
                    payload.otherReference?.trim(),

                irn:
                    payload.irn?.trim(),

                ackNo:
                    payload.ackNo?.trim(),

                ackDate:
                    payload.ackDate
                        ? new Date(payload.ackDate)
                        : undefined,

                qrCodeImage:
                    payload.qrCodeImage?.trim(),

                modeOfPayment:
                    payload.modeOfPayment?.trim(),

                referenceNo:
                    payload.referenceNo?.trim(),

                referenceDate:
                    payload.referenceDate
                        ? new Date(payload.referenceDate)
                        : undefined,

                roundOffAmount:
                    payload.roundOffAmount ?? 0,

                isTdsApplicable: payload.isTdsApplicable ?? null,
                tdsPercent: payload.isTdsApplicable ? (payload.tdsPercent ?? null) : null,
                tdsAmount: payload.isTdsApplicable ? (payload.tdsAmount ?? null) : null,
                tdsCategoryId: payload.isTdsApplicable ? (payload.tdsCategoryId ?? null) : null,
                isTcsApplicable: payload.isTcsApplicable ?? (payload.tcsAmount ? true : null),
                tcsPercent: payload.isTcsApplicable || payload.tcsAmount
                    ? (payload.tcsPercent ?? null)
                    : null,
                tcsAmount:
                    payload.tcsAmount ?? 0,
                tcsCategoryId:
                    (payload.isTcsApplicable || payload.tcsAmount)
                        ? (payload.tcsCategoryId ?? null)
                        : null,

                remarks:
                    payload.remarks?.trim(),

                createdById: actor.id,
                createdAt: payload.voucherDate
                    ? new Date(payload.voucherDate)
                    : new Date(),

                subTotalAmount: subtotalAmount,

                totalGSTAmount,

                totalCGSTAmount,

                totalSGSTAmount,

                totalIGSTAmount,

                grandTotal,

                bankAccountId:
                    payload.bankAccountId,

                transport:{

                    create:{

                        deliveryNote:
                            payload.transport?.deliveryNote,

                        buyerOrderNo:
                            payload.transport?.buyerOrderNo,

                        buyerOrderDate:
                            payload.transport?.buyerOrderDate
                                ? new Date(payload.transport.buyerOrderDate)
                                : undefined,

                        termsOfDelivery:
                            payload.transport?.termsOfDelivery,

                        despatchDocNo:
                            payload.transport?.despatchDocNo,

                        despatchDocDate:
                            payload.transport?.despatchDocDate
                                ? new Date(payload.transport.despatchDocDate)
                                : undefined,

                        despatchThrough:
                            payload.transport?.despatchThrough,

                        destination:
                            payload.transport?.destination,

                        vehicleOrFlightNo:
                            payload.transport?.vehicleOrFlightNo,

                        transporterId:
                            payload.transport?.transporterId?.trim() || undefined,

                        transporterName:
                            payload.transport?.transporterName?.trim() || undefined,

                        billOfLadingNo:
                            payload.transport?.billOfLadingNo,

                        portOfLoading:
                            payload.transport?.portOfLoading,

                        portOfDischarge:
                            payload.transport?.portOfDischarge,

                        countryTo:
                            payload.transport?.countryTo,

                        shippingNo:
                            payload.transport?.shippingNo,

                        shippingDate:
                            payload.transport?.shippingDate
                                ? new Date(payload.transport.shippingDate)
                                : undefined,

                        portCode:
                            payload.transport?.portCode

                    }

                },

                items: {
                    create: validatedItems.map((data) => ({
                        productId: data.item.productId,
                        batchId: data.item.batchId,
                        quantity: data.item.quantity,
                        unit: data.item.unit,

                        /**
                         * AUTO FETCH SELL PRICE
                         */
                        sellingPrice:
                            data.sellingPrice,

                        taxableAmount: data.taxableAmount,
                        gstPercent: data.gstPercent,
                        cgstPercent: data.cgstPercent,
                        sgstPercent: data.sgstPercent,
                        igstPercent: data.igstPercent,

                        cgstAmount: data.cgstAmount,
                        sgstAmount: data.sgstAmount,
                        igstAmount: data.igstAmount,

                        gstAmount: data.gstAmount,
                        totalAmount: data.totalAmount
                    }))
                }
            },

            include: {
                agency: true,
                branch: true,
                transport: true,
                transactions: true,
                items: {
                    include: {
                        product: true,
                        batch: true
                    }
                }
            }
        });

        const existingRemarks =
            sale.remarks?.trim();

        let finalSale = sale;

        if (!existingRemarks) {
            const narration = buildSaleNarration(sale);
            finalSale = await prisma.sale.update({
                where: { id: sale.id },
                data: { remarks: narration },
                include: {
                    agency: true,
                    branch: true,
                    transport: true,
                    transactions: true,
                    items: {
                        include: {
                            product: true,
                            batch: true
                        }
                    }
                }
            });
        }

        if (payload.isTdsApplicable && payload.tdsCategoryId && Number(payload.tdsAmount) > 0) {
            await JournalService.createTaxCompanionJournal(actor, {
                kind: "TDS",
                categoryId: payload.tdsCategoryId,
                amount: Number(payload.tdsAmount),
                branchId: finalSale.branchId,
                agencyId: finalSale.agencyId,
                referenceLabel: finalSale.invoiceNo
            });
        }
        if (
            (payload.isTcsApplicable || Number(payload.tcsAmount) > 0) &&
            payload.tcsCategoryId &&
            Number(payload.tcsAmount) > 0
        ) {
            await JournalService.createTaxCompanionJournal(actor, {
                kind: "TCS",
                categoryId: payload.tcsCategoryId,
                amount: Number(payload.tcsAmount),
                branchId: finalSale.branchId,
                agencyId: finalSale.agencyId,
                referenceLabel: finalSale.invoiceNo
            });
        }
        if (isRcm) await RcmService.sync(prisma, { type: "SALE", id: finalSale.id }, actor.id);

        return finalSale;
    }

    /**
     * =========================================
     * GET ALL SALES
     * =========================================
     */
    static async getAllSales(
        actor: any,
        query?: {
            page?: number;
            limit?: number;
            status?: "PENDING"| "APPROVED" | "REJECTED";
            branchId?: string;
            search?: string;
            fromDate?: Date;
            toDate?: Date;
            export?: boolean;
        }
    ){
        if(!actor?.id){
            throw new ApiError("Unauthorized", 401);
        }

        const page = query?.page || 1;
        const limit = query?.limit || 10;
        const skip = (page - 1) * limit;
        const isExport = Boolean(query?.export);

        const search = query?.search?.trim();

        const where: any = {
            ...(
                query?.status && { status: query.status }
            ),
            ...branchIdFilter(actor, query?.branchId),
            ...((query?.fromDate || query?.toDate) && {
                invoiceDate: {
                    ...(query.fromDate && { gte: query.fromDate }),
                    ...(query.toDate && { lte: query.toDate })
                }
            }),
            ...(
                search && {
                    OR: [
                        {
                            invoiceNo: {
                                contains: search,
                                mode: "insensitive"
                            }
                        },
                        {
                            agency: {
                                name: {
                                    contains: search,
                                    mode: "insensitive"
                                }
                            }
                        }
                    ]
                }
            )
        };

        const [sales, summary] = await Promise.all([
            prisma.sale.findMany({
                where,
                include: {
                    agency: true,
                    branch: true,
                    createdBy: true,
                    approvedBy: true,
                    transport: true,
                    items: {
                        include: {
                            product: true,
                            batch: true
                        }
                    }
                },
                orderBy: {
                    createdAt: "desc"
                },
                ...(isExport ? {} : { skip, take: limit })
            }),
            getSalesRegisterSummary(where)
        ]);

        const total = summary.totalInvoices;

        return {
            data: sales,
            summary,
            meta: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
                hasNextPage: page * limit < total,
                hasPreviousPage: page > 1
            }
        }
    }

    /**
     * =========================================
     * GET SALE BY ID
     * =========================================
     */
    static async getSaleById(
        actor: any,
        saleId: string
    ){
        if(!actor?.id){
            throw new ApiError("Unauthorized", 401);
        }

        const sale = await prisma.sale.findUnique({
            where: {
                id: saleId
            },
            include: {
                agency: true,
                branch: true,
                transport: true,
                createdBy: true,
                approvedBy: true,
                items: {
                    include: {
                        product: true,
                        batch: true
                    }
                }
            }
        });

        if(!sale) {
            throw new ApiError("Sale not found", 404);
        }

        const {
            attachmentStoredName: _stored,
            ...safeSale
        } = sale;

        return {
            ...safeSale,
            ...attachmentPublicMeta(sale),
            advanceAdjustment: await TransactionService.describeInvoiceAdvance({
                status: sale.status,
                applyAdvance: sale.applyAdvance === true,
                invoiceTotal: TransactionService.saleBillValue(sale),
                agencyId: sale.agencyId,
                branchId: sale.branchId,
                direction: TransactionDirection.INWARD,
                salesOrderId: sale.salesOrderId,
                saleId: sale.id
            })
        };
    }

    static async uploadSaleAttachment(
        actor: any,
        saleId: string,
        file?: Express.Multer.File
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const canWrite = await RBACService.hasPermission(
            actor.id,
            "SALE:WRITE"
        );

        if (!canWrite) {
            throw new ApiError("Forbidden", 403);
        }

        const sale = await prisma.sale.findUnique({
            where: { id: saleId },
            select: {
                id: true,
                attachmentStoredName: true
            }
        });

        if (!sale) {
            throw new ApiError("Sale not found", 404);
        }

        const saved = saveInvoiceAttachment(
            "sale",
            sale.id,
            file as Express.Multer.File,
            sale.attachmentStoredName
        );

        const updated = await prisma.sale.update({
            where: { id: sale.id },
            data: {
                attachmentOriginalName: saved.originalName,
                attachmentStoredName: saved.storedName,
                attachmentMimeType: saved.mimeType,
                attachmentSizeBytes: saved.sizeBytes,
                attachmentUploadedAt: new Date()
            }
        });

        return attachmentPublicMeta(updated);
    }

    static async getSaleAttachmentFile(
        actor: any,
        saleId: string
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const canView = await RBACService.hasPermission(
            actor.id,
            "SALE:VIEW"
        );

        if (!canView) {
            throw new ApiError("Forbidden", 403);
        }

        const sale = await prisma.sale.findUnique({
            where: { id: saleId },
            select: {
                id: true,
                attachmentOriginalName: true,
                attachmentStoredName: true,
                attachmentMimeType: true
            }
        });

        if (!sale) {
            throw new ApiError("Sale not found", 404);
        }

        if (!sale.attachmentStoredName) {
            throw new ApiError("No attachment found for this sale", 404);
        }

        const absolutePath = resolveInvoiceAttachmentPath(
            "sale",
            sale.attachmentStoredName
        );

        return {
            absolutePath,
            originalName: sale.attachmentOriginalName || "sale-attachment",
            mimeType: sale.attachmentMimeType || "application/octet-stream"
        };
    }

    static async deleteSaleAttachment(
        actor: any,
        saleId: string
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const canWrite = await RBACService.hasPermission(
            actor.id,
            "SALE:WRITE"
        );

        if (!canWrite) {
            throw new ApiError("Forbidden", 403);
        }

        const sale = await prisma.sale.findUnique({
            where: { id: saleId },
            select: {
                id: true,
                attachmentStoredName: true
            }
        });

        if (!sale) {
            throw new ApiError("Sale not found", 404);
        }

        if (!sale.attachmentStoredName) {
            throw new ApiError("No attachment found for this sale", 404);
        }

        deleteInvoiceAttachment("sale", sale.attachmentStoredName);

        await prisma.sale.update({
            where: { id: sale.id },
            data: {
                attachmentOriginalName: null,
                attachmentStoredName: null,
                attachmentMimeType: null,
                attachmentSizeBytes: null,
                attachmentUploadedAt: null
            }
        });

        return { hasAttachment: false };
    }

    /**
     * Creates a service-only sale during register import.
     *
     * Service invoices have financial totals but no inventory item or batch,
     * so they must not go through the manual inventory-sale validation path.
     */
    static async createImportedServiceSale(
        actor: any,
        payload: CreateSalesPayload
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        if (!payload.agencyId || !payload.branchId) {
            throw new ApiError("Agency & Branch Id are required", 400);
        }

        if (payload.items?.length) {
            throw new ApiError(
                "Service-only sale cannot contain inventory items",
                400
            );
        }

        const totals = payload.importedTotals;

        if (!payload.invoiceNo?.trim() || !totals) {
            throw new ApiError(
                "Imported service sale requires invoice number and financial totals",
                400
            );
        }

        const [agency, branch] = await Promise.all([
            prisma.agency.findUnique({ where: { id: payload.agencyId } }),
            prisma.branch.findUnique({ where: { id: payload.branchId } })
        ]);

        if (!agency) {
            throw new ApiError("Invalid Agency Id", 400);
        }

        if (agency.type !== "CLIENT" && agency.type !== "BOTH") {
            throw new ApiError("Agency must be of type CLIENT or BOTH", 400);
        }

        if (!branch || !branch.isActive) {
            throw new ApiError("Invalid or inactive Branch Id", 400);
        }

        return prisma.sale.create({
            data: {
                agencyId: payload.agencyId,
                branchId: payload.branchId,
                invoiceNo: payload.invoiceNo.trim(),
                voucherNo: payload.voucherNo?.trim(),
                invoiceDate: payload.invoiceDate
                    ? new Date(payload.invoiceDate)
                    : new Date(),
                voucherType: "SALE",
                otherReference: payload.otherReference?.trim(),
                roundOffAmount: totals.roundOff ?? 0,
                remarks: payload.remarks?.trim(),
                createdById: actor.id,
                createdAt: payload.voucherDate
                    ? new Date(payload.voucherDate)
                    : new Date(),
                subTotalAmount: totals.subTotal,
                totalGSTAmount: totals.totalGST,
                totalCGSTAmount: totals.totalCGST,
                totalSGSTAmount: totals.totalSGST,
                totalIGSTAmount: totals.totalIGST,
                grandTotal: totals.grandTotal,
                transport: payload.transport
                    ? {
                        create: {
                            deliveryNote: payload.transport.deliveryNote,
                            buyerOrderNo: payload.transport.buyerOrderNo,
                            buyerOrderDate: payload.transport.buyerOrderDate
                                ? new Date(payload.transport.buyerOrderDate)
                                : undefined,
                            termsOfDelivery: payload.transport.termsOfDelivery,
                            despatchDocNo: payload.transport.despatchDocNo,
                            despatchDocDate: payload.transport.despatchDocDate
                                ? new Date(payload.transport.despatchDocDate)
                                : undefined,
                            despatchThrough: payload.transport.despatchThrough,
                            destination: payload.transport.destination,
                            vehicleOrFlightNo: payload.transport.vehicleOrFlightNo,
                            transporterId: payload.transport.transporterId?.trim() || undefined,
                            transporterName: payload.transport.transporterName?.trim() || undefined,
                            billOfLadingNo: payload.transport.billOfLadingNo,
                            portOfLoading: payload.transport.portOfLoading,
                            portOfDischarge: payload.transport.portOfDischarge,
                            countryTo: payload.transport.countryTo,
                            shippingNo: payload.transport.shippingNo,
                            shippingDate: payload.transport.shippingDate
                                ? new Date(payload.transport.shippingDate)
                                : undefined,
                            portCode: payload.transport.portCode
                        }
                    }
                    : undefined
            },
            include: {
                agency: true,
                branch: true,
                transport: true,
                transactions: true,
                items: true
            }
        });
    }

    /**
     * =========================================
     * APPROVE SALE
     * =========================================
    */
    static async approveSale(
        actor: any,
        saleId: string
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const canApprove = await RBACService.hasPermission(
            actor.id,
            "SALE:APPROVE"
        );
        if (!canApprove) {
            throw new ApiError("Forbidden", 403);
        }

        const sale = await prisma.sale.findUnique({
            where: {
                id: saleId
            },
            include: {
                items: true
            }
        });

        if (!sale) {
            throw new ApiError("Sale not found", 404);
        }

        if (sale.status !== "PENDING") {
            throw new ApiError("Only pending sales can be approved", 400);
        }

        /** 
         * Inventory Deduction
         */

        const approvedSale = await prisma.$transaction(async (tx) => {

            /**
             * STEP 1:
             * Try locking/claiming approval
             */
            const approvalResult = await tx.sale.updateMany({
                where: {
                    id: saleId,
                    status: "PENDING"
                },
                data: {
                    status: "APPROVED",
                    approvedById: actor.id,
                    approvedAt: sale.createdAt
                }
            });

            /**
             * If count = 0
             * somebody already approved/rejected
             */
            if (approvalResult.count === 0) {
                throw new ApiError(
                    "Sale already processed",
                    409
                );
            }

            const lockedSale = await tx.sale.findUnique({
                where: {
                    id: saleId
                },
                include: {
                    items: true
                }
            });

            if (!lockedSale) {
                throw new ApiError(
                    "Sale not found after locking",
                    404
                );
            }

            const productLedgerCache = new Map<string, { id: string }>();
            const setting = await tx.setting.findFirst();
            const allowNegativeStock = setting?.allowNegativeInventory ?? false;
            const batchIds = [...new Set(
                lockedSale.items
                    .map(item => item.batchId)
                    .filter((batchId): batchId is string => Boolean(batchId))
            )];
            const batches = await tx.inventoryBatch.findMany({
                where: {
                    id: {
                        in: batchIds
                    }
                }
            });
            const batchMap = new Map(
                batches.map(batch => [batch.id, batch])
            );

            /**
             * STEP 2:
             * Deduct inventory & Update Product Ledger
             */
            for (const item of lockedSale.items) {
                if (!item.productId || !item.batchId) continue;

                // Deduct stock from inventory
                await InventoryService.removeStock(tx, {
                    branchId: lockedSale.branchId,
                    productId: item.productId,
                    batchId: item.batchId,
                    quantity: Number(item.quantity),
                    unit: item.unit,
                    transactionDate: lockedSale.createdAt,
                    allowNegativeStock
                });

                // ========================================================
                // PRODUCT LEDGER: Create sale movement entry
                // ========================================================
                // Get or create ProductLedger for this product
                let productLedger = productLedgerCache.get(item.productId);

                if (!productLedger) {
                    productLedger = await ProductLedgerService.getOrCreateProductLedger(
                        item.productId,
                        tx
                    );

                    productLedgerCache.set(item.productId, productLedger);
                }

                // Get the batch details for FIFO traceability
                const batch = batchMap.get(item.batchId);

                if (!batch) {
                    throw new ApiError(`Batch not found for item ${item.productId}`, 404);
                }

                // Create immutable ledger entry for sale movement
                // Batch ID is MANDATORY for FIFO traceability
                await ProductLedgerService.createSaleMovement(tx, {
                    productLedgerId: productLedger.id,
                    sale: lockedSale,
                    saleItem: item,
                    batchId: item.batchId,
                    batchNo: batch.batchNo
                });
            }

            // ========================================================
            // STEP 3: Update Agency Outstanding
            // ========================================================
            // A sale creates an asset/receivable that a customer owes us.
            // We register this by executing an atomic positional check relative to CREDIT.
            // ========================================================
            // STEP 3: Update Agency Outstanding (Race Safe)
            // ========================================================

            const invoiceTotal = TransactionService.saleBillValue(lockedSale);

            let existing =
                await tx.agencyOutstanding.findUnique({
                    where: {
                        agencyId_branchId: {
                            agencyId: lockedSale.agencyId,
                            branchId: lockedSale.branchId
                        }
                    }
                });

            if (!existing) {

                try {

                    existing =
                        await tx.agencyOutstanding.create({
                            data: {
                                agencyId: lockedSale.agencyId,
                                branchId: lockedSale.branchId,
                                type: OutstandingType.DEBIT,
                                amount: invoiceTotal,
                                createdAt: lockedSale.createdAt
                            }
                        });

                } catch (err: any) {

                    if (err.code === "P2002") {

                        existing =
                            await tx.agencyOutstanding.findUnique({
                                where: {
                                    agencyId_branchId: {
                                        agencyId: lockedSale.agencyId,
                                        branchId: lockedSale.branchId
                                    }
                                }
                            });

                    } else {

                        throw err;

                    }

                }

            }

            if (!existing) {
                throw new ApiError(
                    "Unable to create Agency Outstanding",
                    500
                );
            }

            let newAmount = Number(existing.amount);
            let currentType = existing.type;

            if (currentType === OutstandingType.DEBIT) {

                newAmount += invoiceTotal;

            } else {

                newAmount -= invoiceTotal;

            }

            if (newAmount < 0) {

                newAmount = Math.abs(newAmount);

                currentType =
                    currentType === OutstandingType.DEBIT
                        ? OutstandingType.CREDIT
                        : OutstandingType.DEBIT;

            }

            await tx.agencyOutstanding.update({
                where: {
                    id: existing.id
                },
                data: {
                    amount: newAmount,
                    type: currentType,
                    updatedAt: lockedSale.createdAt
                }
            });

            /**
             * Apply approved Advance Receipts against this Sales Order
             * so invoice outstanding = grandTotal - advances.
             */
            await TransactionService.applyOrderAdvancesToInvoice(tx, {
                saleId: lockedSale.id,
                salesOrderId: lockedSale.salesOrderId,
                agencyId: lockedSale.agencyId,
                branchId: lockedSale.branchId,
                invoiceTotal,
                applyAdvance: lockedSale.applyAdvance === true
            });

            await LedgerService.postSaleApproval(tx, lockedSale.id);
            if (lockedSale.isRcm) {
                await RcmService.approve(tx, { type: "SALE", id: lockedSale.id }, actor.id);
            }

            /**
             * STEP 4:
             * Return updated sale
             * Outstanding balance is calculated at runtime by getAgencyOutstanding()
             */
            return lockedSale;

        });

        if (approvedSale?.invoiceNo && approvedSale.branchId) {
            await JournalService.approveTaxCompanionsForDocument(
                actor,
                approvedSale.invoiceNo,
                approvedSale.branchId
            );
        }

        return approvedSale;
    }

    /**
     * =========================================
     * REJECT SALE
     * =========================================
    */
    static async rejectSale(
        actor: any,
        saleId: string,
        remarks?: string
    ) {
        if(!actor?.id){
            throw new ApiError("Unauthorized", 401);
        }

        const canReject = await RBACService.hasPermission(
            actor.id,
            "SALE:APPROVE"
        );

        if(!canReject) {
            throw new ApiError("Forbidden", 403);
        }

        const sale = await prisma.sale.findUnique({
            where: {
                id: saleId
            }
        });
        
        if(!sale) {
            throw new ApiError("Sale not found", 404);
        }

        if(sale.status !== "PENDING") {
            throw new ApiError("Only pending sales can be rejected", 400);
        }

        const rejected = await prisma.sale.update({
            where: {
                id: saleId
            },
            data: {
                status: "REJECTED",
                approvedById: actor.id,
                approvedAt: new Date(),
                remarks: remarks?.trim()
            }
        });
        await RcmService.reject(prisma, { type: "SALE", id: saleId }, actor.id);
        return rejected;
    }

    static async updateSale(
        actor: any,
        saleId: string,
        payload: Partial<CreateSalesPayload>
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const existingSale = await prisma.sale.findUnique({
            where: {
                id: saleId
            },
            include: {
                items: true,
                branch: true,
                agency: true
            }
        });

        if (!existingSale) {
            throw new ApiError("Sale not found", 404);
        }

        if (existingSale.status !== "PENDING") {
            throw new ApiError(
                "Only pending sales can be updated",
                400
            );
        }

        /**
         * Validate items
         */
        if (payload.items && payload.items.length > 0) {

            for (const item of payload.items) {

                if (!item.productId || !item.batchId) {
                    throw new ApiError(
                        "Missing required item fields",
                        400
                    );
                }

                if (item.quantity <= 0) {
                    throw new ApiError(
                        "Invalid item quantity",
                        400
                    );
                }

                if (!item.unit) {
                    throw new ApiError(
                        "Item unit is required",
                        400
                    );
                }
            }
        }

        payload.items = this.mergeDuplicateBatchItems(payload.items || []);

        const updatedSale = await prisma.$transaction(async (tx) => {

            /**
             * Determine branch & agency
             * (new payload value or old existing value)
             */
            const branchId =
                payload.branchId || existingSale.branchId;

            const agencyId =
                payload.agencyId || existingSale.agencyId;

            const branch = await tx.branch.findUnique({
                where: {
                    id: branchId
                }
            });

            if (!branch) {
                throw new ApiError("Branch not found", 404);
            }

            const agency = await tx.agency.findUnique({
                where: {
                    id: agencyId
                }
            });

            if (!agency) {
                throw new ApiError("Agency not found", 404);
            }

            const bankAccountId = payload.bankAccountId === undefined
                ? undefined
                : payload.bankAccountId.trim() || null;
            if (bankAccountId) {
                const bankAccount = await tx.bankAccount.findFirst({
                    where: {
                        id: bankAccountId,
                        branchId,
                        isActive: true
                    }
                });
                if (!bankAccount) {
                    throw new ApiError(
                        "Bank account is not available for this branch",
                        400
                    );
                }
            }

            /**
             * GST totals
             */
            let subtotalAmount = 0;
            let totalGSTAmount = 0;

            let totalCGSTAmount = 0;
            let totalSGSTAmount = 0;
            let totalIGSTAmount = 0;

            let grandTotal = 0;

            /**
             * Build updated items
             */
            const itemsData: any[] = [];

            if (payload.items && payload.items.length > 0) {

                for (const item of payload.items) {

                    const batch = await tx.inventoryBatch.findUnique({
                        where: {
                            id: item.batchId
                        },
                        include: {
                            product: true
                        }
                    });

                    if (!batch) {
                        throw new ApiError(
                            `Invalid batch ${item.batchId}`,
                            400
                        );
                    }

                    if (!batch.isActive) {
                        throw new ApiError(
                            `Batch ${batch.batchNo} inactive`,
                            400
                        );
                    }

                    if (batch.productId !== item.productId) {
                        throw new ApiError(
                            "Batch product mismatch",
                            400
                        );
                    }

                    /**
                     * GST calculations
                     */
                    const systemSellingPrice =
                        item.unit === ProductUnit.LTR
                            ? Number(
                                batch.product.sellPriceLTR ||
                                batch.product.sellPricePerUnit
                            )
                            : item.unit === ProductUnit.MT
                            ? Number(batch.product.sellPricePerUnit) * 1000
                            : Number(
                                batch.product.sellPricePerUnit
                            );

                    const sellingPrice =
                        item.unitPrice
                            ? Number(item.unitPrice)
                            : systemSellingPrice;

                    const taxableAmount =
                        item.quantity * sellingPrice;

                    const gstPercent =
                        Number(batch.product.applicableGST) || 0;

                    const isSameState = hasSameGstState(branch, agency);

                    let cgstPercent = 0;
                    let sgstPercent = 0;
                    let igstPercent = 0;

                    let cgstAmount = 0;
                    let sgstAmount = 0;
                    let igstAmount = 0;

                    if (isSameState) {

                        cgstPercent = gstPercent / 2;
                        sgstPercent = gstPercent / 2;

                        cgstAmount =
                            (taxableAmount * cgstPercent) / 100;

                        sgstAmount =
                            (taxableAmount * sgstPercent) / 100;

                    } else {

                        igstPercent = gstPercent;

                        igstAmount =
                            (taxableAmount * igstPercent) / 100;
                    }

                    const gstAmount =
                        cgstAmount +
                        sgstAmount +
                        igstAmount;

                    const totalAmount =
                        taxableAmount + gstAmount;

                    /**
                     * Grand totals
                     */
                    subtotalAmount += taxableAmount;

                    totalGSTAmount += gstAmount;

                    totalCGSTAmount += cgstAmount;
                    totalSGSTAmount += sgstAmount;
                    totalIGSTAmount += igstAmount;

                    grandTotal += totalAmount;

                    itemsData.push({
                        saleId,

                        productId: item.productId,
                        batchId: item.batchId,

                        quantity: item.quantity,
                        unit: item.unit,

                        sellingPrice,

                        taxableAmount,

                        gstPercent,

                        cgstPercent,
                        sgstPercent,
                        igstPercent,

                        cgstAmount,
                        sgstAmount,
                        igstAmount,

                        gstAmount,
                        totalAmount
                    });
                }
            }

            /**
             * The stored addresses belong to the customer, so a new customer clears them.
             */
            const addresses = await resolveSaleAddresses(tx, agency, payload);
            const otherAgency = agencyId !== existingSale.agencyId ? Prisma.DbNull : undefined;

            /**
             * Update master sale
             */
            await tx.sale.update({
                where: {
                    id: saleId
                },
                data: {
                    billingAddress: addresses.billingAddress ?? otherAgency,
                    shippingAddress: addresses.shippingAddress ?? otherAgency,

                    agency: {
                        connect: {
                            id: agencyId
                        }
                    },

                    branch: {
                        connect: {
                            id: branchId
                        }
                    },

                    ...(bankAccountId === undefined
                        ? {}
                        : bankAccountId
                            ? { bankAccount: { connect: { id: bankAccountId } } }
                            : { bankAccount: { disconnect: true } }),

                    remarks:
                        payload.remarks !== undefined
                            ? payload.remarks.trim()
                            : undefined,

                    invoiceDate:
                        payload.invoiceDate
                            ? new Date(payload.invoiceDate)
                            : undefined,

                    voucherType:
                        "SALE",

                    ...(payload.isRcm !== undefined
                        ? { isRcm: readFlag(payload.isRcm) }
                        : {}),

                    otherReference:
                        payload.otherReference !== undefined
                            ? payload.otherReference.trim()
                            : undefined,

                    irn:
                        payload.irn !== undefined
                            ? payload.irn.trim()
                            : undefined,

                    ackNo:
                        payload.ackNo !== undefined
                            ? payload.ackNo.trim()
                            : undefined,

                    ackDate:
                        payload.ackDate !== undefined
                            ? payload.ackDate
                                ? new Date(payload.ackDate)
                                : null
                            : undefined,

                    qrCodeImage:
                        payload.qrCodeImage !== undefined
                            ? payload.qrCodeImage.trim()
                            : undefined,

                    modeOfPayment:
                        payload.modeOfPayment !== undefined
                            ? payload.modeOfPayment.trim()
                            : undefined,

                    ...(payload.applyAdvance !== undefined
                        ? { applyAdvance: TransactionService.readApplyAdvance(payload.applyAdvance) }
                        : {}),

                    referenceNo:
                        payload.referenceNo !== undefined
                            ? payload.referenceNo.trim()
                            : undefined,

                    referenceDate:
                        payload.referenceDate !== undefined
                            ? payload.referenceDate
                                ? new Date(payload.referenceDate)
                                : null
                            : undefined,

                    roundOffAmount:
                        payload.roundOffAmount,

                    ...(payload.items && {

                        subTotalAmount: subtotalAmount,

                        totalGSTAmount,

                        totalCGSTAmount,

                        totalSGSTAmount,

                        totalIGSTAmount,

                        grandTotal

                    })

                }
            });

            if (payload.transport) {

                await tx.saleTransport.upsert({

                    where: {
                        saleId
                    },

                    update: {

                        deliveryNote:
                            payload.transport.deliveryNote,

                        buyerOrderNo:
                            payload.transport.buyerOrderNo,

                        buyerOrderDate:
                            payload.transport.buyerOrderDate
                                ? new Date(payload.transport.buyerOrderDate)
                                : null,

                        termsOfDelivery:
                            payload.transport.termsOfDelivery,

                        despatchDocNo:
                            payload.transport.despatchDocNo,

                        despatchDocDate:
                            payload.transport.despatchDocDate
                                ? new Date(payload.transport.despatchDocDate)
                                : null,

                        despatchThrough:
                            payload.transport.despatchThrough,

                        destination:
                            payload.transport.destination,

                        vehicleOrFlightNo:
                            payload.transport.vehicleOrFlightNo,

                        transporterId:
                            payload.transport.transporterId?.trim() || null,

                        transporterName:
                            payload.transport.transporterName?.trim() || null,

                        billOfLadingNo:
                            payload.transport.billOfLadingNo,

                        portOfLoading:
                            payload.transport.portOfLoading,

                        portOfDischarge:
                            payload.transport.portOfDischarge,

                        countryTo:
                            payload.transport.countryTo,

                        shippingNo:
                            payload.transport.shippingNo,

                        shippingDate:
                            payload.transport.shippingDate
                                ? new Date(payload.transport.shippingDate)
                                : null,

                        portCode:
                            payload.transport.portCode

                    },

                    create: {

                        saleId,

                        deliveryNote:
                            payload.transport.deliveryNote,

                        buyerOrderNo:
                            payload.transport.buyerOrderNo,

                        buyerOrderDate:
                            payload.transport.buyerOrderDate
                                ? new Date(payload.transport.buyerOrderDate)
                                : undefined,

                        termsOfDelivery:
                            payload.transport.termsOfDelivery,

                        despatchDocNo:
                            payload.transport.despatchDocNo,

                        despatchDocDate:
                            payload.transport.despatchDocDate
                                ? new Date(payload.transport.despatchDocDate)
                                : undefined,

                        despatchThrough:
                            payload.transport.despatchThrough,

                        destination:
                            payload.transport.destination,

                        vehicleOrFlightNo:
                            payload.transport.vehicleOrFlightNo,

                        transporterId:
                            payload.transport.transporterId?.trim() || null,

                        transporterName:
                            payload.transport.transporterName?.trim() || null,

                        billOfLadingNo:
                            payload.transport.billOfLadingNo,

                        portOfLoading:
                            payload.transport.portOfLoading,

                        portOfDischarge:
                            payload.transport.portOfDischarge,

                        countryTo:
                            payload.transport.countryTo,

                        shippingNo:
                            payload.transport.shippingNo,

                        shippingDate:
                            payload.transport.shippingDate
                                ? new Date(payload.transport.shippingDate)
                                : undefined,

                        portCode:
                            payload.transport.portCode

                    }

                });

            }

            /**
             * Replace items
             */
            if (payload.items) {

                await tx.salesItem.deleteMany({
                    where: {
                        saleId
                    }
                });

                await tx.salesItem.createMany({
                    data: itemsData
                });
            }

            // The amounts, the date or the tick may have changed.
            await RcmService.sync(tx, { type: "SALE", id: saleId }, actor.id);

            /**
             * Return updated sale
             */
            return tx.sale.findUnique({
                where: {
                    id: saleId
                },
                include: {
                    agency: true,
                    branch: true,
                    transport: true,
                    createdBy: {
                        select: {
                            id: true,
                            name: true,
                            email: true
                        }
                    },

                    approvedBy: {
                        select: {
                            id: true,
                            name: true,
                            email: true
                        }
                    },

                    items: {
                        include: {
                            product: true,
                            batch: true
                        }
                    }
                }
            });
        });

        return updatedSale;
    }


    private static async loadSaleForInvoice(
        saleId: string,
        approvedOnly: boolean
    ) {
        const [sale, invoiceSettings] = await Promise.all([
            prisma.sale.findUnique({
                where: {
                    id: saleId,
                    ...(approvedOnly && {
                        status: "APPROVED"
                    })
                },
                include: {
                    agency: true,
                    branch: {
                        include: {
                            bankAccounts: {
                                where: {
                                    isActive: true
                                },
                                orderBy: {
                                    createdAt: "asc"
                                }
                            }
                        }
                    },
                    transport: true,
                    items: {
                        include: {
                            product: true,
                            batch: true
                        }
                    }
                }
            }),
            prisma.setting.findFirst({
                orderBy: {
                    createdAt: "asc"
                }
            })
        ]);

        return sale
            ? {
                ...sale,
                invoiceSettings
            }
            : null;
    }

    static async downloadInvoicePDF(
        actor: any,
        saleId: string
    ) {
        if(!actor?.id){
            throw new ApiError("Unauthorized", 401);
        }

        const sale =
            await this.loadSaleForInvoice(
                saleId,
                true
            );

        if(!sale){
            throw new ApiError("Sale not found or is Not Approved", 404);
        }

        const invoiceData = SalesToInvMapper.map(sale);

        const pdf =
            await InvoiceRenderer.generatePdf(
                invoiceData
            );

        return pdf;
    }

    static async previewInvoice(
        actor: any,
        saleId: string
    ) {
        if(!actor?.id){
            throw new ApiError("Unauthorized", 401);
        }

        const sale =
            await this.loadSaleForInvoice(
                saleId,
                false
            );

        if (!sale) {
            throw new ApiError("Sale not found", 404);
        }

        const data = SalesToInvMapper.map(sale);

        return InvoiceRenderer.generatePdf(
            data
        );
    }
}
