import { DebitCreditNoteStatus, DebitCreditNoteType, TransactionDirection, TransactionStatus, PaymentMode, PaymentType, OutstandingType, SettlementType, Prisma, SalesStatus, PurchaseStatus, Transaction, VoucherType, TransactionPaymentType, Purchase, Sale, PurchaseOrderStatus, SalesOrderStatus } from "@prisma/client";
import { ApiError } from "../../core/middleware/errorHandler";
import { assertBranchAccess, branchIdFilter, resolveRequestedBranchId } from "../../core/branchAccess.util";
import { prisma } from "../../config/db";
import { randomUUID } from "crypto";
import { RBACService } from "../rbac/rbac.service";
import { LedgerService } from "../accounting/ledger/ledger.service";
import { parseISTDateRange } from "../../core/utils/loc.utils";

type TransactionPayload = {
    branchId: string;
    bankAccountId?: string | null;
    direction: TransactionDirection;
    settlementType: SettlementType;
    suspense: boolean;
    agencyId?: string;
    thirdPartyAgencyId?: string;
    saleId?: string;
    purchaseId?: string;
    purchaseOrderId?: string;
    salesOrderId?: string;
    amount: number;
    voucherType?: VoucherType;
    type?: string;
    importKey?: string;
    debitCreditNoteId?: string;
    transactionDate?: string | Date;
    paymentMode?: PaymentMode;
    paymentType?: TransactionPaymentType;
    paymentThrough?: PaymentType;
    transactionRefNo?: string;
    referenceNo?: string;
    remarks?: string;
}

type AdvanceTransactionPayload = {
    branchId: string;
    bankAccountId?: string;
    direction: TransactionDirection;
    /**
     * Advance settlement: Direct = LUMPSUM, Third Party = THIRD_PARTY
     */
    settlementType: SettlementType;
    agencyId: string;
    thirdPartyAgencyId?: string;
    purchaseOrderId?: string;
    salesOrderId?: string;
    amount: number;
    paymentMode?: PaymentMode;
    paymentThrough: PaymentType;
    transactionRefNo?: string;
    referenceNo?: string;
    remarks?: string;
    transactionDate?: string | Date;
}

type TransactionOperationOptions = {
    allowImportOverSettlement?: boolean;
    allowImportPartialSettlement?: boolean;
    allowImportRejectedInvoice?: boolean;
    allowImportedPurchaseNote?: boolean;
};

type FIFOAllocation = {
    invoiceId: string;
    invoiceNo: string;
    sourceType: "SALE" | "PURCHASE";

    total: number;

    outstanding: number;

    allocatedAmount: number;

    remainingOutstanding: number;

    fullySettled: boolean;

    partiallySettled: boolean;
}

type InvoicePreview = {
    invoiceId: string;
    invoiceNo: string;

    invoiceType: "SALE" | "PURCHASE";

    invoiceDate: Date;

    fifoOrder: number;

    totalAmount: number;

    outstandingAmount: number;

    payingAmount: number;

    remainingOutstanding: number;

    settlementStatus:
        | "FULLY_SETTLED"
        | "PARTIALLY_SETTLED";

    invoice: any;
};

type AgencyFIFOPreview = {
    agency: {
        id: string;
        name: string;
    };

    requestedAmount: number;

    allocatedAmount: number;

    unallocatedAmount: number;

    canProceed: boolean;

    invoices: InvoicePreview[];
};

/** Same rule as isAdvanceTransaction in the frontend. */
export type TransactionListQuery = {
    page?: number;
    limit?: number;
    branchId?: string;
    agencyId?: string;
    status?: TransactionStatus;
    direction?: TransactionDirection;
    settlementType?: SettlementType;
    search?: string;
    export?: boolean;
    suspenseAccount?: boolean;
    paymentMode?: string;
    fromDate?: string;
    toDate?: string;
};

export const ADVANCE_ENTRIES: Prisma.TransactionWhereInput = {
    OR: [
        { advanceRefNo: { not: null } },
        { purchaseOrderId: { not: null } },
        { salesOrderId: { not: null } },
        { transactionNo: { startsWith: "APAY-" } },
        { transactionNo: { startsWith: "ARCPT-" } },
    ],
};

export class TransactionService {
    static async getRevenueTransactions(
        actor: any,
        query?: { page?: number; limit?: number; branchId?: string; fromDate?: string; toDate?: string; search?: string; export?: boolean }
    ) {
        if (!actor?.id) throw new ApiError("Unauthorized", 401);
        const page = Math.max(1, query?.page || 1);
        const limit = Math.min(200, Math.max(1, query?.limit || 10));
        const range = parseISTDateRange(query?.fromDate, query?.toDate);
        const where: Prisma.TransactionWhereInput = {
            status: TransactionStatus.APPROVED,
            direction: TransactionDirection.INWARD,
            ...branchIdFilter(actor, query?.branchId),
            ...(range.fromDate || range.toDate ? { transactionDate: {
                ...(range.fromDate ? { gte: range.fromDate } : {}),
                ...(range.toDate ? { lte: range.toDate } : {})
            } } : {})
        };
        const search = query?.search?.trim();
        if (search) {
            where.OR = [
                { transactionNo: { contains: search, mode: "insensitive" } },
                { transactionRefNo: { contains: search, mode: "insensitive" } },
                { advanceRefNo: { contains: search, mode: "insensitive" } },
                { referenceNo: { contains: search, mode: "insensitive" } },
                { remarks: { contains: search, mode: "insensitive" } },
                { agency: { name: { contains: search, mode: "insensitive" } } },
                { thirdPartyAgency: { name: { contains: search, mode: "insensitive" } } },
                { branch: { name: { contains: search, mode: "insensitive" } } },
                { sale: { invoiceNo: { contains: search, mode: "insensitive" } } },
                { purchase: { invoiceNo: { contains: search, mode: "insensitive" } } }
            ];
        }
        const [rows, total, paymentGroups] = await Promise.all([
            prisma.transaction.findMany({
                where,
                select: {
                    id: true,
                    transactionNo: true,
                    advanceRefNo: true,
                    status: true,
                    direction: true,
                    settlementType: true,
                    suspenseAccount: true,
                    amount: true,
                    transactionDate: true,
                    paymentMode: true,
                    paymentThrough: true,
                    transactionRefNo: true,
                    referenceNo: true,
                    remarks: true,
                    createdAt: true,
                    branch: { select: { id: true, name: true, code: true } },
                    agency: { select: { id: true, name: true } },
                    thirdPartyAgency: { select: { id: true, name: true } },
                    sale: { select: { id: true, invoiceNo: true, invoiceDate: true } },
                    purchase: { select: { id: true, invoiceNo: true, invoiceDate: true } },
                    salesOrder: { select: { id: true, soNo: true, soDate: true } },
                    purchaseOrder: { select: { id: true, poNo: true, poDate: true } },
                    allocations: {
                        select: {
                            id: true,
                            sourceType: true,
                            allocatedAmount: true,
                            sale: { select: { id: true, invoiceNo: true, invoiceDate: true } },
                            purchase: { select: { id: true, invoiceNo: true, invoiceDate: true } }
                        }
                    },
                    createdBy: { select: { id: true, name: true } }
                },
                orderBy: [{ transactionDate: "desc" }, { id: "desc" }],
                ...(query?.export ? {} : { skip: (page - 1) * limit, take: limit })
            }),
            prisma.transaction.count({ where }),
            prisma.transaction.groupBy({
                by: ["paymentThrough"],
                where,
                _sum: { amount: true },
                _count: { _all: true }
            })
        ]);
        const paymentBreakdown = paymentGroups.map(group => ({
            paymentThrough: group.paymentThrough || "UNSPECIFIED",
            transactionCount: group._count._all,
            amount: Number(group._sum.amount || 0)
        }));
        return {
            data: rows,
            summary: {
                totalTransactions: total,
                totalAmount: paymentBreakdown.reduce((sum, row) => sum + row.amount, 0),
                paymentBreakdown
            },
            meta: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
                hasNextPage: page * limit < total,
                hasPreviousPage: page > 1
            }
        };
    }

    private static adjustedSaleTotal(sale: any) {
        const debitNotes = (sale.debitCreditNotes || [])
            .filter((note: any) => note.type === DebitCreditNoteType.DEBIT_NOTE)
            .reduce((sum: number, note: any) => sum + Number(note.totalAmount), 0);

        const creditNotes = (sale.debitCreditNotes || [])
            .filter((note: any) => note.type === DebitCreditNoteType.CREDIT_NOTE)
            .reduce((sum: number, note: any) => sum + Number(note.totalAmount), 0);

        return this.saleBillValue(sale) + debitNotes - creditNotes;
    }

    /**
     * What the vendor bills. Under reverse charge the buyer pays the GST to the
     * government, so it is not part of the vendor's bill.
     */
    static purchaseBillValue(purchase: Pick<Purchase, "grandTotal" | "totalGSTAmount" | "isRcm" | "voucherType">) {
        const isRcm = purchase.isRcm || purchase.voucherType === VoucherType.RCM_PURCHASE;
        return this.money(Number(purchase.grandTotal) - (isRcm ? Number(purchase.totalGSTAmount) : 0));
    }

    /** What the customer owes. Under reverse charge the GST is not part of it. */
    static saleBillValue(sale: Pick<Sale, "grandTotal" | "totalGSTAmount" | "isRcm">) {
        return this.money(Number(sale.grandTotal) - (sale.isRcm ? Number(sale.totalGSTAmount) : 0));
    }

    private static async generateTransactionNo(branchId: string) {
        const branch = await prisma.branch.findUnique({
            where: { id: branchId },
            select: { code: true }
        });

        if (!branch) {
            throw new ApiError("Invalid BranchId in generateTransactionNo", 404);
        }

        const unique = randomUUID()
            .replace(/-/g, "")
            .substring(0, 8)
            .toUpperCase();

        return `TRX-${unique}`;
    }

    /**
     * Sequential advance reference numbers:
     * ARCPT-2026-000001 / APAY-2026-000001
     */
    private static async generateAdvanceTransactionNo(
        tx: Prisma.TransactionClient,
        direction: TransactionDirection
    ) {
        const year = new Date().getFullYear();
        const prefix =
            direction === TransactionDirection.INWARD
                ? `ARCPT-${year}-`
                : `APAY-${year}-`;

        const latest = await tx.transaction.findFirst({
            where: {
                transactionNo: {
                    startsWith: prefix
                }
            },
            select: {
                transactionNo: true
            },
            orderBy: {
                transactionNo: "desc"
            }
        });

        let sequence = 1;

        if (latest) {
            const last = Number(latest.transactionNo.split("-").pop());
            if (Number.isFinite(last)) {
                sequence = last + 1;
            }
        }

        return `${prefix}${String(sequence).padStart(6, "0")}`;
    }

    /**
     * Advance Payment: ADV-P-98233W
     * Advance Receipt: ADV-R-23432G
     */
    private static async generateAdvanceRefNo(
        tx: Prisma.TransactionClient,
        direction: TransactionDirection
    ) {
        const prefix =
            direction === TransactionDirection.INWARD
                ? "ADV-R-"
                : "ADV-P-";

        for (let attempt = 0; attempt < 8; attempt++) {
            const digits = String(Math.floor(Math.random() * 100000)).padStart(5, "0");
            const letter = String.fromCharCode(65 + Math.floor(Math.random() * 26));
            const advanceRefNo = `${prefix}${digits}${letter}`;
            const existing = await tx.transaction.findFirst({
                where: { advanceRefNo },
                select: { id: true }
            });
            if (!existing) return advanceRefNo;
        }

        throw new ApiError("Could not generate an advance reference number", 500);
    }

    private static advanceRemarks(advanceRefNo: string, direction: TransactionDirection) {
        const kind =
            direction === TransactionDirection.INWARD
                ? "Receipt"
                : "Payment";
        return `${kind} against reference no. ${advanceRefNo}`;
    }

    private static isAdvanceTransaction(
        transaction: Pick<Transaction, "purchaseOrderId" | "salesOrderId" | "advanceRefNo">
    ) {
        return Boolean(
            transaction.purchaseOrderId ||
            transaction.salesOrderId ||
            transaction.advanceRefNo
        );
    }

    private static money(value: unknown) {
        return Math.round(Number(value || 0) * 100) / 100;
    }

    static readApplyAdvance(value: unknown) {
        return value === true || value === "true" || value === 1 || value === "1";
    }

    private static async getSettings() {
        let setting = await prisma.setting.findFirst();
        if (!setting) {
            setting = await prisma.setting.create({
                data: {}
            });
        }
        return setting;
    }

    private static getSaleSettlementTotal(
        sale: any
    ) {

        const debitNotes =
            (sale.debitCreditNotes ?? [])
                .filter(
                    (note: any) =>
                        note.type ===
                        DebitCreditNoteType.DEBIT_NOTE
                )
                .reduce(
                    (sum: number, note: any) =>
                        sum +
                        Number(note.totalAmount),
                    0
                );

        const creditNotes =
            (sale.debitCreditNotes ?? [])
                .filter(
                    (note: any) =>
                        note.type ===
                        DebitCreditNoteType.CREDIT_NOTE
                )
                .reduce(
                    (sum: number, note: any) =>
                        sum +
                        Number(note.totalAmount),
                    0
                );

        return (
            this.saleBillValue(sale) +
            debitNotes -
            creditNotes
        );
    }


    private static getPurchaseSettlementTotal(
        purchase: any
    ) {

        const debitNotes =
            (purchase.debitCreditNotes ?? [])
                .filter(
                    (note: any) =>
                        note.type ===
                        DebitCreditNoteType.DEBIT_NOTE &&
                        !note.transaction
                )
                .reduce(
                    (sum: number, note: any) =>
                        sum +
                        Number(note.totalAmount),
                    0
                );

        const creditNotes =
            (purchase.debitCreditNotes ?? [])
                .filter(
                    (note: any) =>
                        note.type ===
                        DebitCreditNoteType.CREDIT_NOTE &&
                        !note.transaction
                )
                .reduce(
                    (sum: number, note: any) =>
                        sum +
                        Number(note.totalAmount),
                    0
                );

        return (
            this.purchaseBillValue(purchase) -
            debitNotes +
            creditNotes
        );
    }

    private static async getInvoiceOutstanding(
        tx: Prisma.TransactionClient,
        payload: Pick<
            TransactionPayload,
            "direction" | "saleId" | "purchaseId"
        >
    ) {
        if(payload.direction === TransactionDirection.INWARD) {
            const sale = await tx.sale.findUnique({
                where: {
                    id: payload.saleId
                },
                include: {
                    allocations:
                        true,

                    debitCreditNotes: {
                        where: {
                            status:
                                DebitCreditNoteStatus.APPROVED
                        },
                        include: {
                            transaction: {
                                select: { id: true }
                            }
                        }
                    }
                },
            });

            if(!sale) {
                throw new ApiError("Invalid Sale ID", 400);
            }

            const allocated = sale.allocations.reduce(
                (sum, a) => 
                    sum + Number(a.allocatedAmount),
                0
            );

            const settlementTotal =
                this.getSaleSettlementTotal(
                    sale
                );

            return {
                type:
                    "SALE",

                id:
                    sale.id,

                agencyId:
                    sale.agencyId,

                branchId:
                    sale.branchId,

                status:
                    sale.status,

                /**
                 * Original invoice amount.
                 */
                grandTotal:
                    this.saleBillValue(sale),

                /**
                 * Effective amount after approved
                 * Debit/Credit Notes.
                 */
                settlementTotal,

                allocated,

                /**
                 * Remaining settlement position.
                 *
                 * Can become negative when the invoice
                 * was already fully paid and a later
                 * Credit Note reduces the receivable.
                 */
                outstandings:
                    settlementTotal -
                    allocated
            };
        }

        const purchase =
            await tx.purchase.findUnique({

                where: {
                    id:
                        payload.purchaseId
                },

                include: {

                    allocations:
                        true,

                    debitCreditNotes: {
                        where: {
                            status:
                                DebitCreditNoteStatus.APPROVED
                        },
                        include: {
                            transaction: {
                                select: { id: true }
                            }
                        }
                    }
                }
            });

        if (!purchase) {
            throw new ApiError(
                "Purchase Invoice not found",
                400
            );
        }

        const allocated =
            purchase.allocations.reduce(
                (sum, allocation) =>
                    sum +
                    Number(
                        allocation.allocatedAmount
                    ),
                0
            );

        const settlementTotal =
            this.getPurchaseSettlementTotal(
                purchase
            );

        return {
            type:
                "PURCHASE",

            id:
                purchase.id,

            agencyId:
                purchase.agencyId,

            branchId:
                purchase.branchId,

            status:
                purchase.status,

            /**
             * ORIGINAL INVOICE.
             * Never changed.
             */
            grandTotal:
                this.purchaseBillValue(purchase),

            /**
             * Only calculated accounting/
             * settlement position.
             */
            settlementTotal,

            allocated,

            outstandings:
                settlementTotal -
                allocated
        };
            }

    private static async validateInvoiceSettlement(
        tx: Prisma.TransactionClient,
        payload: TransactionPayload,
        allowImportOverSettlement = false,
        allowImportPartialSettlement = false,
        allowImportRejectedInvoice = false
    ) {
        if(payload.thirdPartyAgencyId) {
            throw new ApiError("Third Party not allowed -- Invoice to Invoice Settlement", 400);
        }

        if(
            !payload.saleId &&
            !payload.purchaseId
        ) {
            throw new ApiError("Either SaleId or PurchaseId is required for Invoice Settlement", 400);
        }

        if(payload.saleId && payload.purchaseId) {
            throw new ApiError("Only one of SaleId or PurchaseId is allowed for Invoice Settlement", 400);
        }

        if(payload.direction ===
            TransactionDirection.INWARD &&
            !payload.saleId
        ) {
            throw new ApiError(
                "Sale Invoice is required !", 
                400
            );
        }

        if(payload.direction ===
            TransactionDirection.OUTWARD &&
            !payload.purchaseId
        ) {
            throw new ApiError(
                "Purchase Invoice is required !",
                400
            );
        }

        const invoice = await this.getInvoiceOutstanding(
            tx,
            payload
        );

        if(
            invoice.branchId !==
            payload.branchId
        ) {
            throw new ApiError(
                "Invoice belong to another branch",
                400
            )
        }

        if (
            invoice.agencyId !==
            payload.agencyId
        ) {
            throw new ApiError(
                "Invoice belong to another agency",
                400
            );
        }

        if (!allowImportOverSettlement) {
            if (
                invoice.outstandings <= 0
            ) {
                throw new ApiError(
                    "Invoice is already fully settled",
                    400
                )
            }

            if (payload.amount > invoice.outstandings) {
                throw new ApiError(
                    `Outstanding amount is ${invoice.outstandings}. Settlement amount cannot exceed it.`,
                    400
                );
            }

            if (
                !allowImportPartialSettlement &&
                invoice.outstandings !== payload.amount
            ) {
                throw new ApiError(
                    `Outstanding amount is ${invoice.outstandings}. Invoice settlement must be full.`,
                    400
                )
            }
        }

        if(
            payload.direction ===
            TransactionDirection.INWARD &&
            invoice.status !== SalesStatus.APPROVED &&
            !(allowImportRejectedInvoice && invoice.status === SalesStatus.REJECTED)
        ) {
            throw new ApiError(
                "Sale Invoice is not approved yet",
                400
            )
        }

        if (
            payload.direction ===
            TransactionDirection.OUTWARD &&
            invoice.status !== PurchaseStatus.APPROVED
        ) {
            throw new ApiError(
                "Purchase Invoice is not approved yet",
                400
            );
        }
    }

    /**
     * LUMPSUM = Direct settlement against one agency.
     * Third party is forbidden here.
     */
    private static async validateLumpsumSettlement(
        tx: Prisma.TransactionClient,
        actor: any,
        payload: TransactionPayload
    ) {
        if (!payload.agencyId) {
            throw new ApiError(
                "Primary Agency is required",
                400
            );
        }

        if (payload.thirdPartyAgencyId) {
            throw new ApiError(
                "Third Party Agency is not allowed in Lumpsum (Direct) Settlement. Use THIRD_PARTY settlement type.",
                400
            );
        }

        if (payload.saleId || payload.purchaseId) {
            throw new ApiError(
                "Invoice selection is not allowed in Lumpsum Settlement",
                400
            );
        }

        if (payload.purchaseOrderId || payload.salesOrderId) {
            throw new ApiError(
                "PO/SO advances must be created through the Advance Payment/Receipt endpoint",
                400
            );
        }

        if (payload.amount <= 0) {
            throw new ApiError(
                "Amount should be greater than zero",
                400
            );
        }

        const settings = await this.getSettings();

        if (settings.allowNegativeTransaction) {
            return;
        }

        const primaryOutstanding = await this.getAgencyOutstanding(
            actor,
            payload.agencyId,
            payload.branchId,
            tx
        );

        if (payload.direction === TransactionDirection.INWARD) {
            if (payload.amount > primaryOutstanding.amountDue) {
                throw new ApiError(
                    `Primary agency outstanding is only ${primaryOutstanding.amountDue}`,
                    400
                );
            }
        } else if (payload.amount > primaryOutstanding.amountReceivable) {
            throw new ApiError(
                `Primary Agency outstanding is only ${primaryOutstanding.amountReceivable}`,
                400
            );
        }
    }

    /**
     * THIRD_PARTY = former LUMPSUM+thirdParty behavior.
     */
    private static async validateThirdPartySettlement(
        tx: Prisma.TransactionClient,
        actor: any,
        payload: TransactionPayload
    ) {
        if (!payload.agencyId) {
            throw new ApiError(
                "Primary Agency is required",
                400
            );
        }

        if (!payload.thirdPartyAgencyId) {
            throw new ApiError(
                "Third Party Agency is required",
                400
            );
        }

        if (payload.saleId || payload.purchaseId) {
            throw new ApiError(
                "Invoice selection is not allowed in Third Party Settlement",
                400
            );
        }

        if (payload.purchaseOrderId || payload.salesOrderId) {
            throw new ApiError(
                "PO/SO advances must be created through the Advance Payment/Receipt endpoint",
                400
            );
        }

        if (payload.agencyId === payload.thirdPartyAgencyId) {
            throw new ApiError(
                "Primary and Third Party Agencies cannot be the same",
                400
            );
        }

        if (payload.amount <= 0) {
            throw new ApiError(
                "Amount should be greater than zero",
                400
            );
        }

        const settings = await this.getSettings();

        if (settings.allowNegativeTransaction) {
            return;
        }

        const primaryOutstanding = await this.getAgencyOutstanding(
            actor,
            payload.agencyId,
            payload.branchId,
            tx
        );

        const thirdPartyOutstanding = await this.getAgencyOutstanding(
            actor,
            payload.thirdPartyAgencyId,
            payload.branchId,
            tx
        );

        if (payload.direction === TransactionDirection.INWARD) {
            if (payload.amount > primaryOutstanding.amountDue) {
                throw new ApiError(
                    `Primary agency outstanding is only ${primaryOutstanding.amountDue}`,
                    400
                );
            }

            if (payload.amount > thirdPartyOutstanding.amountReceivable) {
                throw new ApiError(
                    `Third Party agency outstanding is only ${thirdPartyOutstanding.amountReceivable}`,
                    400
                );
            }
        } else {
            if (payload.amount > primaryOutstanding.amountReceivable) {
                throw new ApiError(
                    `Primary Agency outstanding is only ${primaryOutstanding.amountReceivable}`,
                    400
                );
            }

            if (payload.amount > thirdPartyOutstanding.amountDue) {
                throw new ApiError(
                    `Third Party outstanding is only ${thirdPartyOutstanding.amountDue}`,
                    400
                );
            }
        }
    }

    private static async allocateInvoice(
        tx: Prisma.TransactionClient,
        transaction: Transaction,
        allowImportOverSettlement = false,
        allowImportPartialSettlement = false
    ) {
        const invoice = await this.getInvoiceOutstanding(
            tx,
            {
                direction: transaction.direction,
                saleId: transaction.saleId,
                purchaseId: transaction.purchaseId
            }
        );

        const amount = Number(transaction.amount);
        const settlementMismatch = allowImportPartialSettlement
            ? amount > invoice.outstandings
            : invoice.outstandings !== amount;

        if (!allowImportOverSettlement && settlementMismatch) {
            throw new ApiError(
                "Invoice outstanding has changed. Please refresh.",
                409
            );
        }

        await tx.transactionAllocation.create({
            data: {
                transactionId: transaction.id,
                sourceType:
                    transaction.direction ===
                    TransactionDirection.INWARD
                    ? "SALE"
                    : "PURCHASE",

                saleId:
                    transaction.direction ===
                    TransactionDirection.INWARD
                    ? transaction.saleId
                    : undefined,

                purchaseId:
                    transaction.direction ===
                    TransactionDirection.OUTWARD
                    ? transaction.purchaseId
                    : undefined,

                allocatedAmount: transaction.amount
            }
        })
    }

    private static async settleInvToInvPayment(
        tx: Prisma.TransactionClient,
        transaction: Transaction,
        allowImportOverSettlement = false,
        allowImportPartialSettlement = false
    ) {
        const amount = Number(transaction.amount);

        await this.updatePersistentOutstanding(
            tx,
            transaction.agencyId!,
            transaction.branchId,
            amount,
            transaction.direction === TransactionDirection.INWARD
                ? OutstandingType.CREDIT
                : OutstandingType.DEBIT,
            "ADD"
        );

        await this.allocateInvoice(
            tx,
            transaction,
            allowImportOverSettlement,
            allowImportPartialSettlement
        )


    }


    private static async allocateFIFO(
        tx: Prisma.TransactionClient,
        params: {
            transactionId: string;
            agencyId: string;
            branchId: string;
            direction: TransactionDirection;
            amount: number;
        }
    ) {

        let remaining = params.amount;

        if (params.direction === TransactionDirection.INWARD) {

            const sales = await tx.sale.findMany({
                where: {
                    agencyId: params.agencyId,
                    branchId: params.branchId,
                    status: SalesStatus.APPROVED
                },
                include: {
                    allocations: true,
                    debitCreditNotes: {
                        where: {
                            status: DebitCreditNoteStatus.APPROVED
                        }
                    }
                },
                orderBy: {
                    createdAt: "asc"
                }
            });

            for (const sale of sales) {

                if (remaining <= 0)
                    break;

                const allocated =
                    sale.allocations.reduce(
                        (sum, a) =>
                            sum + Number(a.allocatedAmount),
                        0
                    );

                const outstanding =
                    this.adjustedSaleTotal(sale) -
                    allocated;

                if (outstanding <= 0)
                    continue;

                const allocation =
                    Math.min(
                        outstanding,
                        remaining
                    );

                await tx.transactionAllocation.create({
                    data: {
                        transactionId: params.transactionId,
                        saleId: sale.id,
                        sourceType: "SALE",
                        allocatedAmount: allocation
                    }
                });

                remaining -= allocation;
            }

        } else {

            const purchases = await tx.purchase.findMany({
                where: {
                    agencyId: params.agencyId,
                    branchId: params.branchId,
                    status: PurchaseStatus.APPROVED
                },
                include: {
                    allocations: true
                },
                orderBy: {
                    createdAt: "asc"
                }
            });

            for (const purchase of purchases) {

                if (remaining <= 0)
                    break;

                const allocated =
                    purchase.allocations.reduce(
                        (sum, a) =>
                            sum + Number(a.allocatedAmount),
                        0
                    );

                const outstanding =
                    this.purchaseBillValue(purchase) -
                    allocated;

                if (outstanding <= 0)
                    continue;

                const allocation =
                    Math.min(
                        outstanding,
                        remaining
                    );

                await tx.transactionAllocation.create({
                    data: {
                        transactionId: params.transactionId,
                        purchaseId: purchase.id,
                        sourceType: "PURCHASE",
                        allocatedAmount: allocation
                    }
                });

                remaining -= allocation;
            }
        }

        if (remaining > 0) {
            throw new ApiError(
                "Outstanding changed while allocating invoices.",
                409
            );
        }
    }

    /**
     * Direct LUMPSUM settlement — primary agency only.
     */
    private static async settleLumpsumPayment(
        tx: Prisma.TransactionClient,
        transaction: Transaction
    ) {
        const amount = Number(transaction.amount);

        if (transaction.thirdPartyAgencyId) {
            throw new ApiError(
                "Third Party Agency is not allowed in Lumpsum (Direct) Settlement",
                400
            );
        }

        if (!transaction.agencyId) {
            throw new ApiError(
                "Primary Agency is required for Lumpsum Settlement",
                400
            );
        }

        await this.updatePersistentOutstanding(
            tx,
            transaction.agencyId,
            transaction.branchId,
            amount,
            transaction.direction === TransactionDirection.INWARD
                ? OutstandingType.CREDIT
                : OutstandingType.DEBIT,
            "ADD"
        );

        await this.allocateFIFO(tx, {
            transactionId: transaction.id,
            agencyId: transaction.agencyId,
            branchId: transaction.branchId,
            direction: transaction.direction,
            amount
        });
    }

    /**
     * THIRD_PARTY settlement — former LUMPSUM+thirdParty behavior.
     */
    private static async settleThirdPartyPayment(
        tx: Prisma.TransactionClient,
        transaction: Transaction
    ) {
        const amount = Number(transaction.amount);

        if (!transaction.thirdPartyAgencyId) {
            throw new ApiError(
                "Third Party Agency is required for Third Party Settlement",
                400
            );
        }

        if (transaction.direction === TransactionDirection.INWARD) {
            await this.updatePersistentOutstanding(
                tx,
                transaction.agencyId!,
                transaction.branchId,
                amount,
                OutstandingType.CREDIT,
                "ADD"
            );

            await this.updatePersistentOutstanding(
                tx,
                transaction.thirdPartyAgencyId,
                transaction.branchId,
                amount,
                OutstandingType.DEBIT,
                "ADD"
            );

            await this.allocateFIFO(tx, {
                transactionId: transaction.id,
                agencyId: transaction.agencyId!,
                branchId: transaction.branchId,
                direction: TransactionDirection.INWARD,
                amount
            });

            await this.allocateFIFO(tx, {
                transactionId: transaction.id,
                agencyId: transaction.thirdPartyAgencyId,
                branchId: transaction.branchId,
                direction: TransactionDirection.OUTWARD,
                amount
            });
        } else {
            await this.updatePersistentOutstanding(
                tx,
                transaction.agencyId!,
                transaction.branchId,
                amount,
                OutstandingType.DEBIT,
                "ADD"
            );

            await this.updatePersistentOutstanding(
                tx,
                transaction.thirdPartyAgencyId,
                transaction.branchId,
                amount,
                OutstandingType.CREDIT,
                "ADD"
            );

            await this.allocateFIFO(tx, {
                transactionId: transaction.id,
                agencyId: transaction.agencyId!,
                branchId: transaction.branchId,
                direction: TransactionDirection.OUTWARD,
                amount
            });

            await this.allocateFIFO(tx, {
                transactionId: transaction.id,
                agencyId: transaction.thirdPartyAgencyId,
                branchId: transaction.branchId,
                direction: TransactionDirection.INWARD,
                amount
            });
        }
    }

    /**
     * Advance against PO/SO — update outstanding, no invoice allocations yet.
     */
    private static async settleAdvancePayment(
        tx: Prisma.TransactionClient,
        transaction: Transaction
    ) {
        const amount = Number(transaction.amount);

        if (!transaction.agencyId) {
            throw new ApiError(
                "Agency is required for Advance settlement",
                400
            );
        }

        if (transaction.settlementType === SettlementType.THIRD_PARTY) {
            if (!transaction.thirdPartyAgencyId) {
                throw new ApiError(
                    "Third Party Agency is required for Third Party Advance",
                    400
                );
            }

            if (transaction.direction === TransactionDirection.INWARD) {
                await this.updatePersistentOutstanding(
                    tx,
                    transaction.agencyId,
                    transaction.branchId,
                    amount,
                    OutstandingType.CREDIT,
                    "ADD"
                );

                await this.updatePersistentOutstanding(
                    tx,
                    transaction.thirdPartyAgencyId,
                    transaction.branchId,
                    amount,
                    OutstandingType.DEBIT,
                    "ADD"
                );
            } else {
                await this.updatePersistentOutstanding(
                    tx,
                    transaction.agencyId,
                    transaction.branchId,
                    amount,
                    OutstandingType.DEBIT,
                    "ADD"
                );

                await this.updatePersistentOutstanding(
                    tx,
                    transaction.thirdPartyAgencyId,
                    transaction.branchId,
                    amount,
                    OutstandingType.CREDIT,
                    "ADD"
                );
            }

            return;
        }

        await this.updatePersistentOutstanding(
            tx,
            transaction.agencyId,
            transaction.branchId,
            amount,
            transaction.direction === TransactionDirection.INWARD
                ? OutstandingType.CREDIT
                : OutstandingType.DEBIT,
            "ADD"
        );
    }

    private static async calculateFIFOAllocation(
        tx: Prisma.TransactionClient,
        params: {
            primaryAgencyId: string;
            thirdPartyAgencyId: string;
            branchId: string;
            direction: TransactionDirection;
            amount: number;
        }
    ) {

        const buildInvoices = async (
            agencyId: string,
            direction: TransactionDirection
        ): Promise<AgencyFIFOPreview> => {

            let remaining = params.amount;

            const invoices: InvoicePreview[] = [];

            const agency = await tx.agency.findUnique({
                where: {
                    id: agencyId
                },
                select: {
                    id: true,
                    name: true,
                }
            });

            if (!agency) {
                throw new ApiError(
                    "Agency not found",
                    404
                );
            }

            if (direction === TransactionDirection.INWARD) {

                const sales = await tx.sale.findMany({
                    where: {
                        agencyId,
                        branchId: params.branchId,
                        status: SalesStatus.APPROVED
                    },
                    include: {
                        allocations: true,
                        debitCreditNotes: {
                            where: {
                                status: DebitCreditNoteStatus.APPROVED
                            }
                        },
                        items: {
                            include: {
                                product: true,
                                batch: true
                            }
                        }
                    },
                    orderBy: [
                        {
                            createdAt: "asc"
                        }
                    ]
                });

                let fifo = 1;

                for (const sale of sales) {

                    if (remaining <= 0)
                        break;

                    const alreadyAllocated =
                        sale.allocations.reduce(
                            (sum, a) => sum + Number(a.allocatedAmount),
                            0
                        );

                    const outstanding =
                        this.adjustedSaleTotal(sale) -
                        alreadyAllocated;

                    if (outstanding <= 0)
                        continue;

                    const paying =
                        Math.min(outstanding, remaining);

                    invoices.push({

                        invoiceId: sale.id,

                        invoiceNo: sale.invoiceNo,

                        invoiceType: "SALE",

                        invoiceDate: sale.invoiceDate,

                        fifoOrder: fifo++,

                        totalAmount: this.adjustedSaleTotal(sale),

                        outstandingAmount: outstanding,

                        payingAmount: paying,

                        remainingOutstanding:
                            outstanding - paying,

                        settlementStatus:
                            paying === outstanding
                                ? "FULLY_SETTLED"
                                : "PARTIALLY_SETTLED",

                        invoice: sale

                    });

                    remaining -= paying;
                }

            } else {

                const purchases = await tx.purchase.findMany({
                    where: {
                        agencyId,
                        branchId: params.branchId,
                        status: PurchaseStatus.APPROVED
                    },
                    include: {
                        allocations: true,
                        items: {
                            include: {
                                product: true,
                                batch: true
                            }
                        }
                    },
                    orderBy: [
                        {
                            createdAt: "asc"
                        }
                    ]
                });

                let fifo = 1;

                for (const purchase of purchases) {

                    if (remaining <= 0)
                        break;

                    const alreadyAllocated =
                        purchase.allocations.reduce(
                            (sum, a) => sum + Number(a.allocatedAmount),
                            0
                        );

                    const outstanding =
                        this.purchaseBillValue(purchase) -
                        alreadyAllocated;

                    if (outstanding <= 0)
                        continue;

                    const paying =
                        Math.min(outstanding, remaining);

                    invoices.push({

                        invoiceId: purchase.id,

                        invoiceNo: purchase.invoiceNo,

                        invoiceType: "PURCHASE",

                        invoiceDate: purchase.createdAt,

                        fifoOrder: fifo++,

                        totalAmount: this.purchaseBillValue(purchase),

                        outstandingAmount: outstanding,

                        payingAmount: paying,

                        remainingOutstanding:
                            outstanding - paying,

                        settlementStatus:
                            paying === outstanding
                                ? "FULLY_SETTLED"
                                : "PARTIALLY_SETTLED",

                        invoice: purchase

                    });

                    remaining -= paying;
                }

            }

            return {

                agency,

                requestedAmount:
                    params.amount,

                allocatedAmount:
                    params.amount -
                    remaining,

                unallocatedAmount:
                    remaining,

                canProceed:
                    remaining === 0,

                invoices

            };
        };

        let primaryAgency: AgencyFIFOPreview;
        let thirdPartyAgency: AgencyFIFOPreview;

        if (params.direction === TransactionDirection.INWARD) {
            primaryAgency = await buildInvoices(
                params.primaryAgencyId,
                TransactionDirection.INWARD
            );

            thirdPartyAgency = await buildInvoices(
                params.thirdPartyAgencyId,
                TransactionDirection.OUTWARD
            );

        } else {
            primaryAgency = await buildInvoices(
                params.primaryAgencyId,
                TransactionDirection.OUTWARD
            );

            thirdPartyAgency = await buildInvoices(
                params.thirdPartyAgencyId,
                TransactionDirection.INWARD
            );
        }

        const canProceed =
            primaryAgency.canProceed &&
            thirdPartyAgency.canProceed;

        return {

            settlementType: SettlementType.THIRD_PARTY,

            direction: params.direction,

            requestedAmount: params.amount,

            canProceed,

            reason:
                !primaryAgency.canProceed
                    ? `Primary agency has ₹${primaryAgency.unallocatedAmount} insufficient outstanding`
                    : !thirdPartyAgency.canProceed
                    ? `Third party agency has ₹${thirdPartyAgency.unallocatedAmount} insufficient outstanding`
                    : null,

            primaryAgency,

            thirdPartyAgency

        };
    }

    private static paymentNeedsBankAccount(paymentThrough?: PaymentType | null) {
        return Boolean(paymentThrough && paymentThrough !== PaymentType.CASH);
    }

    private static validatePaymentDetails(
        paymentThrough: PaymentType,
        transactionRefNo?: string,
        referenceNo?: string
    ) {
        const onlineTypes: PaymentType[] = [
            PaymentType.NEFT,
            PaymentType.RTGS,
            PaymentType.UPI,
            PaymentType.BANK_DEPOSIT
        ];

        const offlineRefTypes: PaymentType[] = [
            PaymentType.CHEQUE,
            PaymentType.DD
        ];

        if (onlineTypes.includes(paymentThrough)) {

            if (!transactionRefNo?.trim()) {
                throw new ApiError(
                    `${paymentThrough} requires Transaction Reference Number`,
                    400
                );
            }

            if (referenceNo) {
                throw new ApiError(
                    `${paymentThrough} should not contain Reference Number`,
                    400
                );
            }
        }

        if (offlineRefTypes.includes(paymentThrough)) {

            if (!referenceNo?.trim()) {
                throw new ApiError(
                    `${paymentThrough} requires Reference Number`,
                    400
                );
            }

            if (transactionRefNo) {
                throw new ApiError(
                    `${paymentThrough} should not contain Transaction Reference Number`,
                    400
                );
            }
        }

        if (paymentThrough === PaymentType.CASH) {

            if (referenceNo || transactionRefNo) {

                throw new ApiError(
                    "Cash payment should not contain any reference",
                    400
                );
            }

        }

    }

    static async createTransaction(
        actor: any,
        payload: TransactionPayload,
        options: TransactionOperationOptions = {}
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        if (!payload.direction || (payload.direction !== TransactionDirection.INWARD && payload.direction !== TransactionDirection.OUTWARD)) {
            throw new ApiError("Transaction direction is required", 400);
        }

        if (!payload.branchId) {
            throw new ApiError("Branch ID is required", 400);
        }

        let bankAccount = null;

        if (
            this.paymentNeedsBankAccount(payload.paymentThrough) &&
            !payload.bankAccountId &&
            !payload.importKey
        ) {
            throw new ApiError(
                "Select a bank account for online, RTGS, cheque, and other bank payments",
                400
            );
        }

        if (payload.bankAccountId) {

            bankAccount =
                await prisma.bankAccount.findFirst({

                    where: {

                        id: payload.bankAccountId,

                        branchId: payload.branchId,

                        isActive: true

                    }

                });

            if (!bankAccount) {

                throw new ApiError(

                    "Invalid Bank Account for selected branch",

                    400

                );

            }

        }

        assertBranchAccess(actor, payload.branchId, "Cannot create transaction for another branch");

        if (!payload.suspense && !payload.agencyId) {
            throw new ApiError("Agency ID is required for non-suspense transactions", 400);
        }
        
        if (payload.amount <= 0) {
            throw new ApiError("Transaction amount must be greater than zero", 400);
        }

        if(!payload.paymentThrough) {
            throw new ApiError("Payment Through is required", 400);
        }

        if (payload.importKey) {
            const existing = await prisma.transaction.findUnique({
                where: { importKey: payload.importKey }
            });

            if (existing) return existing;
        }

        if (payload.debitCreditNoteId) {
            if (!options.allowImportedPurchaseNote) {
                throw new ApiError("Imported purchase-note transaction is not allowed", 400);
            }

            const note = await prisma.debitCreditNote.findUnique({
                where: { id: payload.debitCreditNoteId }
            });

            if (
                !note ||
                note.branchId !== payload.branchId ||
                note.agencyId !== payload.agencyId ||
                note.purchaseId !== payload.purchaseId
            ) {
                throw new ApiError("Invalid Debit/Credit Note transaction context", 400);
            }
        }

        const transactionNo = await this.generateTransactionNo(payload.branchId);

        /** Settlement Validation */
        if(!payload.suspense && !payload.debitCreditNoteId) {
            await prisma.$transaction(async (tx) => {
                switch (payload.settlementType) {
                    case SettlementType.INVOICE_TO_INVOICE:
                        await this.validateInvoiceSettlement(
                            tx,
                            payload,
                            options.allowImportOverSettlement,
                            options.allowImportPartialSettlement,
                            options.allowImportRejectedInvoice
                        );
                        break;

                    case SettlementType.LUMPSUM:
                        await this.validateLumpsumSettlement(
                            tx,
                            actor,
                            payload
                        );
                        break;
                    case SettlementType.THIRD_PARTY:
                        await this.validateThirdPartySettlement(
                            tx,
                            actor,
                            payload
                        );
                        break;
                    default:
                        throw new ApiError("Invalid Settlement Type", 400);
                }
            })
        }

        if (payload.purchaseOrderId || payload.salesOrderId) {
            throw new ApiError(
                "PO/SO advances must be created through POST /api/transactions/advance",
                400
            );
        }

        /**
         * Payment Instrument Validation
        */
        this.validatePaymentDetails(
            payload.paymentThrough,
            payload.transactionRefNo,
            payload.referenceNo
        );

        /**
         * Create Pending Transaction
        */
        return prisma.transaction.create({
            data: {
                transactionNo,

                status: TransactionStatus.PENDING,

                settlementType: payload.settlementType,

                branchId: payload.branchId,

                bankAccountId: payload.bankAccountId,

                direction: payload.direction,

                suspenseAccount: payload.suspense,

                agencyId: payload.agencyId,

                thirdPartyAgencyId: payload.thirdPartyAgencyId,

                saleId: payload.saleId,

                purchaseId: payload.purchaseId,

                purchaseOrderId: null,

                salesOrderId: null,

                amount: payload.amount,

                voucherType: payload.voucherType,

                type: payload.type?.trim() || null,

                importKey: payload.importKey,

                debitCreditNoteId: payload.debitCreditNoteId,

                transactionDate: payload.transactionDate
                    ? new Date(payload.transactionDate)
                    : new Date(),

                paymentMode: payload.paymentMode,

                paymentThrough: payload.paymentThrough,

                transactionRefNo: payload.transactionRefNo,

                referenceNo: payload.referenceNo,

                remarks: payload.remarks,

                createdById: actor.id
            }
        })
    }

    static async getAgencyOutstanding(actor: any, agencyId?: string, branchId?: string, tx?: any) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        if (!agencyId) {
            throw new ApiError("Agency ID is required", 400);
        }

        const client = tx || prisma;
        const outstanding = await client.agencyOutstanding.findMany({
            where: {
                agencyId,
                ...branchIdFilter(actor, branchId)
            }
        });

        let debitSum = 0;
        let creditSum = 0;

        for (const entry of outstanding) {
            if (entry.type === OutstandingType.DEBIT) {
                debitSum += Number(entry.amount);
            } else if (entry.type === OutstandingType.CREDIT) {
                creditSum += Number(entry.amount);
            }
        }

        const netDue = debitSum - creditSum;
        const netReceivable = creditSum - debitSum;

        return {
            amountDue: netDue > 0 ? netDue : 0,
            amountReceivable: netReceivable > 0 ? netReceivable : 0
        };
    }

    /**
     * State synchronization processor engine
     * Updates agency position balancing dynamically while strictly protecting the single-row constraint
     */
    static async updatePersistentOutstanding(
        tx: any,
        agencyId: string,
        branchId: string,
        deltaAmount: number,
        type: OutstandingType, // The type of operation coming in (CREDIT or DEBIT)
        operation: 'ADD' | 'DECREMENT'
    ) {
        // FIXED: Look for ANY row matching the unique constraint, completely ignoring type for the lookup
        const existing = await tx.agencyOutstanding.findFirst({
            where: { agencyId, branchId }
        });

        // Determine value adjustment value direction multiplier
        let adjustment = operation === 'ADD' ? deltaAmount : -deltaAmount;

        if (existing) {
            let currentAmount = Number(existing.amount);
            let currentType = existing.type;

            // Compute net positional shift based on whether the incoming type matches the current row state
            if (currentType === type) {
                currentAmount += adjustment;
            } else {
                currentAmount -= adjustment;
            }

            // If a balance crosses below zero, flip the accounting classification type flag
            if (currentAmount < 0) {
                currentAmount = Math.abs(currentAmount);
                currentType = currentType === OutstandingType.DEBIT ? OutstandingType.CREDIT : OutstandingType.DEBIT;
            }

            await tx.agencyOutstanding.update({
                where: { id: existing.id },
                data: { 
                    amount: currentAmount,
                    type: currentType
                }
            });
        } else {
            // Safe baseline fallback if absolutely no record exists yet for this profile relationship combo
            await tx.agencyOutstanding.create({
                data: {
                    agencyId,
                    branchId,
                    type,
                    amount: operation === 'ADD' ? deltaAmount : -deltaAmount
                }
            });
        }
    }

    /** Filters of the transaction list. The KPI cards use the same ones. */
    static listWhere(actor: any, query?: TransactionListQuery): Prisma.TransactionWhereInput {
        const where: any = {};

        Object.assign(where, branchIdFilter(actor, query?.branchId));
        if (actor.advancesOnly) where.AND = [ADVANCE_ENTRIES];

        if (query?.agencyId) {
            where.agencyId = query.agencyId;
        }

        if (query?.direction) {
            if (query.direction !== TransactionDirection.INWARD && query.direction !== TransactionDirection.OUTWARD) {
                throw new ApiError("Invalid Transaction direction ", 400);
            }
            where.direction = query.direction;
        }

        if(query?.settlementType){
            where.settlementType = query.settlementType;
        }

        if (query?.status) {
            if (query.status !== TransactionStatus.PENDING && query.status !== TransactionStatus.APPROVED && query.status !== TransactionStatus.REJECTED) {
                throw new ApiError("Invalid transaction status", 400);
            }
            where.status = query.status;
        }

        if (query?.suspenseAccount !== undefined) {
            if (typeof query.suspenseAccount !== "boolean") {
                throw new ApiError("Suspense account filter must be a boolean", 400);
            }
            where.suspenseAccount = query.suspenseAccount;
        }

        if (query?.paymentMode) {
            where.paymentMode = query.paymentMode;
        }

        if (query?.fromDate || query?.toDate) {
            where.createdAt = {
                ...(query.fromDate ? { gte: new Date(`${query.fromDate}T00:00:00.000+05:30`) } : {}),
                ...(query.toDate ? { lte: new Date(`${query.toDate}T23:59:59.999+05:30`) } : {})
            };
        }

        const search = query?.search?.trim();

        if (search) {
            where.OR = [
                { transactionNo: { contains: search, mode: "insensitive" } },
                { transactionRefNo: { contains: search, mode: "insensitive" } },
                { agency: { name: { contains: search, mode: "insensitive" } } },
                { thirdPartyAgency: { name: { contains: search, mode: "insensitive" } } }
            ];
        }

        return where;
    }

    static async getAllTransactions(
        actor: any,
        query?: TransactionListQuery
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }
        
        const page = query?.page || 1;
        const limit = query?.limit || 10;
        const skip = (page - 1) * limit;
        const where = this.listWhere(actor, query);

        const [transactions, total] = await Promise.all([
            prisma.transaction.findMany({
                where,
                include: {
                    branch: true,
                    agency: true,
                    thirdPartyAgency: true,
                    sale: true,
                    purchase: true,
                    purchaseOrder: true,
                    salesOrder: true,
                    allocations: {
                        include: {
                            sale: true,
                            purchase: true
                        }
                    },
                    createdBy: true
                },
                orderBy: { createdAt: "desc" },
                ...(query?.export ? {} : { skip, take: limit })
            }),
            prisma.transaction.count({ where })
        ]);

        return {
            data: transactions,
            meta: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
                hasNextPage: page * limit < total,
                hasPreviousPage: page > 1,
            }
        };
    }

    static async getTransactionById(actor: any, transactionId: string) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        if (!transactionId) {
            throw new ApiError("Transaction ID is required", 400);
        }

        const transaction = await prisma.transaction.findFirst({
            where: { id: transactionId, ...(actor.advancesOnly ? { AND: [ADVANCE_ENTRIES] } : {}) },
            include: {
                branch: true,
                bankAccount: true,
                agency: true,
                thirdPartyAgency: true,
                sale: true,
                purchase: true,
                purchaseOrder: true,
                salesOrder: true,
                allocations: {
                    include: {
                        sale: true,
                        purchase: true
                    }
                },
                createdBy: true
            }
        });
        
        if (!transaction) {
            throw new ApiError("Transaction not found", 404);
        }
        
        assertBranchAccess(actor, transaction.branchId, "You don't have access to this transaction");

        return transaction;
    }

    static async approveTransaction(
        actor: any,
        transactionId: string,
        options: TransactionOperationOptions = {}
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        if (!transactionId) {
            throw new ApiError("Transaction ID is required", 400);
        }

        const canApprove = await RBACService.hasPermission(actor.id, "TRANSACTION:APPROVE");
        if (!canApprove) {
            throw new ApiError("Forbidden: insufficient permissions to approve transaction", 403);
        }

        return prisma.$transaction(async (tx) => {
            const transaction = await tx.transaction.findUnique({
                where: { id: transactionId },
                include: {
                    debitCreditNote: true
                }
            });

            if (!transaction) {
                throw new ApiError("Transaction not found", 404);
            }

            if (transaction.status !== "PENDING") {
                throw new ApiError("Only pending transactions can be approved", 400);
            }

            if (
                !transaction.suspenseAccount &&
                this.paymentNeedsBankAccount(transaction.paymentThrough) &&
                !transaction.bankAccountId
            ) {
                throw new ApiError(
                    "Select a bank account before approving this transaction",
                    400
                );
            }

            if (!transaction.suspenseAccount && !transaction.agencyId) {
                throw new ApiError("Agency ID is required for non-suspense transactions", 400);
            }

            if (
                !transaction.suspenseAccount &&
                transaction.settlementType === SettlementType.INVOICE_TO_INVOICE &&
                !transaction.debitCreditNoteId
            ) {
                if (
                    transaction.direction === TransactionDirection.INWARD &&
                    !transaction.saleId
                ) {
                    throw new ApiError("Sale Invoice is required !", 400);
                }

                if (
                    transaction.direction === TransactionDirection.OUTWARD &&
                    !transaction.purchaseId
                ) {
                    throw new ApiError("Purchase Invoice is required !", 400);
                }
            }

            /** Optimistic locking */
            const lock = await tx.transaction.updateMany({
                where: { id: transactionId, status: TransactionStatus.PENDING },
                data: {
                    status: TransactionStatus.APPROVED,
                    updatedAt: new Date()
                }
            });

            if (lock.count === 0) {
                throw new ApiError("Transaction was already processed by another user, please refresh and try again", 409);
            }

            /**
             * Imported purchase notes use their linked Transaction as the
             * single accounting source. The combined voucher contains the
             * note adjustment and the bank settlement/refund, so the vendor
             * movement nets to zero and must not be posted a second time by
             * DebitCreditNoteService.
             */
            if (transaction.debitCreditNoteId) {
                const note = transaction.debitCreditNote;

                if (!note) {
                    throw new ApiError("Linked Debit/Credit Note not found", 404);
                }

                if (
                    note.status !== DebitCreditNoteStatus.PENDING &&
                    note.status !== DebitCreditNoteStatus.APPROVED
                ) {
                    throw new ApiError("Linked Debit/Credit Note cannot be approved", 400);
                }

                if (note.status === DebitCreditNoteStatus.PENDING) {
                    const noteLock = await tx.debitCreditNote.updateMany({
                        where: {
                            id: note.id,
                            status: DebitCreditNoteStatus.PENDING
                        },
                        data: {
                            status: DebitCreditNoteStatus.APPROVED,
                            approvedById: actor.id,
                            approvedAt: new Date()
                        }
                    });

                    if (noteLock.count === 0) {
                        throw new ApiError("Debit/Credit Note was already processed", 409);
                    }
                }

                const voucher = await LedgerService.postTransactionApproval(
                    tx,
                    transaction.id
                );

                await tx.debitCreditNote.update({
                    where: { id: note.id },
                    data: { voucherId: voucher.id }
                });

                return tx.transaction.findUnique({
                    where: { id: transactionId },
                    include: {
                        debitCreditNote: true,
                        branch: true,
                        agency: true,
                        createdBy: true
                    }
                });
            }

            /** Suspensse transaction --> no allocation */
            if (transaction.suspenseAccount || !transaction.agencyId) {
                await LedgerService.postTransactionApproval(tx, transaction.id);

                return tx.transaction.findUnique({
                    where: { id: transactionId },
                });
            }

            /** Settlement Type */
            if (this.isAdvanceTransaction(transaction)) {
                await this.settleAdvancePayment(tx, transaction);
            } else {
                switch (transaction.settlementType) {
                    case SettlementType.INVOICE_TO_INVOICE:
                        await this.settleInvToInvPayment(
                            tx,
                            transaction,
                            options.allowImportOverSettlement,
                            options.allowImportPartialSettlement
                        );
                        break;

                    case SettlementType.LUMPSUM:
                        await this.settleLumpsumPayment(
                            tx,
                            transaction
                        );
                        break;

                    case SettlementType.THIRD_PARTY:
                        await this.settleThirdPartyPayment(
                            tx,
                            transaction
                        );
                        break;

                    default:
                        throw new ApiError(
                            "Invalid settlement type",
                            400
                        );
                }
            }

            if (transaction.saleId && transaction.type) {
                await LedgerService.assignSaleToImportedType(
                    tx,
                    transaction.saleId,
                    transaction.type
                );
            }

            await LedgerService.postTransactionApproval(tx, transaction.id);

            return tx.transaction.findUnique({
                where: { 
                    id: transactionId 
                },
                include: { 
                    allocations: true, 
                    branch: true, 
                    agency: true, 
                    thirdPartyAgency: true, 
                    createdBy: true 
                }
            });
        });
    }

    static async rejectTransaction(actor: any, transactionId: string, remarks?: string) {
        if (!actor?.id) throw new ApiError("Unauthorized", 401);
        if (!transactionId) throw new ApiError("Transaction ID is required", 400);

        const canReject = await RBACService.hasPermission(actor.id, "TRANSACTION:APPROVE");
        if (!canReject) throw new ApiError("Forbidden: insufficient permissions to reject transaction", 403);

        return prisma.$transaction(async (tx) => {
            const transaction = await tx.transaction.findUnique({ where: { id: transactionId } });
            if (!transaction || transaction.status !== TransactionStatus.PENDING) {
                throw new ApiError("Only pending transactions can be rejected", 400);
            }

            const lock = await tx.transaction.updateMany({
                where: { id: transactionId, status: TransactionStatus.PENDING },
                data: {
                    status: TransactionStatus.REJECTED,
                    updatedAt: new Date(),
                    remarks: remarks?.trim() ? remarks.trim() : transaction.remarks
                }
            });

            if (lock.count === 0) throw new ApiError("Transaction already processed by another user. Please refresh", 409);

            return tx.transaction.findUnique({
                where: { id: transactionId },
                include: { allocations: true, branch: true, agency: true, thirdPartyAgency: true, createdBy: true }
            });
        });
    }

    static async updateTransaction(
        actor: any,
        transactionId: string,
        payload: Partial<TransactionPayload>
    ) {
        if(!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        if(!transactionId) {
            throw new ApiError("Transaction ID is required", 400);
        }

        const transaction = await prisma.transaction.findUnique({
            where: { id: transactionId }
        });

        if(!transaction) {
            throw new ApiError("Transaction not found", 404);
        }

        if(transaction.status !== TransactionStatus.PENDING) {
            throw new ApiError("Only pending transactions can be updated", 400);
        }

        const finalPayload: TransactionPayload = {
            branchId:
                payload.branchId ?? transaction.branchId,

            bankAccountId:
                payload.bankAccountId === undefined
                    ? transaction.bankAccountId
                    : payload.bankAccountId,

            direction:
                payload.direction ?? transaction.direction,
            
            settlementType:
                payload.settlementType ?? transaction.settlementType,

            suspense:
                payload.suspense ?? transaction.suspenseAccount,

            agencyId:
                payload.agencyId ?? transaction.agencyId ?? undefined,

            thirdPartyAgencyId:
                payload.thirdPartyAgencyId ?? transaction.thirdPartyAgencyId ?? undefined,

            saleId:
                payload.saleId ?? transaction.saleId ?? undefined,

            purchaseId:
                payload.purchaseId ?? transaction.purchaseId ?? undefined,

            amount:
                payload.amount ?? Number(transaction.amount),

            paymentThrough:
                payload.paymentThrough ?? transaction.paymentThrough ?? undefined,

            transactionRefNo:
                payload.transactionRefNo ?? transaction.transactionRefNo ?? undefined,

            referenceNo:
                payload.referenceNo ?? transaction.referenceNo ?? undefined,

            remarks:
                payload.remarks ?? transaction.remarks ?? undefined
        };

        assertBranchAccess(actor, finalPayload.branchId, "Cannot update transaction for another branch");

        if(
            finalPayload.amount <= 0
        ) {
            throw new ApiError(
                "Transaction amount must be greater than zero",
                400
            )
        }

        if(
            !finalPayload.suspense &&
            !finalPayload.agencyId
        ) {
            throw new ApiError(
                "Agency ID is required",
                400
            )
        }

        if(!finalPayload.paymentThrough) {
            throw new ApiError(
                "Payment Through is required",
                400
            )
        }

        /**
         * Validate payment instrument
         */
        this.validatePaymentDetails(
            finalPayload.paymentThrough,
            finalPayload.transactionRefNo,
            finalPayload.referenceNo
        );

        if (
            !finalPayload.suspense &&
            this.paymentNeedsBankAccount(finalPayload.paymentThrough) &&
            !finalPayload.bankAccountId
        ) {
            throw new ApiError(
                "Select a bank account for online, RTGS, cheque, and other bank payments",
                400
            );
        }

        if (finalPayload.bankAccountId) {
            const bankAccount = await prisma.bankAccount.findFirst({
                where: {
                    id: finalPayload.bankAccountId,
                    branchId: finalPayload.branchId,
                    isActive: true
                }
            });
            if (!bankAccount) {
                throw new ApiError(
                    "Invalid Bank Account for selected branch",
                    400
                );
            }
        }

        /**
         * Settlement validation.
         * An advance is paid before any invoice, so the agency outstanding
         * is still 0. Do not apply the lumpsum/third-party outstanding cap.
         */
        const updatingAdvance = this.isAdvanceTransaction(transaction);

        if (updatingAdvance) {
            if (finalPayload.direction !== transaction.direction) {
                throw new ApiError(
                    "Advance payment or receipt direction cannot be changed",
                    400
                );
            }

            if (
                finalPayload.settlementType !== SettlementType.LUMPSUM &&
                finalPayload.settlementType !== SettlementType.THIRD_PARTY
            ) {
                throw new ApiError(
                    "Advance settlement type must be LUMPSUM (Direct) or THIRD_PARTY",
                    400
                );
            }
        }

        if (!finalPayload.suspense && !updatingAdvance) {

            await prisma.$transaction(async (tx) => {

                switch (finalPayload.settlementType) {

                    case SettlementType.INVOICE_TO_INVOICE:

                        await this.validateInvoiceSettlement(
                            tx,
                            finalPayload
                        );

                        break;

                    case SettlementType.LUMPSUM:

                        await this.validateLumpsumSettlement(
                            tx,
                            actor,
                            finalPayload
                        );

                        break;

                    case SettlementType.THIRD_PARTY:

                        await this.validateThirdPartySettlement(
                            tx,
                            actor,
                            finalPayload
                        );

                        break;

                    default:

                        throw new ApiError(
                            "Invalid Settlement Type",
                            400
                        );

                }

            });

        }

        const updated = await prisma.transaction.updateMany({

            where: {
                id: transactionId,
                status: TransactionStatus.PENDING
            },

            data: {

                branchId:
                    finalPayload.branchId,

                bankAccountId:
                    finalPayload.bankAccountId,

                direction:
                    finalPayload.direction,

                settlementType:
                    finalPayload.settlementType,

                suspenseAccount:
                    finalPayload.suspense,

                agencyId:
                    finalPayload.agencyId,

                thirdPartyAgencyId:
                    finalPayload.thirdPartyAgencyId,

                saleId:
                    finalPayload.saleId,

                purchaseId:
                    finalPayload.purchaseId,

                amount:
                    finalPayload.amount,

                paymentThrough:
                    finalPayload.paymentThrough,

                transactionRefNo:
                    finalPayload.transactionRefNo,

                referenceNo:
                    finalPayload.referenceNo,

                remarks:
                    finalPayload.remarks
            }

        });

        if (updated.count === 0) {
            throw new ApiError(
                "Transaction already modified",
                409
            );
        }

        return prisma.transaction.findUnique({

            where: {
                id: transactionId
            },

            include: {

                branch: true,
                bankAccount: true,
                agency: true,

                thirdPartyAgency: true,

                createdBy: true

            }

        });

    }

    static async previewFIFOAllocation(
        actor: any,
        payload: {
            primaryAgencyId: string;
            thirdPartyAgencyId: string;
            branchId: string;
            direction: TransactionDirection;
            amount: number;
        }
    ) {

        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        return prisma.$transaction(async (tx) => {

            return this.calculateFIFOAllocation(
                tx,
                payload
            );

        });

    }

    static async getOutstandingInvoices(
        actor: any,
        query: {
            branchId?: string;
            agencyId?: string;
            direction: TransactionDirection;
            search?: string
        }
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        if (!query.agencyId) {
            throw new ApiError("Agency ID is required", 400);
        }

        const branchId = resolveRequestedBranchId(actor, query.branchId);

        if(!branchId) {
            throw new ApiError(
                "Branch ID is required",
                400
            );
        }

        if (query.direction === TransactionDirection.INWARD ) {
            const sales = await prisma.sale.findMany({
                where: {
                    agencyId: query.agencyId,
                    branchId: branchId,
                    status: SalesStatus.APPROVED,
                    ...(query.search ? {
                        invoiceNo: {
                            contains: query.search,
                            mode: "insensitive"
                        }
                    } : {})
                },
                include: {
                    allocations: true,
                    debitCreditNotes: {
                        where: {
                            status: DebitCreditNoteStatus.APPROVED
                        }
                    },
                },
                orderBy: {
                    createdAt: "desc"
                }
            });

            return sales.map((sale) => {
                const allocated = 
                    sale.allocations.reduce(
                        (sum, a) => sum + Number(a.allocatedAmount),
                        0
                    );

                const outstanding =
                    this.adjustedSaleTotal(sale) - allocated;

                return {
                    ...sale,
                    allocatedAmount: allocated,
                    adjustedTotal: this.adjustedSaleTotal(sale),
                    outstandingAmount: outstanding,
                    fullySettled: outstanding === 0,
                    partiallySettled: 
                        outstanding > 0 && 
                        allocated > 0,
                };
            })
            .filter(sale => sale.outstandingAmount > 0);
        }

        const purchases = await prisma.purchase.findMany({
            where: {
                agencyId: query.agencyId,

                branchId: branchId,

                status: PurchaseStatus.APPROVED,

                ...(query.search ? {
                    invoiceNo: {
                        contains: query.search,
                        mode: "insensitive"
                    }
                } : {})
            },
            include: {
                allocations: true,
            },
            orderBy: {
                createdAt: "desc"
            }
        });

        return purchases.map((purchase) => {
            const allocated = 
                purchase.allocations.reduce(
                    (sum, a) => sum + Number(a.allocatedAmount),
                    0
                );


            const outstanding =
                this.purchaseBillValue(purchase) - allocated;

            return {

                ...purchase,
                allocatedAmount: allocated,
                outstandingAmount: outstanding,
                fullySettled: outstanding === 0,
                partiallySettled:
                    outstanding > 0 &&
                    allocated > 0

            };
        })
        .filter(purchase => purchase.outstandingAmount > 0);
    }

    /* ============================================================
     * ADVANCE PAYMENT / RECEIPT AGAINST PO / SO
     * ============================================================ */

    static async getOrderAdvanceSummary(
        order: {
            id: string;
            subtotalAmount: unknown;
        },
        kind: "PO" | "SO",
        tx?: Prisma.TransactionClient
    ) {
        const client = tx || prisma;

        const advances = await client.transaction.findMany({
            where: {
                status: TransactionStatus.APPROVED,
                ...(kind === "PO"
                    ? { purchaseOrderId: order.id }
                    : { salesOrderId: order.id })
            },
            include: {
                allocations: true
            },
            orderBy: {
                createdAt: "asc"
            }
        });

        const advancesTotal = this.money(
            advances.reduce(
                (sum, advance) => sum + Number(advance.amount),
                0
            )
        );

        const appliedTotal = this.money(
            advances.reduce(
                (sum, advance) =>
                    sum +
                    advance.allocations.reduce(
                        (inner, allocation) =>
                            inner + Number(allocation.allocatedAmount),
                        0
                    ),
                0
            )
        );

        const orderTotal = this.money(order.subtotalAmount);
        const unappliedAdvances = this.money(
            Math.max(advancesTotal - appliedTotal, 0)
        );
        const remainingAfterAdvance = this.money(
            Math.max(orderTotal - advancesTotal, 0)
        );

        return {
            orderTotal,
            advancesTotal,
            appliedTotal,
            unappliedAdvances,
            remainingAfterAdvance,
            advances: advances.map((advance) => ({
                id: advance.id,
                transactionNo: advance.transactionNo,
                amount: Number(advance.amount),
                settlementType: advance.settlementType,
                direction: advance.direction,
                transactionDate: advance.transactionDate,
                appliedAmount: this.money(
                    advance.allocations.reduce(
                        (sum, allocation) =>
                            sum + Number(allocation.allocatedAmount),
                        0
                    )
                )
            }))
        };
    }

    static async createAdvanceTransaction(
        actor: any,
        payload: AdvanceTransactionPayload
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const canWrite = await RBACService.hasPermission(
            actor.id,
            "TRANSACTION:WRITE"
        );

        if (!canWrite) {
            throw new ApiError("Forbidden", 403);
        }

        if (
            payload.direction !== TransactionDirection.INWARD &&
            payload.direction !== TransactionDirection.OUTWARD
        ) {
            throw new ApiError("Transaction direction is required", 400);
        }

        if (
            payload.settlementType !== SettlementType.LUMPSUM &&
            payload.settlementType !== SettlementType.THIRD_PARTY
        ) {
            throw new ApiError(
                "Advance settlement type must be LUMPSUM (Direct) or THIRD_PARTY",
                400
            );
        }

        if (!payload.branchId || !payload.agencyId) {
            throw new ApiError("Branch ID and Agency ID are required", 400);
        }

        if (!payload.amount || payload.amount <= 0) {
            throw new ApiError("Amount should be greater than zero", 400);
        }

        if (!payload.paymentThrough) {
            throw new ApiError("Payment Through is required", 400);
        }

        if (
            payload.settlementType === SettlementType.THIRD_PARTY &&
            !payload.thirdPartyAgencyId
        ) {
            throw new ApiError(
                "Third Party Agency is required for Third Party Advance",
                400
            );
        }

        if (
            payload.settlementType === SettlementType.LUMPSUM &&
            payload.thirdPartyAgencyId
        ) {
            throw new ApiError(
                "Third Party Agency is not allowed for Direct Advance",
                400
            );
        }

        if (
            payload.thirdPartyAgencyId &&
            payload.thirdPartyAgencyId === payload.agencyId
        ) {
            throw new ApiError(
                "Primary and Third Party Agencies cannot be the same",
                400
            );
        }

        const purchaseOrderId = payload.purchaseOrderId?.trim() || null;
        const salesOrderId = payload.salesOrderId?.trim() || null;

        if (payload.direction === TransactionDirection.OUTWARD) {
            if (salesOrderId) {
                throw new ApiError(
                    "Sales Order is not allowed on Advance Payment",
                    400
                );
            }
        } else {
            if (!salesOrderId) {
                throw new ApiError(
                    "Sales Order is required for Advance Receipt",
                    400
                );
            }
            if (purchaseOrderId) {
                throw new ApiError(
                    "Purchase Order is not allowed on Advance Receipt",
                    400
                );
            }
        }

        this.validatePaymentDetails(
            payload.paymentThrough,
            payload.transactionRefNo,
            payload.referenceNo
        );

        if (
            this.paymentNeedsBankAccount(payload.paymentThrough) &&
            !payload.bankAccountId
        ) {
            throw new ApiError(
                "Select a bank account for online, RTGS, cheque, and other bank payments",
                400
            );
        }

        return prisma.$transaction(async (tx) => {
            if (payload.bankAccountId) {
                const bankAccount = await tx.bankAccount.findFirst({
                    where: {
                        id: payload.bankAccountId,
                        branchId: payload.branchId,
                        isActive: true
                    }
                });

                if (!bankAccount) {
                    throw new ApiError(
                        "Invalid Bank Account for selected branch",
                        400
                    );
                }
            }

            const agency = await tx.agency.findUnique({
                where: { id: payload.agencyId }
            });

            if (!agency || !agency.isActive) {
                throw new ApiError("Agency not found or inactive", 404);
            }

            if (payload.thirdPartyAgencyId) {
                const thirdParty = await tx.agency.findUnique({
                    where: { id: payload.thirdPartyAgencyId }
                });

                if (!thirdParty || !thirdParty.isActive) {
                    throw new ApiError(
                        "Third Party Agency not found or inactive",
                        404
                    );
                }
            }

            if (payload.direction === TransactionDirection.OUTWARD && purchaseOrderId) {
                const po = await tx.purchaseOrder.findUnique({
                    where: { id: purchaseOrderId }
                });

                if (!po) {
                    throw new ApiError("Purchase Order not found", 404);
                }

                if (po.status !== PurchaseOrderStatus.APPROVED) {
                    throw new ApiError(
                        "Only approved Purchase Orders can take Advance Payment",
                        400
                    );
                }

                if (po.branchId !== payload.branchId) {
                    throw new ApiError(
                        "Branch must match the Purchase Order branch",
                        400
                    );
                }

                if (po.agencyId !== payload.agencyId) {
                    throw new ApiError(
                        "Agency must match the Purchase Order vendor",
                        400
                    );
                }

                const summary = await this.getOrderAdvanceSummary(
                    po,
                    "PO",
                    tx
                );

                if (payload.amount > summary.remainingAfterAdvance) {
                    throw new ApiError(
                        `Advance amount exceeds remaining PO value. Remaining: ${summary.remainingAfterAdvance}`,
                        400
                    );
                }

            } else if (payload.direction === TransactionDirection.INWARD) {
                const so = await tx.salesOrder.findUnique({
                    where: { id: salesOrderId! }
                });

                if (!so) {
                    throw new ApiError("Sales Order not found", 404);
                }

                if (so.status !== SalesOrderStatus.APPROVED) {
                    throw new ApiError(
                        "Only approved Sales Orders can take Advance Receipt",
                        400
                    );
                }

                if (so.branchId !== payload.branchId) {
                    throw new ApiError(
                        "Branch must match the Sales Order branch",
                        400
                    );
                }

                if (so.agencyId !== payload.agencyId) {
                    throw new ApiError(
                        "Agency must match the Sales Order customer",
                        400
                    );
                }

                const summary = await this.getOrderAdvanceSummary(
                    so,
                    "SO",
                    tx
                );

                if (payload.amount > summary.remainingAfterAdvance) {
                    throw new ApiError(
                        `Advance amount exceeds remaining SO value. Remaining: ${summary.remainingAfterAdvance}`,
                        400
                    );
                }

            }

            const transactionNo = await this.generateAdvanceTransactionNo(
                tx,
                payload.direction
            );
            const advanceRefNo = await this.generateAdvanceRefNo(
                tx,
                payload.direction
            );

            return tx.transaction.create({
                data: {
                    transactionNo,
                    advanceRefNo,
                    status: TransactionStatus.PENDING,
                    settlementType: payload.settlementType,
                    branchId: payload.branchId,
                    bankAccountId: payload.bankAccountId || null,
                    direction: payload.direction,
                    suspenseAccount: false,
                    agencyId: payload.agencyId,
                    thirdPartyAgencyId:
                        payload.settlementType === SettlementType.THIRD_PARTY
                            ? payload.thirdPartyAgencyId || null
                            : null,
                    purchaseOrderId,
                    salesOrderId,
                    amount: payload.amount,
                    transactionDate: payload.transactionDate
                        ? new Date(payload.transactionDate)
                        : new Date(),
                    paymentMode: payload.paymentMode || null,
                    paymentType:
                        payload.settlementType === SettlementType.THIRD_PARTY
                            ? TransactionPaymentType.THIRD_PARTY
                            : TransactionPaymentType.NORMAL,
                    paymentThrough: payload.paymentThrough,
                    transactionRefNo: payload.transactionRefNo || null,
                    referenceNo: payload.referenceNo || null,
                    remarks: this.advanceRemarks(
                        advanceRefNo,
                        payload.direction
                    ),
                    createdById: actor.id
                },
                include: {
                    agency: true,
                    thirdPartyAgency: true,
                    purchaseOrder: true,
                    salesOrder: true,
                    branch: true,
                    createdBy: {
                        select: {
                            id: true,
                            name: true
                        }
                    }
                }
            });
        });
    }

    private static applicableAdvanceWhere(params: {
        agencyId: string;
        branchId: string;
        direction: TransactionDirection;
        purchaseOrderId?: string | null;
        salesOrderId?: string | null;
    }) {
        const orderMatch = params.direction === TransactionDirection.OUTWARD && params.purchaseOrderId
            ? [{ purchaseOrderId: params.purchaseOrderId }]
            : params.direction === TransactionDirection.INWARD && params.salesOrderId
                ? [{ salesOrderId: params.salesOrderId }]
                : [];

        return {
            status: TransactionStatus.APPROVED,
            agencyId: params.agencyId,
            branchId: params.branchId,
            direction: params.direction,
            OR: [
                ...orderMatch,
                {
                    advanceRefNo: { not: null },
                    purchaseOrderId: null,
                    salesOrderId: null
                }
            ]
        };
    }

    private static unappliedAdvanceAmount(advance: {
        amount: unknown;
        allocations: { allocatedAmount: unknown }[];
    }) {
        const alreadyApplied = advance.allocations.reduce(
            (sum, allocation) => sum + Number(allocation.allocatedAmount),
            0
        );
        return this.money(Math.max(Number(advance.amount) - alreadyApplied, 0));
    }

    private static async loadApplicableAdvances(
        client: Prisma.TransactionClient | typeof prisma,
        params: {
            agencyId: string;
            branchId: string;
            direction: TransactionDirection;
            purchaseOrderId?: string | null;
            salesOrderId?: string | null;
        }
    ) {
        const advances = await client.transaction.findMany({
            where: this.applicableAdvanceWhere(params),
            include: { allocations: true },
            orderBy: { createdAt: "asc" }
        });

        return advances.sort((left, right) => {
            const leftLinked = left.purchaseOrderId || left.salesOrderId ? 0 : 1;
            const rightLinked = right.purchaseOrderId || right.salesOrderId ? 0 : 1;
            if (leftLinked !== rightLinked) return leftLinked - rightLinked;
            return left.createdAt.getTime() - right.createdAt.getTime();
        });
    }

    /**
     * Approved advances that can be adjusted on a purchase or sale:
     * advances on the selected order, then approved advances for the
     * same agency that are not tied to another order.
     */
    static async previewApplicableAdvances(
        actor: any,
        params: {
            agencyId?: string;
            branchId?: string;
            direction?: TransactionDirection | string;
            purchaseOrderId?: string | null;
            salesOrderId?: string | null;
            invoiceTotal?: number;
            applyAdvance?: boolean;
        }
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }
        if (!params.agencyId || !params.branchId) {
            throw new ApiError("Agency and branch are required", 400);
        }
        if (
            params.direction !== TransactionDirection.INWARD &&
            params.direction !== TransactionDirection.OUTWARD
        ) {
            throw new ApiError("Transaction direction is required", 400);
        }

        return this.buildAdvancePreview(prisma, {
            agencyId: params.agencyId,
            branchId: params.branchId,
            direction: params.direction,
            purchaseOrderId: params.purchaseOrderId,
            salesOrderId: params.salesOrderId,
            invoiceTotal: Number(params.invoiceTotal) || 0,
            applyAdvance: params.applyAdvance === true
        });
    }

    private static async buildAdvancePreview(
        client: Prisma.TransactionClient | typeof prisma,
        params: {
            agencyId: string;
            branchId: string;
            direction: TransactionDirection;
            purchaseOrderId?: string | null;
            salesOrderId?: string | null;
            invoiceTotal: number;
            applyAdvance: boolean;
        }
    ) {
        const invoiceTotal = this.money(params.invoiceTotal);
        const advances = await this.loadApplicableAdvances(client, params);
        let pool = params.applyAdvance ? invoiceTotal : 0;
        let availableAmount = 0;
        const lines = advances.map((advance) => {
            const unappliedAmount = this.unappliedAdvanceAmount(advance);
            availableAmount = this.money(availableAmount + unappliedAmount);
            const applyAmount = params.applyAdvance
                ? Math.min(unappliedAmount, pool)
                : 0;
            pool = this.money(pool - applyAmount);
            return {
                id: advance.id,
                transactionNo: advance.transactionNo,
                advanceRefNo: advance.advanceRefNo,
                amount: Number(advance.amount),
                unappliedAmount,
                applyAmount,
                purchaseOrderId: advance.purchaseOrderId,
                salesOrderId: advance.salesOrderId,
                transactionDate: advance.transactionDate
            };
        }).filter((line) => line.unappliedAmount > 0);

        const adjustedAmount = params.applyAdvance
            ? this.money(invoiceTotal - pool)
            : 0;

        return {
            applyAdvance: params.applyAdvance,
            invoiceTotal,
            availableAmount,
            adjustedAmount,
            payableByOtherMode: this.money(invoiceTotal - adjustedAmount),
            advances: lines
        };
    }

    static async describeInvoiceAdvance(params: {
        status: string;
        applyAdvance: boolean;
        invoiceTotal: number;
        agencyId: string;
        branchId: string;
        direction: TransactionDirection;
        purchaseOrderId?: string | null;
        salesOrderId?: string | null;
        purchaseId?: string;
        saleId?: string;
    }) {
        if (params.status === "APPROVED" && (params.purchaseId || params.saleId)) {
            const allocations = await prisma.transactionAllocation.findMany({
                where: params.purchaseId
                    ? { purchaseId: params.purchaseId }
                    : { saleId: params.saleId },
                include: {
                    transaction: {
                        select: {
                            id: true,
                            transactionNo: true,
                            advanceRefNo: true,
                            amount: true,
                            purchaseOrderId: true,
                            salesOrderId: true,
                            transactionDate: true
                        }
                    }
                }
            });
            const invoiceTotal = this.money(params.invoiceTotal);
            const adjustedAmount = this.money(
                allocations.reduce(
                    (sum, allocation) => sum + Number(allocation.allocatedAmount),
                    0
                )
            );
            return {
                applyAdvance: params.applyAdvance,
                invoiceTotal,
                availableAmount: adjustedAmount,
                adjustedAmount,
                payableByOtherMode: this.money(Math.max(invoiceTotal - adjustedAmount, 0)),
                advances: allocations.map((allocation) => ({
                    id: allocation.transaction.id,
                    transactionNo: allocation.transaction.transactionNo,
                    advanceRefNo: allocation.transaction.advanceRefNo,
                    amount: Number(allocation.transaction.amount),
                    unappliedAmount: 0,
                    applyAmount: Number(allocation.allocatedAmount),
                    purchaseOrderId: allocation.transaction.purchaseOrderId,
                    salesOrderId: allocation.transaction.salesOrderId,
                    transactionDate: allocation.transaction.transactionDate
                }))
            };
        }

        return this.buildAdvancePreview(prisma, {
            agencyId: params.agencyId,
            branchId: params.branchId,
            direction: params.direction,
            purchaseOrderId: params.purchaseOrderId,
            salesOrderId: params.salesOrderId,
            invoiceTotal: params.invoiceTotal,
            applyAdvance: params.applyAdvance
        });
    }

    /**
     * When a purchase or sale is approved with applyAdvance, allocate
     * approved unapplied advances. Invoice outstanding becomes
     * grandTotal minus the adjusted advance. The rest stays payable
     * through the normal payment modes.
     */
    static async applyOrderAdvancesToInvoice(
        tx: Prisma.TransactionClient,
        params: {
            saleId?: string;
            purchaseId?: string;
            salesOrderId?: string | null;
            purchaseOrderId?: string | null;
            agencyId?: string | null;
            branchId?: string | null;
            invoiceTotal: number;
            applyAdvance?: boolean;
        }
    ) {
        const invoiceTotal = this.money(params.invoiceTotal);

        if (!params.applyAdvance || invoiceTotal <= 0 || !params.agencyId || !params.branchId) {
            return {
                appliedAmount: 0,
                remainingOutstanding: invoiceTotal
            };
        }

        const direction = params.purchaseId
            ? TransactionDirection.OUTWARD
            : TransactionDirection.INWARD;
        const advances = await this.loadApplicableAdvances(tx, {
            agencyId: params.agencyId,
            branchId: params.branchId,
            direction,
            purchaseOrderId: params.purchaseOrderId,
            salesOrderId: params.salesOrderId
        });

        let remaining = invoiceTotal;
        let appliedAmount = 0;

        for (const advance of advances) {
            if (remaining <= 0) break;

            const available = this.unappliedAdvanceAmount(advance);
            if (available <= 0) continue;

            const allocation = Math.min(available, remaining);
            await tx.transactionAllocation.create({
                data: {
                    transactionId: advance.id,
                    ...(params.saleId ? { saleId: params.saleId } : {}),
                    ...(params.purchaseId ? { purchaseId: params.purchaseId } : {}),
                    sourceType: params.purchaseId ? "PURCHASE" : "SALE",
                    allocatedAmount: allocation
                }
            });

            remaining = this.money(remaining - allocation);
            appliedAmount = this.money(appliedAmount + allocation);
        }

        return {
            appliedAmount,
            remainingOutstanding: remaining
        };
    }
}
