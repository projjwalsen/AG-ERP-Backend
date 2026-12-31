import {
    JournalDirection,
    TransactionDirection,
    JournalGroupType,
    JournalHeadKind,
    JournalHeadType,
    JournalStatus,
    OutstandingType,
    PaymentMode,
    ProductUnit,
    VoucherType,
    Prisma
} from "@prisma/client";
import { ApiError } from "../../core/middleware/errorHandler";
import { prisma } from "../../config/db";
import { RBACService } from "../rbac/rbac.service";
import { InventoryService } from "../inventory/inventory.service";
import { ProductLedgerService } from "../accounting/productLedger/productLedger.service";
import { LedgerService } from "../accounting/ledger/ledger.service";
import { TransactionService } from "../transaction/transac.service";
import { JournalService } from "../journal/journal.service";
import { buildPurchaseNarration } from "../../core/utils/narration";
import {
    attachmentPublicMeta,
    deleteInvoiceAttachment,
    resolveInvoiceAttachmentPath,
    saveInvoiceAttachment
} from "../../core/utils/localAttachmentStorage";

type PurchaseItemPayload = {
    productId?: string;
    purchaseOrderItemId?: string;
    assetName?: string;
    batchNo?: string;

    quantity: number;
    unit: ProductUnit;
    purchasePrice: number;

    taxableAmount?: number;

    gstPercent?: number;

    cgstAmount?: number;

    sgstAmount?: number;

    igstAmount?: number;

    gstAmount?: number;

    totalAmount?: number;
}

function optionalDate(value?: Date | string | null): Date | undefined {
    if (value == null) return undefined;
    if (typeof value === "string" && value.trim() === "") return undefined;
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
        throw new ApiError("Invalid date. Use a real calendar date.", 400);
    }
    return date;
}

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

type PurchaseTransportPayload = {

    purchaseOrderNo?: string;

    purchaseOrderDate?: Date | string;

    termsOfDelivery?: string;

    receiptNoteNo?: string;

    receiptNoteDate?: Date | string;

    lrNo?: string;

    lrDate?: Date | string;

    dispatchThrough?: string;

    destination?: string;

    vehicleOrFlightNo?: string;

    portOfLoading?: string;

    portOfDischarge?: string;

    countryTo?: string;

    billOfEntryNo?: string;

    billOfEntryDate?: Date | string;

    portCode?: string;

}

type createPurchasePayload = {
    purchaseOrderId?: string;

    agencyId: string;
    branchId: string;

    invoiceNo: string;
    invoiceDate?: Date | string;
    voucherType?: VoucherType;
    isRcm?: boolean | string | number | null;
    supplierInvoiceDate?: Date | string;
    otherReference?: string;
    remarks?: string;
    path?: string;

    roundOffAmount?: number;
    subtotalAmount?: number;
    totalCGSTAmount?: number;
    totalSGSTAmount?: number;
    totalIGSTAmount?: number;
    totalGSTAmount?: number;
    grandTotal?: number;
    isTdsApplicable?: boolean | null;
    tdsPercent?: number | null;
    tdsAmount?: number | null;
    tdsCategoryId?: string | null;
    isTcsApplicable?: boolean | null;
    tcsPercent?: number | null;
    tcsAmount?: number | null;
    tcsCategoryId?: string | null;
    applyAdvance?: boolean | string | number | null;
    transport?: PurchaseTransportPayload;

    items: PurchaseItemPayload[];
    voucherDate?: Date;
    approvedAt?: Date;
    importedTotals?: {
        subTotal: number;
        totalCGST: number;
        totalSGST: number;
        totalIGST: number;
        totalGST: number;
        roundOff: number;
        grandTotal: number;
    };
}

type PurchaseCreateOptions = {
    importMode?: boolean;
};
export class PurchaseService {

    static async createPurchase(
        actor: any,
        payload: createPurchasePayload,
        options: PurchaseCreateOptions = {}
    ) {
        if(!actor?.id){
            throw new ApiError("Unauthorized", 401);
        }
        if (payload.purchaseOrderId) {
            const linkedOrder = await prisma.purchaseOrder.findUnique({
                where: { id: payload.purchaseOrderId },
                select: { orderType: true }
            });
            if (linkedOrder?.orderType === "ASSET") {
                return this.createAssetPurchase(actor, payload);
            }
        }
        const normalizedInvoiceNo = payload.invoiceNo.trim().toUpperCase();
        const voucherType =
            payload.voucherType ?? VoucherType.PURCHASE;
        const isRcmPurchase =
            voucherType === VoucherType.RCM_PURCHASE;
        const isRcm =
            payload.isRcm === true ||
            payload.isRcm === "true" ||
            payload.isRcm === 1 ||
            payload.isRcm === "1" ||
            isRcmPurchase;

        if (
            voucherType !== VoucherType.PURCHASE &&
            voucherType !== VoucherType.RCM_PURCHASE
        ) {
            throw new ApiError(
                "Purchase voucher type must be PURCHASE or RCM_PURCHASE",
                400
            );
        }
        payload.voucherType = voucherType;

        if(!payload?.agencyId || !payload?.branchId || !payload?.invoiceNo ){
            throw new ApiError("Missing required purchase fields", 400);
        }

        if(!payload?.items || payload?.items.length === 0){
            throw new ApiError("Purchase items are required", 400);
        }
        if (isRcmPurchase) {
            payload.items = payload.items.map((item, index) => ({
                ...item,
                assetName: item.assetName?.trim() || "RCM Purchase",
                batchNo: item.batchNo?.trim() || `RCM-${index + 1}`,
                quantity: Number(item.quantity) > 0 ? Number(item.quantity) : 1,
                unit: item.unit || "NOS",
                purchasePrice: Number(
                    item.purchasePrice ?? item.taxableAmount ?? 0
                ),
            }));
        }
        /** Validate each items */
        for(const item of payload.items){
            if (!isRcmPurchase && (!item?.productId || !item?.batchNo)) {
                throw new ApiError("Missing required item fields", 400);
            }
            if (isRcmPurchase && !item?.assetName && !item?.productId) {
                throw new ApiError("Missing required item fields", 400);
            }

            if(item?.quantity <= 0){
                throw new ApiError("Invalid item quantity", 400);
            }

            if(item?.purchasePrice < 0){
                throw new ApiError("Invalid item purchase price", 400);
            }

            if(!item?.unit){
                throw new ApiError("Item unit is required", 400);
            }
        }
        /**
         * Prevent duplicate batches in the same purchase
         */
        const batchKeys = new Set();

        if (!isRcmPurchase) {
            for(const item of payload.items){
                const key = `${item.productId}-${(item.batchNo || "").trim()}`;

                if(batchKeys.has(key)){
                    throw new ApiError(`Duplicate batch ${item.batchNo} for same product`, 400);
                }
                batchKeys.add(key);
            }
        }

        /** Agency / Branch / Invoice validation */
        const [agency, branch, existingInvoice] = await Promise.all([
            prisma.agency.findUnique({
                where: {
                    id: payload.agencyId
                }
            }),
            prisma.branch.findUnique({
                where: {
                    id: payload.branchId
                }
            }),
            prisma.purchase.findFirst({
                where: {
                    ...(options.importMode
                        ? {
                            branchId: payload.branchId,
                            agencyId: payload.agencyId,
                            invoiceNo: normalizedInvoiceNo
                        }
                        : {
                            invoiceNo: normalizedInvoiceNo
                        })
                }
            })
        ]);

        if (!agency) {
            throw new ApiError("Agency not found", 404);
        }

        if (
            agency.type !== "VENDOR" &&
            agency.type !== "BOTH"
        ) {
            throw new ApiError(
                "Selected agency is not a vendor",
                400
            );
        }

        if (!branch) {
            throw new ApiError("Branch not found", 404);
        }

        if (!branch.isActive) {
            throw new ApiError(
                "Branch is inactive",
                400
            );
        }

        if (existingInvoice) {
            throw new ApiError(
                "Purchase invoice already exists",
                400
            );
        }

        /** Calculate the GST + Totals amounts */
        let subTotalAmount = 0;

        let totalCGSTAmount = 0;

        let totalSGSTAmount = 0;

        let totalIGSTAmount = 0;

        let totalGSTAmount = 0;

        let grandTotal = 0;

        const roundOffAmount =
            payload.roundOffAmount ?? 0;

        const processedItems = [];
        const money = (v: number) =>
            Math.round(v * 100) / 100;
        const productIds = [...new Set(
            payload.items
                .map(item => item.productId)
                .filter((id): id is string => Boolean(id))
        )];
        const products = productIds.length
            ? await prisma.product.findMany({
                where: {
                    id: {
                        in: productIds
                    }
                }
            })
            : [];

        const productMap = new Map(
            products.map(product => [product.id, product])
        );

        for(const item of payload.items){
            if (!isRcmPurchase && (!item.productId || !item.batchNo)) {
                throw new ApiError("Missing required item fields", 400);
            }

            if(item.quantity <= 0){
                throw new ApiError("Invalid item quantity", 400);
            }

            if(item.purchasePrice < 0){
                throw new ApiError("Invalid item purchase price", 400);
            }


            const product = item.productId ? productMap.get(item.productId) : undefined;

            if(!product && (!isRcmPurchase || item.productId)){
                throw new ApiError(`Product not found for ID ${item.productId}`, 404);
            }

            // product gst percent
            const gstPercent =
                payload.importedTotals || isRcmPurchase
                    ? Number(item.gstPercent ?? product?.applicableGST ?? 0)
                    : Number(product?.applicableGST) || 0;

            // taxable amount = quantity * purchase price
            

            const taxableAmount =
                payload.importedTotals || (isRcmPurchase && item.taxableAmount != null)
                    ? Number(item.taxableAmount ?? 0)
                    : money(
                        Number(item.quantity) *
                        Number(item.purchasePrice)
                    );

            let cgstAmount = 0;
            let sgstAmount = 0;
            let igstAmount = 0;
            let gstAmount = 0;
            let totalAmount = 0;

            if (payload.importedTotals) {

                cgstAmount = money(Number(item.cgstAmount ?? 0));

                sgstAmount = money(Number(item.sgstAmount ?? 0));

                igstAmount = money(Number(item.igstAmount ?? 0));

                gstAmount = money(Number(item.gstAmount ?? 0));

                totalAmount = money(Number(item.totalAmount ?? 0));

            } else {

                if (hasSameGstState(branch, agency)) {

                    cgstAmount = money(
                        (taxableAmount * gstPercent) / 200
                    );

                    sgstAmount = money(
                        (taxableAmount * gstPercent) / 200
                    );

                } else {

                    igstAmount = money(
                        (taxableAmount * gstPercent) / 100
                    );

                }

                gstAmount = money(
                    cgstAmount +
                    sgstAmount +
                    igstAmount
                );

                totalAmount = money(
                    taxableAmount +
                    gstAmount
                );
            }

            subTotalAmount = money(
                subTotalAmount + taxableAmount
            );

            totalCGSTAmount = money(
                totalCGSTAmount + cgstAmount
            );

            totalSGSTAmount = money(
                totalSGSTAmount + sgstAmount
            );

            totalIGSTAmount = money(
                totalIGSTAmount + igstAmount
            );

            totalGSTAmount = money(
                totalGSTAmount + gstAmount
            );

            processedItems.push({
                productId: item.productId || null,
                assetName: isRcmPurchase ? (item.assetName || "RCM Purchase") : item.assetName,
                batchNo: item.batchNo,
                quantity: item.quantity,
                unit: item.unit,
                purchasePrice: money(item.purchasePrice),

                taxableAmount,

                gstPercent,

                gstAmount,

                totalAmount
            });
        }

        const hasRcmTotals =
            isRcmPurchase &&
            (
                payload.importedTotals ||
                payload.subtotalAmount !== undefined ||
                payload.totalCGSTAmount !== undefined ||
                payload.totalSGSTAmount !== undefined ||
                payload.totalIGSTAmount !== undefined ||
                payload.totalGSTAmount !== undefined ||
                payload.grandTotal !== undefined
            );

        if (hasRcmTotals) {
            subTotalAmount = Number(
                payload.importedTotals?.subTotal ?? payload.subtotalAmount ?? 0
            );
            totalCGSTAmount = Number(
                payload.importedTotals?.totalCGST ?? payload.totalCGSTAmount ?? 0
            );
            totalSGSTAmount = Number(
                payload.importedTotals?.totalSGST ?? payload.totalSGSTAmount ?? 0
            );
            totalIGSTAmount = Number(
                payload.importedTotals?.totalIGST ?? payload.totalIGSTAmount ?? 0
            );
            totalGSTAmount = Number(
                payload.importedTotals?.totalGST ?? payload.totalGSTAmount ?? 0
            );
            grandTotal = Number(
                payload.importedTotals?.grandTotal ??
                payload.grandTotal ??
                money(subTotalAmount + totalGSTAmount + roundOffAmount)
            );
        } else if (payload.importedTotals) {
            const expectedGrandTotal =
                money(
                    subTotalAmount +
                    totalGSTAmount +
                    roundOffAmount
                );

            if (
                Math.abs(
                    money(payload.importedTotals.subTotal) -
                    subTotalAmount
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
                    `Purchase import total mismatch for invoice ${normalizedInvoiceNo}. Items ${subTotalAmount} + GST ${totalGSTAmount} + RoundOff ${roundOffAmount} = ${expectedGrandTotal}, but imported Grand Total is ${payload.importedTotals.grandTotal}`,
                    400
                );
            }

            subTotalAmount =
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

            grandTotal = money(
                subTotalAmount +
                totalGSTAmount +
                roundOffAmount
            );

        }

        if (
            payload.importedTotals &&
            totalGSTAmount === 0 &&
            grandTotal > subTotalAmount
        ) {

            totalGSTAmount = Number(
                (grandTotal - subTotalAmount - roundOffAmount)
                    .toFixed(2)
            );

            const sameState = hasSameGstState(branch, agency);

            if (sameState) {

                totalCGSTAmount = Number(
                    (totalGSTAmount / 2).toFixed(2)
                );

                totalSGSTAmount = Number(
                    (
                        totalGSTAmount -
                        totalCGSTAmount
                    ).toFixed(2)
                );

                totalIGSTAmount = 0;

            } else {

                totalIGSTAmount = totalGSTAmount;

                totalCGSTAmount = 0;

                totalSGSTAmount = 0;

            }

        }


        /** Create Purchase */
        const purchase = await prisma.purchase.create({
            data:{
                purchaseOrderId: payload.purchaseOrderId || null,
                applyAdvance: TransactionService.readApplyAdvance(payload.applyAdvance),

                agencyId: payload.agencyId,

                branchId: payload.branchId,

                invoiceNo: normalizedInvoiceNo,

                invoiceDate:
                    payload.invoiceDate
                    ? new Date(payload.invoiceDate)
                    : new Date(),

                supplierInvoiceDate:
                    payload.supplierInvoiceDate
                    ? new Date(payload.supplierInvoiceDate)
                    : undefined,

                voucherType:
                    payload.voucherType ?? VoucherType.PURCHASE,

                isRcm,

                otherReference:
                    payload.otherReference,

                remarks:
                    payload.remarks,

                path:
                    payload.path?.trim() || null,

                subtotalAmount:subTotalAmount,

                totalCGSTAmount,

                totalSGSTAmount,

                totalIGSTAmount,

                totalGSTAmount,

                roundOffAmount,

                grandTotal,

                isTdsApplicable: payload.isTdsApplicable ?? null,
                tdsPercent: payload.isTdsApplicable ? (payload.tdsPercent ?? null) : null,
                tdsAmount: payload.isTdsApplicable ? (payload.tdsAmount ?? null) : null,
                tdsCategoryId: payload.isTdsApplicable ? (payload.tdsCategoryId ?? null) : null,
                isTcsApplicable: payload.isTcsApplicable ?? null,
                tcsPercent: payload.isTcsApplicable ? (payload.tcsPercent ?? null) : null,
                tcsAmount: payload.isTcsApplicable ? (payload.tcsAmount ?? null) : null,
                tcsCategoryId: payload.isTcsApplicable ? (payload.tcsCategoryId ?? null) : null,

                createdById:actor.id,
                createdAt:
                    payload.voucherDate
                        ? new Date(payload.voucherDate)
                        : new Date(),


                transport:

                    payload.transport
                    ?{

                        create:{

                            ...payload.transport,

                            purchaseOrderDate: optionalDate(
                                payload.transport.purchaseOrderDate
                            ),

                            receiptNoteDate: optionalDate(
                                payload.transport.receiptNoteDate
                            ),

                            lrDate: optionalDate(
                                payload.transport.lrDate
                            ),

                            billOfEntryDate: optionalDate(
                                payload.transport.billOfEntryDate
                            ),

                        }

                    }

                    :undefined,

                items:{
                    create:processedItems
                }

            },
            include: {
                agency: true,
                branch: true,
                transport: true,
                items: {
                    include: {
                        product: true
                    }
                }
            }
        });

        const existingRemarks =
            purchase.remarks?.trim();

        let finalPurchase = purchase;

        if (!existingRemarks) {
            const narration = buildPurchaseNarration(purchase);
            finalPurchase = await prisma.purchase.update({
                where: { id: purchase.id },
                data: { remarks: narration },
                include: {
                    agency: true,
                    branch: true,
                    transport: true,
                    items: { include: { product: true } }
                }
            });
        }

        await this.createTaxCompanionJournals(actor, finalPurchase, payload);
        if (isRcm) {
            await this.createRcmCompanionJournals(actor, finalPurchase);
        }
        return finalPurchase;
    }

    private static rcmTaxKinds(purchase: {
        totalCGSTAmount: Prisma.Decimal | number;
        totalSGSTAmount: Prisma.Decimal | number;
        totalIGSTAmount: Prisma.Decimal | number;
    }) {
        return (
            [
                { taxKind: "CGST" as const, amount: Number(purchase.totalCGSTAmount) },
                { taxKind: "SGST" as const, amount: Number(purchase.totalSGSTAmount) },
                { taxKind: "IGST" as const, amount: Number(purchase.totalIGSTAmount) }
            ] as const
        ).filter((tax) => tax.amount > 0);
    }

    private static async createRcmCompanionJournals(
        actor: any,
        purchase: {
            invoiceNo: string;
            branchId: string;
            agencyId: string;
            invoiceDate: Date | null;
            totalCGSTAmount: Prisma.Decimal | number;
            totalSGSTAmount: Prisma.Decimal | number;
            totalIGSTAmount: Prisma.Decimal | number;
        }
    ) {
        for (const tax of this.rcmTaxKinds(purchase)) {
            const remarks = LedgerService.rcmJournalRemarks(purchase.invoiceNo, tax.taxKind);
            const existing = await prisma.journal.findFirst({
                where: {
                    branchId: purchase.branchId,
                    remarks,
                    status: { in: ["PENDING", "APPROVED"] }
                }
            });
            if (existing) continue;

            const head = await prisma.journalHead.findFirst({
                where: {
                    name: `OUTPUT RCM ${tax.taxKind}`,
                    parent: {
                        name: "RCM",
                        parent: {
                            name: "GST",
                            parent: { name: "Duties & Taxes" }
                        }
                    }
                },
                include: { categories: true }
            });
            if (!head) {
                throw new ApiError(
                    `OUTPUT RCM ${tax.taxKind} journal head was not found under Duties & Taxes / GST / RCM`,
                    404
                );
            }

            const category =
                head.categories.find((row) => row.isActive) ||
                head.categories[0] ||
                null;

            await prisma.journal.create({
                data: {
                    branchId: purchase.branchId,
                    agencyId: purchase.agencyId,
                    journalHeadId: head.id,
                    categoryId: category?.id ?? null,
                    amount: tax.amount,
                    direction: JournalDirection.INWARD,
                    paymentMode: PaymentMode.OFFLINE,
                    categoryPath: `Duties & Taxes/GST/RCM/OUTPUT RCM ${tax.taxKind}`,
                    remarks,
                    journalDate: purchase.invoiceDate ?? new Date(),
                    status: JournalStatus.PENDING,
                    createdById: actor.id,
                    cgstAmount: tax.taxKind === "CGST" ? tax.amount : null,
                    sgstAmount: tax.taxKind === "SGST" ? tax.amount : null,
                    igstAmount: tax.taxKind === "IGST" ? tax.amount : null
                }
            });
        }
    }

    private static async createTaxCompanionJournals(
        actor: any,
        purchase: { id: string; invoiceNo: string; branchId: string; agencyId: string },
        payload: createPurchasePayload
    ) {
        const referenceLabel = purchase.invoiceNo;
        if (payload.isTdsApplicable && payload.tdsCategoryId && Number(payload.tdsAmount) > 0) {
            await JournalService.createTaxCompanionJournal(actor, {
                kind: "TDS",
                categoryId: payload.tdsCategoryId,
                amount: Number(payload.tdsAmount),
                branchId: purchase.branchId,
                agencyId: purchase.agencyId,
                referenceLabel
            });
        }
        if (payload.isTcsApplicable && payload.tcsCategoryId && Number(payload.tcsAmount) > 0) {
            await JournalService.createTaxCompanionJournal(actor, {
                kind: "TCS",
                categoryId: payload.tcsCategoryId,
                amount: Number(payload.tcsAmount),
                branchId: purchase.branchId,
                agencyId: purchase.agencyId,
                referenceLabel
            });
        }
    }

    static async getAllPurchases(
        actor: any,
        query?: {
            page?: number;
            limit?: number;
            status?: "PENDING" | "APPROVED" | "REJECTED";
            branchId?: string;
            voucherType?: VoucherType;
            path?: string;
            search?: string;
        }
    ) {
        if(!actor?.id){
            throw new ApiError("Unauthorized", 401);
        }

        const page = query?.page || 1;
        const limit = query?.limit || 10;

        const skip = (page - 1) * limit;

        const search = query?.search?.trim();

        const where: Prisma.PurchaseWhereInput = {
            ...(query?.status && {
                status: query.status
            }),
            ...(query?.branchId && {
                branchId: query.branchId
            }),
            ...(query?.voucherType && {
                voucherType: query.voucherType
            }),
            ...(query?.path && {
                path: {
                    contains: query.path.trim(),
                    mode: "insensitive"
                }
            }),
            ...(search && {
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
                    },
                    {
                        path: {
                            contains: search,
                            mode: "insensitive"
                        }
                    }
                ]
            })
        }
        
        const [purchases, total] = await Promise.all([
            prisma.purchase.findMany({
                where,
                include: {
                    agency: {
                        select: {
                            id: true,
                            name: true,
                            type: true
                        }
                    },

                    branch: {
                        select: {
                            id: true,
                            name: true,
                            code: true
                        }
                    },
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
                            product: {
                                select: {
                                    id: true,
                                    name: true,
                                    hsnNo: true,
                                    applicableGST: true
                                }
                            },
                        }
                    }
                },
                orderBy: {
                    createdAt: "desc"
                },
                skip,
                take: limit
            }),

            prisma.purchase.count({
                where
            })
        ]);

        return {
            data: purchases.map((purchase) => ({
                ...purchase,

                subtotalAmount: Number(
                    purchase.subtotalAmount
                ),

                totalGSTAmount: Number(
                    purchase.totalGSTAmount
                ),

                

                grandTotal: Number(
                    purchase.grandTotal
                ),

                items: purchase.items.map((item) => ({
                    ...item,

                    quantity: Number(item.quantity),
                    purchasePrice: Number(item.purchasePrice),

                    taxableAmount: Number(
                        item.taxableAmount
                    ),

                    gstPercent: Number(
                        item.gstPercent
                    ),

                    gstAmount: Number(
                        item.gstAmount
                    ),

                    totalAmount: Number(
                        item.totalAmount
                    )
                }))
            })),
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

    static async getPurchaseById(
        actor: any,
        purchaseId: string
    ){
        if(!actor?.id){
            throw new ApiError("Unauthorized", 401);
        }

        const purchase = await prisma.purchase.findUnique({
            where: {
                id: purchaseId
            },
            include: {
                agency: true,
                branch: true,
                createdBy: {
                    select: {
                        id: true,
                        name: true,
                        email: true
                    }
                },
                transport: true,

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

        if(!purchase){
            throw new ApiError("Purchase not found", 404);
        }

        const {
            attachmentStoredName: _stored,
            ...safePurchase
        } = purchase;

        return {
            ...safePurchase,

            ...attachmentPublicMeta(purchase),

            subtotalAmount: Number(
                purchase.subtotalAmount
            ),

            totalGSTAmount: Number(
                purchase.totalGSTAmount
            ),

            grandTotal: Number(
                purchase.grandTotal
            ),

            advanceAdjustment: await TransactionService.describeInvoiceAdvance({
                status: purchase.status,
                applyAdvance: purchase.applyAdvance === true,
                invoiceTotal: Number(purchase.grandTotal),
                agencyId: purchase.agencyId,
                branchId: purchase.branchId,
                direction: TransactionDirection.OUTWARD,
                purchaseOrderId: purchase.purchaseOrderId,
                purchaseId: purchase.id
            }),

            items: purchase.items.map((item) => ({
                ...item,

                quantity: Number(item.quantity),
                purchasePrice: Number(item.purchasePrice),

                taxableAmount: Number(
                    item.taxableAmount
                ),

                gstPercent: Number(
                    item.gstPercent
                ),

                gstAmount: Number(
                    item.gstAmount
                ),

                totalAmount: Number(
                    item.totalAmount
                )
            }))
        };
    }

    static async uploadPurchaseAttachment(
        actor: any,
        purchaseId: string,
        file?: Express.Multer.File
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const canWrite = await RBACService.hasPermission(
            actor.id,
            "PURCHASE:WRITE"
        );

        if (!canWrite) {
            throw new ApiError("Forbidden", 403);
        }

        const purchase = await prisma.purchase.findUnique({
            where: { id: purchaseId },
            select: {
                id: true,
                attachmentStoredName: true
            }
        });

        if (!purchase) {
            throw new ApiError("Purchase not found", 404);
        }

        const saved = saveInvoiceAttachment(
            "purchase",
            purchase.id,
            file as Express.Multer.File,
            purchase.attachmentStoredName
        );

        const updated = await prisma.purchase.update({
            where: { id: purchase.id },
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

    static async getPurchaseAttachmentFile(
        actor: any,
        purchaseId: string
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const canView = await RBACService.hasPermission(
            actor.id,
            "PURCHASE:VIEW"
        );

        if (!canView) {
            throw new ApiError("Forbidden", 403);
        }

        const purchase = await prisma.purchase.findUnique({
            where: { id: purchaseId },
            select: {
                id: true,
                attachmentOriginalName: true,
                attachmentStoredName: true,
                attachmentMimeType: true
            }
        });

        if (!purchase) {
            throw new ApiError("Purchase not found", 404);
        }

        if (!purchase.attachmentStoredName) {
            throw new ApiError("No attachment found for this purchase", 404);
        }

        const absolutePath = resolveInvoiceAttachmentPath(
            "purchase",
            purchase.attachmentStoredName
        );

        return {
            absolutePath,
            originalName: purchase.attachmentOriginalName || "purchase-attachment",
            mimeType: purchase.attachmentMimeType || "application/octet-stream"
        };
    }

    static async deletePurchaseAttachment(
        actor: any,
        purchaseId: string
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const canWrite = await RBACService.hasPermission(
            actor.id,
            "PURCHASE:WRITE"
        );

        if (!canWrite) {
            throw new ApiError("Forbidden", 403);
        }

        const purchase = await prisma.purchase.findUnique({
            where: { id: purchaseId },
            select: {
                id: true,
                attachmentStoredName: true
            }
        });

        if (!purchase) {
            throw new ApiError("Purchase not found", 404);
        }

        if (!purchase.attachmentStoredName) {
            throw new ApiError("No attachment found for this purchase", 404);
        }

        deleteInvoiceAttachment("purchase", purchase.attachmentStoredName);

        await prisma.purchase.update({
            where: { id: purchase.id },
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

    static async createAssetPurchase(
        actor: any,
        payload: createPurchasePayload
    ) {
        if (!payload.purchaseOrderId) {
            throw new ApiError("Asset purchase needs a purchase order", 400);
        }
        if (!payload.agencyId || !payload.branchId || !payload.invoiceNo?.trim()) {
            throw new ApiError("Missing required purchase fields", 400);
        }
        const normalizedInvoiceNo = payload.invoiceNo.trim().toUpperCase();
        const order = await prisma.purchaseOrder.findUnique({
            where: { id: payload.purchaseOrderId },
            include: { items: true }
        });
        if (!order || order.orderType !== "ASSET") {
            throw new ApiError("Selected purchase order is not an asset order", 400);
        }
        if (order.status === "REJECTED") {
            throw new ApiError("Rejected purchase order cannot be purchased", 400);
        }
        if (order.agencyId !== payload.agencyId || order.branchId !== payload.branchId) {
            throw new ApiError("Purchase agency and branch must match the purchase order", 400);
        }

        const [agency, branch, existingInvoice] = await Promise.all([
            prisma.agency.findUnique({ where: { id: payload.agencyId } }),
            prisma.branch.findUnique({ where: { id: payload.branchId } }),
            prisma.purchase.findFirst({
                where: {
                    branchId: payload.branchId,
                    agencyId: payload.agencyId,
                    invoiceNo: normalizedInvoiceNo
                }
            })
        ]);
        if (!agency) throw new ApiError("Agency not found", 404);
        if (agency.type !== "VENDOR" && agency.type !== "BOTH") {
            throw new ApiError("Selected agency is not a vendor", 400);
        }
        if (!branch || !branch.isActive) throw new ApiError("Branch is inactive", 400);
        if (existingInvoice) throw new ApiError("Purchase invoice already exists", 400);

        const money = (value: number) => Math.round(Number(value || 0) * 100) / 100;
        const sameState = hasSameGstState(branch, agency);
        let subTotalAmount = 0;
        let totalCGSTAmount = 0;
        let totalSGSTAmount = 0;
        let totalIGSTAmount = 0;
        let totalGSTAmount = 0;
        const used = new Set<string>();
        const processedItems = [];
        const requested = payload.items?.length
            ? payload.items
            : order.items.map(row => ({ purchaseOrderItemId: row.id }));

        for (const [index, item] of requested.entries()) {
            const namedAsset = "assetName" in item ? item.assetName : undefined;
            const source = order.items.find(row =>
                (item.purchaseOrderItemId && row.id === item.purchaseOrderItemId) ||
                (namedAsset && row.assetName?.toLowerCase() === namedAsset.trim().toLowerCase())
            );
            if (!source?.assetName || !source.ledgerId) {
                throw new ApiError(`Asset on line ${index + 1} is not on this purchase order`, 400);
            }
            if (used.has(source.id)) {
                throw new ApiError(`Asset ${source.assetName} is repeated`, 400);
            }
            used.add(source.id);

            const quantity = Number(source.quantity);
            const purchasePrice = Number(source.purchasePrice);
            const gstPercent = Number(source.gstPercent || 0);
            if (quantity <= 0) throw new ApiError(`Invalid quantity for ${source.assetName}`, 400);
            if (purchasePrice < 0) throw new ApiError(`Invalid price for ${source.assetName}`, 400);
            if (!Number.isFinite(gstPercent) || gstPercent < 0) {
                throw new ApiError(`Invalid GST percent for ${source.assetName}`, 400);
            }

            const taxableAmount = money(quantity * purchasePrice);
            const cgstAmount = sameState ? money((taxableAmount * gstPercent) / 200) : 0;
            const sgstAmount = sameState ? money((taxableAmount * gstPercent) / 200) : 0;
            const igstAmount = sameState ? 0 : money((taxableAmount * gstPercent) / 100);
            const gstAmount = money(cgstAmount + sgstAmount + igstAmount);
            const totalAmount = money(taxableAmount + gstAmount);

            subTotalAmount = money(subTotalAmount + taxableAmount);
            totalCGSTAmount = money(totalCGSTAmount + cgstAmount);
            totalSGSTAmount = money(totalSGSTAmount + sgstAmount);
            totalIGSTAmount = money(totalIGSTAmount + igstAmount);
            totalGSTAmount = money(totalGSTAmount + gstAmount);

            processedItems.push({
                assetName: source.assetName,
                ledgerId: source.ledgerId,
                batchNo: "ASSET",
                quantity,
                unit: source.unit === ProductUnit.KG || source.unit === ProductUnit.LTR || source.unit === ProductUnit.NOS
                    ? source.unit
                    : ProductUnit.NOS,
                purchasePrice: money(purchasePrice),
                taxableAmount,
                gstPercent,
                gstAmount,
                totalAmount
            });
        }

        const roundOffAmount = payload.roundOffAmount ?? 0;
        const grandTotal = money(subTotalAmount + totalGSTAmount + roundOffAmount);
        const tds = await this.resolveAssetPurchaseTds(payload, subTotalAmount, "TDS");
        const tcs = await this.resolveAssetPurchaseTds(payload, subTotalAmount, "TCS");
        const isRcm =
            payload.isRcm === true ||
            payload.isRcm === "true" ||
            payload.isRcm === 1 ||
            payload.isRcm === "1";

        const purchase = await prisma.purchase.create({
            data: {
                purchaseOrderId: order.id,
                applyAdvance: TransactionService.readApplyAdvance(payload.applyAdvance),
                agencyId: payload.agencyId,
                branchId: payload.branchId,
                invoiceNo: normalizedInvoiceNo,
                invoiceDate: payload.invoiceDate ? new Date(payload.invoiceDate) : new Date(),
                supplierInvoiceDate: payload.supplierInvoiceDate
                    ? new Date(payload.supplierInvoiceDate)
                    : undefined,
                voucherType: VoucherType.PURCHASE,
                isRcm,
                otherReference: payload.otherReference,
                subtotalAmount: subTotalAmount,
                totalCGSTAmount,
                totalSGSTAmount,
                totalIGSTAmount,
                totalGSTAmount,
                roundOffAmount,
                grandTotal,
                isTdsApplicable: tds.applicable,
                tdsPercent: tds.applicable ? tds.percent : null,
                tdsAmount: tds.applicable ? tds.amount : null,
                tdsCategoryId: tds.applicable ? tds.categoryId : null,
                isTcsApplicable: tcs.applicable,
                tcsPercent: tcs.applicable ? tcs.percent : null,
                tcsAmount: tcs.applicable ? tcs.amount : null,
                tcsCategoryId: tcs.applicable ? tcs.categoryId : null,
                remarks: payload.remarks?.trim() || null,
                path: payload.path,
                createdById: actor.id,
                items: { create: processedItems }
            },
            include: {
                items: {
                    include: {
                        ledger: true
                    }
                },
                agency: true,
                branch: true,
                purchaseOrder: {
                    include: {
                        items: true
                    }
                }
            }
        });

        await this.createTaxCompanionJournals(actor, purchase, {
            ...payload,
            isTdsApplicable: tds.applicable,
            tdsAmount: tds.amount,
            tdsCategoryId: tds.categoryId,
            isTcsApplicable: tcs.applicable,
            tcsAmount: tcs.amount,
            tcsCategoryId: tcs.categoryId
        });
        if (isRcm) {
            await this.createRcmCompanionJournals(actor, purchase);
        }

        return purchase;
    }

    private static async resolveAssetPurchaseTds(
        payload: createPurchasePayload,
        taxableAmount: number,
        kind: "TDS" | "TCS"
    ) {
        const requested = kind === "TDS"
            ? Boolean(payload.isTdsApplicable) || Number(payload.tdsPercent) > 0 || Number(payload.tdsAmount) > 0
            : Boolean(payload.isTcsApplicable) || Number(payload.tcsPercent) > 0 || Number(payload.tcsAmount) > 0;
        if (!requested) {
            return { applicable: false, percent: null as number | null, amount: null as number | null, categoryId: null as string | null };
        }

        const percent = Number(kind === "TDS" ? payload.tdsPercent : payload.tcsPercent) || 0;
        let amount = Number(kind === "TDS" ? payload.tdsAmount : payload.tcsAmount) || 0;
        if (!(amount > 0) && percent > 0) {
            amount = Math.round(taxableAmount * percent) / 100;
        }
        let categoryId = (kind === "TDS" ? payload.tdsCategoryId : payload.tcsCategoryId) ?? null;
        if (!categoryId && amount > 0) {
            const category = await prisma.journalCategory.findFirst({
                where: {
                    isActive: true,
                    journalHeadId: { not: null },
                    OR: kind === "TDS"
                        ? [
                            { isTdsApplicable: true },
                            { name: { contains: "tds", mode: "insensitive" } }
                        ]
                        : [
                            { isTcsApplicable: true },
                            { name: { contains: "tcs", mode: "insensitive" } }
                        ]
                },
                orderBy: { name: "asc" }
            });
            categoryId = category?.id ?? null;
        }
        if (amount > 0 && !categoryId) {
            throw new ApiError(`Select a ${kind} ledger for this purchase`, 400);
        }
        return {
            applicable: amount > 0,
            percent: percent || null,
            amount: amount > 0 ? amount : null,
            categoryId
        };
    }

    static async approvePurchase(
        actor: any,
        purchaseId: string
    ){
        if(!actor?.id){
            throw new ApiError("Unauthorized", 401);
        }

        const canApprove = await RBACService.hasPermission(
            actor.id,
            "PURCHASE:APPROVE"
        );

        if(!canApprove){
            throw new ApiError("You do not have permission to approve purchase", 403);
        }

        const purchase = await prisma.purchase.findUnique({
            where: {
                id: purchaseId
            },
            include: {
                items: true
            }
        });

        if(!purchase){
            throw new ApiError("Purchase not found", 404);
        }

        if(purchase.status !== "PENDING"){
            throw new ApiError("Purchase already processed", 400);
        }
        
        /** Inventory Update */
        const approvedPurchase = await prisma.$transaction(async (tx) => {
            const lockedPurchase = await tx.purchase.findUnique({
                where: {
                    id: purchaseId
                },
                include: {
                    items: true
                }
            });
            
            const approvalResult = await tx.purchase.updateMany({
                where: {
                    id: purchaseId,
                    status: "PENDING"
                },
                data: {
                    status: "APPROVED",
                    approvedById: actor.id,
                    approvedAt: purchase.createdAt
                }
            });

            if (approvalResult.count === 0) {
                throw new ApiError(
                    "Purchase already processed",
                    409
                );
            }


            if(!lockedPurchase){
                throw new ApiError("Purchase not found after locking", 404);
            }

            const productLedgerCache = new Map<string, { id: string }>();

            // ========================================================
            // STEP 1: Update Inventory & Product Ledger
            // ========================================================
            for (const item of lockedPurchase.items) {
                if (!item.productId) continue;
                if (lockedPurchase.voucherType === VoucherType.RCM_PURCHASE) continue;

                // Add stock to inventory
                const batch = await InventoryService.addStock(tx, {
                    branchId: lockedPurchase.branchId,
                    productId: item.productId,
                    batchNo: item.batchNo,
                    quantity: Number(item.quantity),
                    unit: item.unit,
                    purchasePrice: Number(item.purchasePrice),
                    transactionDate: purchase.createdAt
                });

                // ========================================================
                // PRODUCT LEDGER: Create inventory movement entry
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

                // Create immutable ledger entry for purchase movement
                await ProductLedgerService.createPurchaseMovement(tx, {
                    productLedgerId: productLedger.id,
                    purchase: lockedPurchase,
                    purchaseItem: item,
                    batchId: batch.id,
                    batchNo: item.batchNo
                });
            }

            /**
             * Outstanding balance is calculated at runtime by getAgencyOutstanding()
             */

            // ========================================================
            // STEP 2: Update Agency Outstanding
            // ========================================================
            // A purchase creates a liability/debt that we owe to a vendor.
            // We register this by executing an atomic 'ADD' of a 'DEBIT' position.
            // ========================================================
            // STEP 3: Update Agency Outstanding (Race Safe)
            // ========================================================

            const isRcmPurchaseApproval =
                Boolean(lockedPurchase.isRcm) ||
                lockedPurchase.voucherType === VoucherType.RCM_PURCHASE;
            const invoiceTotal = isRcmPurchaseApproval
                ? Number(lockedPurchase.grandTotal) - Number(lockedPurchase.totalGSTAmount)
                : Number(lockedPurchase.grandTotal);

            let existing =
                await tx.agencyOutstanding.findUnique({
                    where: {
                        agencyId_branchId: {
                            agencyId: lockedPurchase.agencyId,
                            branchId: lockedPurchase.branchId
                        }
                    }
                });

            if (!existing) {

                try {

                    existing =
                        await tx.agencyOutstanding.create({
                            data: {
                                agencyId: lockedPurchase.agencyId,
                                branchId: lockedPurchase.branchId,
                                type: OutstandingType.DEBIT,
                                amount: invoiceTotal,
                                createdAt: lockedPurchase.createdAt
                            }
                        });

                } catch (err: any) {

                    if (err.code === "P2002") {

                        existing =
                            await tx.agencyOutstanding.findUnique({
                                where: {
                                    agencyId_branchId: {
                                        agencyId: lockedPurchase.agencyId,
                                        branchId: lockedPurchase.branchId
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
                    updatedAt: lockedPurchase.createdAt
                }
            });

            /**
             * Apply approved Advance Payments against this Purchase Order
             * so invoice outstanding = grandTotal - advances.
             */
            await TransactionService.applyOrderAdvancesToInvoice(tx, {
                purchaseId: lockedPurchase.id,
                purchaseOrderId: lockedPurchase.purchaseOrderId,
                agencyId: lockedPurchase.agencyId,
                branchId: lockedPurchase.branchId,
                invoiceTotal,
                applyAdvance: lockedPurchase.applyAdvance === true
            });

            const voucher = await LedgerService.postPurchaseApproval(tx, lockedPurchase.id);
            await this.showAssetPurchaseInJournals(tx, lockedPurchase, voucher, actor);
            if (isRcmPurchaseApproval) {
                await this.createRcmCompanionJournals(actor, lockedPurchase);
                await LedgerService.postPurchaseRcmJournals(tx, lockedPurchase, actor.id);
            }

            return lockedPurchase;
        });

        if (approvedPurchase?.invoiceNo && approvedPurchase.branchId) {
            await JournalService.approveTaxCompanionsForDocument(
                actor,
                approvedPurchase.invoiceNo,
                approvedPurchase.branchId
            );
        }

        return approvedPurchase;
    }

    private static async showAssetPurchaseInJournals(
        tx: Prisma.TransactionClient,
        purchase: {
            id: string;
            invoiceNo: string;
            branchId: string;
            agencyId: string;
            invoiceDate: Date | null;
            items: { productId: string | null; ledgerId: string | null; assetName: string | null }[];
        },
        voucher: { id: string } | null,
        actor: { id: string }
    ) {
        const assetLedgerIds = new Set(
            purchase.items
                .filter(item => item.ledgerId && !item.productId)
                .map(item => item.ledgerId as string)
        );
        if (assetLedgerIds.size === 0 || !voucher?.id) return;

        const lines = await tx.ledgerEntry.findMany({
            where: { voucherId: voucher.id },
            include: { ledger: true }
        });

        for (const line of lines) {
            const isAsset = assetLedgerIds.has(line.ledgerId) && line.entryType === "DEBIT";
            const isGst = line.ledger.category === "GST" && line.entryType === "DEBIT";
            if ((!isAsset && !isGst) || Number(line.amount) <= 0) continue;

            let head = await tx.journalHead.findFirst({
                where: { ledgerId: line.ledgerId, isActive: true }
            });
            if (!head) {
                head = await tx.journalHead.create({
                    data: {
                        name: line.ledger.name,
                        headType: JournalHeadKind.PARENT,
                        type: JournalHeadType.OUTWARD,
                        groupType: JournalGroupType.ASSET,
                        ledgerId: line.ledgerId,
                        isActive: true
                    }
                });
            }

            const remarks = isAsset
                ? `Asset ${purchase.items.find(item => item.ledgerId === line.ledgerId)?.assetName || line.ledger.name} for invoice ${purchase.invoiceNo}`
                : `GST ${line.ledger.name} for invoice ${purchase.invoiceNo}`;

            const existing = await tx.journal.findFirst({
                where: {
                    branchId: purchase.branchId,
                    journalHeadId: head.id,
                    remarks
                }
            });
            if (existing) continue;

            await tx.journal.create({
                data: {
                    branchId: purchase.branchId,
                    agencyId: purchase.agencyId,
                    journalHeadId: head.id,
                    amount: line.amount,
                    direction: JournalDirection.OUTWARD,
                    paymentMode: PaymentMode.OFFLINE,
                    remarks,
                    journalDate: purchase.invoiceDate ?? new Date(),
                    status: JournalStatus.APPROVED,
                    createdById: actor.id,
                    approvedById: actor.id,
                    approvedAt: new Date(),
                    voucherId: voucher.id
                }
            });
        }
    }

    static async rejectPurchase(
        actor: any,
        purchaseId: string,
        remarks?: string
    ) {
        if(!actor?.id){
            throw new ApiError("Unauthorized", 401);
        }

        const canReject = await RBACService.hasPermission(
            actor.id,
            "PURCHASE:APPROVE"
        );

        if(!canReject){
            throw new ApiError("You do not have permission to reject purchase", 403);
        }

        const purchase = await prisma.purchase.findUnique({
            where: {
                id: purchaseId
            }
        });

        if(!purchase){
            throw new ApiError("Purchase not found", 404);
        }

        if(purchase.status !== "PENDING"){
            throw new ApiError("Only pending purchase can be rejected", 400);
        }

        const rejected = await prisma.purchase.update({
            where: {
                id: purchaseId
            },
            data: {
                status: "REJECTED",
                approvedById: actor.id,
                approvedAt: new Date(),
                remarks
            }
        });

        const rcmRemarks = (["CGST", "SGST", "IGST"] as const).map((taxKind) =>
            LedgerService.rcmJournalRemarks(purchase.invoiceNo, taxKind)
        );
        await prisma.journal.updateMany({
            where: {
                branchId: purchase.branchId,
                status: JournalStatus.PENDING,
                remarks: { in: rcmRemarks }
            },
            data: {
                status: JournalStatus.REJECTED
            }
        });

        return rejected;
    }

    static async updatePurchase(
        actor: any,
        purchaseId: string,
        payload: Partial<createPurchasePayload>
    ) {
        if(!actor?.id){
            throw new ApiError("Unauthorized", 401);
        }

        /** Only pending purcvhase can be updated */
        const existingPurchase = await prisma.purchase.findUnique({
            where: {
                id: purchaseId
            },
            include: {
                items: true
            }
        });

        if(!existingPurchase){
            throw new ApiError("Purchase not found", 404);
        }

        if(existingPurchase.status !== "PENDING"){
            throw new ApiError("Only pending purchase can be updated", 400);
        }

        // Implementation for updating purchase
        if(payload.items && payload.items.length > 0){
            /** Validate each items */
            for(const item of payload.items){
                if(!item.productId  ||
                    !item.batchNo
                ) {
                    throw new ApiError("Missing required item fields", 400);
                }

                if(item.quantity <= 0){
                    throw new ApiError("Invalid item quantity", 400);
                }

                if(item.purchasePrice < 0){
                    throw new ApiError("Invalid item purchase price", 400);
                }

                if(!item.unit){
                    throw new ApiError("Item unit is required", 400);
                }
            }
        }

        const normalizedInvoiceNo =
            payload.invoiceNo
                ? payload.invoiceNo.trim().toUpperCase()
                : existingPurchase.invoiceNo;

        /** Update purchase */
        const updatedPurchase = await prisma.$transaction(async (tx) => {

            const agency = await tx.agency.findUnique({
                where: {
                    id: payload.agencyId ?? existingPurchase.agencyId
                }
            });

            if (!agency) {
                throw new ApiError("Agency not found", 404);
            }

            const branch = await tx.branch.findUnique({
                where: {
                    id: payload.branchId ?? existingPurchase.branchId
                }
            });

            if (!branch) {
                throw new ApiError("Branch not found", 404);
            }

            let subTotalAmount = 0;

            let totalCGSTAmount = 0;

            let totalSGSTAmount = 0;

            let totalIGSTAmount = 0;

            let totalGSTAmount = 0;

            let grandTotal = 0;

            const roundOffAmount =
                payload.roundOffAmount ?? 0;

            const itemsData = [];

            if (payload.items && payload.items.length > 0) {

                for (const item of payload.items) {

                    /**
                     * Fetch product for GST
                     */
                    const product = await tx.product.findUnique({
                        where: {
                            id: item.productId
                        }
                    });

                    if (!product) {
                        throw new ApiError(
                            `Product not found: ${item.productId}`,
                            404
                        );
                    }

                    const quantity = Number(item.quantity);
                    const purchasePrice = Number(item.purchasePrice);

                    /**
                     * Taxable Amount
                     */
                    const taxableAmount =
                        quantity * purchasePrice;

                    /**
                     * GST %
                     */
                    const gstPercent = Number(
                        product.applicableGST || 0
                    );

                    /**
                     * GST Amount
                     */
                    let cgstPercent = 0;

                    let sgstPercent = 0;

                    let igstPercent = 0;

                    if (hasSameGstState(branch, agency)) {

                        cgstPercent = gstPercent / 2;

                        sgstPercent = gstPercent / 2;

                    } else {

                        igstPercent = gstPercent;

                    }

                    const cgstAmount =
                        (taxableAmount * cgstPercent) / 100;

                    const sgstAmount =
                        (taxableAmount * sgstPercent) / 100;

                    const igstAmount =
                        (taxableAmount * igstPercent) / 100;

                    const gstAmount =
                        cgstAmount +
                        sgstAmount +
                        igstAmount;

                    /**
                     * Final Total
                     */
                    const totalAmount =
                        taxableAmount + gstAmount;

                    /**
                     * Invoice totals
                     */
                    subTotalAmount += taxableAmount;

                    totalCGSTAmount += cgstAmount;

                    totalSGSTAmount += sgstAmount;

                    totalIGSTAmount += igstAmount;

                    totalGSTAmount += gstAmount;

                    grandTotal += totalAmount;

                    itemsData.push({

                        purchaseId,

                        productId: item.productId,

                        batchNo: item.batchNo,

                        quantity: item.quantity,

                        unit: item.unit,

                        purchasePrice: item.purchasePrice,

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
                grandTotal += roundOffAmount;
            }


            // update master
            await tx.purchase.update({
                where: {
                    id: purchaseId
                },
                data: {

                    agencyId:
                        payload.agencyId,

                    branchId:
                        payload.branchId,

                    invoiceNo:
                        normalizedInvoiceNo,

                    invoiceDate:
                        payload.invoiceDate
                            ? new Date(payload.invoiceDate)
                            : undefined,

                    supplierInvoiceDate:
                        payload.supplierInvoiceDate
                            ? new Date(payload.supplierInvoiceDate)
                            : undefined,

                    voucherType:
                        payload.voucherType ??
                        existingPurchase.voucherType ??
                        VoucherType.PURCHASE,

                    otherReference:
                        payload.otherReference,

                    remarks:
                        payload.remarks !== undefined
                            ? payload.remarks.trim()
                            : undefined,

                    path:
                        payload.path !== undefined
                            ? (payload.path.trim() || null)
                            : undefined,

                    subtotalAmount:
                        subTotalAmount,

                    totalCGSTAmount,

                    totalSGSTAmount,

                    totalIGSTAmount,

                    totalGSTAmount,

                    roundOffAmount,

                    grandTotal,

                    ...(payload.applyAdvance !== undefined
                        ? { applyAdvance: TransactionService.readApplyAdvance(payload.applyAdvance) }
                        : {})

                }
            });

            if (payload.transport) {

                await tx.purchaseTransport.upsert({

                    where: {

                        purchaseId

                    },

                    create: {

                        purchaseId,

                        purchaseOrderNo:
                            payload.transport.purchaseOrderNo,

                        purchaseOrderDate:
                            payload.transport.purchaseOrderDate
                                ? new Date(payload.transport.purchaseOrderDate)
                                : undefined,

                        termsOfDelivery:
                            payload.transport.termsOfDelivery,

                        receiptNoteNo:
                            payload.transport.receiptNoteNo,

                        receiptNoteDate:
                            payload.transport.receiptNoteDate
                                ? new Date(payload.transport.receiptNoteDate)
                                : undefined,

                        lrNo:
                            payload.transport.lrNo,

                        lrDate:
                            payload.transport.lrDate
                                ? new Date(payload.transport.lrDate)
                                : undefined,

                        dispatchThrough:
                            payload.transport.dispatchThrough,

                        destination:
                            payload.transport.destination,

                        vehicleOrFlightNo:
                            payload.transport.vehicleOrFlightNo,

                        portOfLoading:
                            payload.transport.portOfLoading,

                        portOfDischarge:
                            payload.transport.portOfDischarge,

                        countryTo:
                            payload.transport.countryTo,

                        billOfEntryNo:
                            payload.transport.billOfEntryNo,

                        billOfEntryDate:
                            payload.transport.billOfEntryDate
                                ? new Date(payload.transport.billOfEntryDate)
                                : undefined,

                        portCode:
                            payload.transport.portCode

                    },

                    update: {

                        purchaseOrderNo:
                            payload.transport.purchaseOrderNo,

                        purchaseOrderDate:
                            payload.transport.purchaseOrderDate
                                ? new Date(payload.transport.purchaseOrderDate)
                                : undefined,

                        termsOfDelivery:
                            payload.transport.termsOfDelivery,

                        receiptNoteNo:
                            payload.transport.receiptNoteNo,

                        receiptNoteDate:
                            payload.transport.receiptNoteDate
                                ? new Date(payload.transport.receiptNoteDate)
                                : undefined,

                        lrNo:
                            payload.transport.lrNo,

                        lrDate:
                            payload.transport.lrDate
                                ? new Date(payload.transport.lrDate)
                                : undefined,

                        dispatchThrough:
                            payload.transport.dispatchThrough,

                        destination:
                            payload.transport.destination,

                        vehicleOrFlightNo:
                            payload.transport.vehicleOrFlightNo,

                        portOfLoading:
                            payload.transport.portOfLoading,

                        portOfDischarge:
                            payload.transport.portOfDischarge,

                        countryTo:
                            payload.transport.countryTo,

                        billOfEntryNo:
                            payload.transport.billOfEntryNo,

                        billOfEntryDate:
                            payload.transport.billOfEntryDate
                                ? new Date(payload.transport.billOfEntryDate)
                                : undefined,

                        portCode:
                            payload.transport.portCode

                    }

                });

            }

            if(payload.items){
                // delete existing items
                await tx.purchaseItem.deleteMany({
                    where: {
                        purchaseId
                    }
                });

                // create new items
                await tx.purchaseItem.createMany({
                    data: itemsData
                });
            }

            return tx.purchase.findUnique({
                where: {
                    id: purchaseId
                },
                include: {
                    transport: true,
                    agency: {
                        select: {
                            id: true,
                            name: true,
                            type: true
                        }
                    },
                    branch: {
                        select: {
                            id: true,
                            name: true,
                            code: true
                        }
                    },
                    createdBy: {
                        select: {
                            id: true,
                            name: true,
                            email: true
                        }
                    },
                    items: {
                        include: {
                            product: {
                                select: {
                                    id: true,
                                    name: true,
                                    hsnNo: true,
                                    applicableGST: true
                                }
                            },
                            batch: true
                        }
                    }
                }
            })
        });

        return updatedPurchase;
    }
}
