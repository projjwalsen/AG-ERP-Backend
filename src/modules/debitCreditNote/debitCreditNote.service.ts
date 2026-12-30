import {
    DebitCreditNoteSourceType,
    DebitCreditNoteStatus,
    DebitCreditNoteType,
    EntryType,
    OutstandingType,
    Prisma,
    PurchaseStatus,
    SalesStatus,
    VoucherType
} from "@prisma/client";

import { randomUUID } from "crypto";

import { prisma } from "../../config/db";
import { ApiError } from "../../core/middleware/errorHandler";
import { LedgerService } from "../accounting/ledger/ledger.service";
import { RBACService } from "../rbac/rbac.service";
import { TransactionService } from "../transaction/transac.service";
import { DebitCreditNoteMapper } from "../../core/utils/DRCRNoteMapper";
import { DebitCreditNoteRenderer } from "../../core/utils/DRCRRender";

/* ============================================================
 * TYPES
 * ============================================================ */

type NoteParticularPayload = {
    description: string;
    /** Required for import (`importKey`); optional for UI tax-based create/update. */
    amount?: number;
    entryType?: EntryType;
};

type CreateNotePayload = {
    type: DebitCreditNoteType;

    sourceType: DebitCreditNoteSourceType;

    agencyId: string;
    branchId: string;

    saleId?: string;
    purchaseId?: string;
    noteNo?: string;
    purchaseVoucherType?: VoucherType;
    importKey?: string;
    categoryPath?: string;
    accountingEntryType?: EntryType;
    gstPercent?: number;
    noteDate?: string | Date;
    narration?: string;
    taxableAmount?: number;
    cgstAmount?: number;
    sgstAmount?: number;
    igstAmount?: number;

    particulars: NoteParticularPayload[];
};

type UpdateNotePayload = {
    type?: DebitCreditNoteType;
    sourceType?: DebitCreditNoteSourceType;
    agencyId?: string;
    branchId?: string;
    saleId?: string | null;
    purchaseId?: string | null;
    noteNo?: string;
    purchaseVoucherType?: VoucherType | null;
    categoryPath?: string | null;
    accountingEntryType?: EntryType | null;
    gstPercent?: number;
    noteDate?: string | Date;
    narration?: string | null;
    taxableAmount?: number;
    cgstAmount?: number;
    sgstAmount?: number;
    igstAmount?: number;
    particulars?: NoteParticularPayload[];
};

type ListNoteQuery = {
    page?: number;
    limit?: number;
    search?: string;

    agencyId?: string;
    branchId?: string;

    saleId?: string;
    purchaseId?: string;

    sourceType?: DebitCreditNoteSourceType;
    type?: DebitCreditNoteType;
    status?: DebitCreditNoteStatus;
    fromDate?: Date;
    toDate?: Date;
    export?: boolean;
};

/* ============================================================
 * HELPERS
 * ============================================================ */

const money = (value: unknown) =>
    Math.round(Number(value || 0) * 100) / 100;

const includeNoteDetails = {
    agency: true,

    branch: true,

    sale: {
        select: {
            id: true,
            invoiceNo: true,
            invoiceDate: true,
            grandTotal: true
        }
    },

    purchase: {
        select: {
            id: true,
            invoiceNo: true,
            invoiceDate: true,
            grandTotal: true
        }
    },

    particulars: true,

    voucher: {
        include: {
            entries: {
                include: {
                    ledger: true
                }
            }
        }
    },

    createdBy: {
        select: {
            id: true,
            name: true
        }
    },

    approvedBy: {
        select: {
            id: true,
            name: true
        }
    }
} as const;

/* ============================================================
 * SERVICE
 * ============================================================ */

export class DebitCreditNoteService {

    /* --------------------------------------------------------
     * NOTE NUMBER
     * -------------------------------------------------------- */

    private static generateNoteNo(
        type: DebitCreditNoteType
    ) {
        const prefix =
            type === DebitCreditNoteType.DEBIT_NOTE
                ? "DBN"
                : "CRN";

        const unique = randomUUID()
            .replace(/-/g, "")
            .substring(0, 10)
            .toUpperCase();

        return `${prefix}-${unique}`;
    }

    /* --------------------------------------------------------
     * PERMISSION
     * -------------------------------------------------------- */

    private static async ensurePermission(
        actor: any,
        permission: string
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const allowed =
            await RBACService.hasPermission(
                actor.id,
                permission
            );

        if (!allowed) {
            throw new ApiError("Forbidden", 403);
        }
    }

    /* --------------------------------------------------------
     * BRANCH ACCESS
     * -------------------------------------------------------- */

    private static validateBranchAccess(
        actor: any,
        branchId: string
    ) {
        if (
            actor.branchAccessType !== "ALL" &&
            branchId !== actor.branchId
        ) {
            throw new ApiError(
                "You do not have access to this branch",
                403
            );
        }
    }

    /* --------------------------------------------------------
     * PARTICULARS
     * -------------------------------------------------------- */

    private static normalizeParticulars(
        particulars?: NoteParticularPayload[],
        options?: { requirePositiveAmount?: boolean }
    ) {
        if (!particulars?.length) {
            throw new ApiError(
                "At least one particular is required",
                400
            );
        }

        const requirePositiveAmount = options?.requirePositiveAmount ?? false;

        return particulars.map(
            (particular, index) => {

                const description =
                    particular.description?.trim();

                const amount = money(particular.amount);

                if (!description) {
                    throw new ApiError(
                        `Particular ${index + 1} description is required`,
                        400
                    );
                }

                if (requirePositiveAmount && amount <= 0) {
                    throw new ApiError(
                        `Particular ${index + 1} amount must be greater than zero`,
                        400
                    );
                }

                if (amount < 0) {
                    throw new ApiError(
                        `Particular ${index + 1} amount cannot be negative`,
                        400
                    );
                }

                if (
                    particular.entryType !== undefined &&
                    !Object.values(EntryType).includes(particular.entryType)
                ) {
                    throw new ApiError(
                        `Particular ${index + 1} entry type must be DEBIT or CREDIT`,
                        400
                    );
                }

                return {
                    description,
                    amount,
                    entryType: particular.entryType || null
                };
            }
        );
    }

    /** UI tax-based notes may omit particular amounts; approval posts from particular amounts. */
    private static applyTaxTotalToParticulars(
        particulars: Array<{ description: string; amount: number; entryType: EntryType | null }>,
        taxTotal: number
    ) {
        if (particulars.some(item => item.amount > 0)) {
            return particulars;
        }
        return particulars.map((item, index) => ({
            ...item,
            amount: index === 0 ? taxTotal : 0
        }));
    }

    private static resolveNoteAmounts(
        payload: {
            importKey?: string | null;
            gstPercent?: number;
            taxableAmount?: number;
            cgstAmount?: number;
            sgstAmount?: number;
            igstAmount?: number;
        },
        particulars: Array<{ description: string; amount: number; entryType: EntryType | null }>
    ) {
        const gstPercent =
            Math.round(Number(payload.gstPercent || 0) * 10000) / 10000;
        const taxableAmount = money(payload.taxableAmount);
        const cgstAmount = money(payload.cgstAmount);
        const sgstAmount = money(payload.sgstAmount);
        const igstAmount = money(payload.igstAmount);
        const particularsTotal = money(
            particulars.reduce((sum, item) => sum + item.amount, 0)
        );
        const taxTotal = money(
            taxableAmount + cgstAmount + sgstAmount + igstAmount
        );

        if (payload.importKey) {
            return {
                gstPercent,
                taxableAmount,
                cgstAmount,
                sgstAmount,
                igstAmount,
                totalAmount: particularsTotal,
                particulars
            };
        }

        if (taxTotal <= 0) {
            throw new ApiError(
                "taxableAmount + cgstAmount + sgstAmount + igstAmount must be greater than zero",
                400
            );
        }

        return {
            gstPercent,
            taxableAmount,
            cgstAmount,
            sgstAmount,
            igstAmount,
            totalAmount: taxTotal,
            particulars: this.applyTaxTotalToParticulars(particulars, taxTotal)
        };
    }

    /* ========================================================
     * VALIDATE SELECTED INVOICE
     *
     * IMPORTANT:
     * We DO NOT check:
     *
     * - TransactionAllocation
     * - paidAmount
     * - outstandingAmount
     * - fully settled
     * - partially settled
     *
     * Payment status is irrelevant for Debit/Credit Note.
     * ======================================================== */

    private static async validateInvoiceContext(
        tx: Prisma.TransactionClient,
        payload: Pick<
            CreateNotePayload,
            | "agencyId"
            | "branchId"
            | "sourceType"
            | "saleId"
            | "purchaseId"
        >
    ) {

        /* ---------------- SALE ---------------- */

        if (
            payload.sourceType ===
            DebitCreditNoteSourceType.SALE
        ) {
            if (payload.purchaseId) {
                throw new ApiError(
                    "purchaseId cannot be provided for SALE note",
                    400
                );
            }

            // Invoice linkage is optional. Unlinked notes stay valid for
            // legacy/accounting-only flows; when saleId is set, validate it.
            if (!payload.saleId) {
                return null;
            }

            const sale =
                await tx.sale.findUnique({
                    where: {
                        id: payload.saleId
                    },
                    select: {
                        id: true,
                        invoiceNo: true,
                        invoiceDate: true,

                        agencyId: true,
                        branchId: true,

                        status: true,
                        grandTotal: true
                    }
                });

            if (!sale) {
                throw new ApiError(
                    "Sale invoice not found",
                    404
                );
            }

            if (
                sale.status !==
                SalesStatus.APPROVED
            ) {
                throw new ApiError(
                    "Debit/Credit note can only be created against an approved sale invoice",
                    400
                );
            }

            if (
                sale.agencyId !==
                payload.agencyId
            ) {
                throw new ApiError(
                    "Selected sale invoice belongs to another agency",
                    400
                );
            }

            if (
                sale.branchId !==
                payload.branchId
            ) {
                throw new ApiError(
                    "Selected sale invoice belongs to another branch",
                    400
                );
            }

            return sale;
        }

        /* ---------------- PURCHASE ---------------- */

        if (
            payload.sourceType ===
            DebitCreditNoteSourceType.PURCHASE
        ) {
            if (payload.saleId) {
                throw new ApiError(
                    "saleId cannot be provided for PURCHASE note",
                    400
                );
            }

            // Imported/accounting-only purchase notes may not have a source
            // Purchase row. They can still be approved and posted against
            // the vendor ledger when agencyId is available.
            if (!payload.purchaseId) {
                return null;
            }

            const purchase =
                await tx.purchase.findUnique({
                    where: {
                        id: payload.purchaseId
                    },
                    select: {
                        id: true,
                        invoiceNo: true,
                        invoiceDate: true,

                        agencyId: true,
                        branchId: true,

                        status: true,
                        grandTotal: true
                    }
                });

            if (!purchase) {
                throw new ApiError(
                    "Purchase invoice not found",
                    404
                );
            }

            if (
                purchase.status !==
                PurchaseStatus.APPROVED
            ) {
                throw new ApiError(
                    "Debit/Credit note can only be created against an approved purchase invoice",
                    400
                );
            }

            if (
                purchase.agencyId !==
                payload.agencyId
            ) {
                throw new ApiError(
                    "Selected purchase invoice belongs to another agency",
                    400
                );
            }

            if (
                purchase.branchId !==
                payload.branchId
            ) {
                throw new ApiError(
                    "Selected purchase invoice belongs to another branch",
                    400
                );
            }

            return purchase;
        }

        throw new ApiError(
            "Invalid source type",
            400
        );
    }

    /* ========================================================
     * GET INVOICES
     *
     * Returns every APPROVED invoice for Agency + Branch.
     *
     * It does NOT care whether:
     *
     * invoice is unpaid
     * invoice is partially paid
     * invoice is fully paid
     *
     * That's intentional.
     * ======================================================== */

    static async getAgencyInvoices(
        actor: any,
        query: {
            agencyId?: string;
            branchId?: string;
            sourceType?: DebitCreditNoteSourceType;
            search?: string;
        }
    ) {
        if (!actor?.id) {
            throw new ApiError(
                "Unauthorized",
                401
            );
        }

        /* ============================================================
         * VALIDATE SOURCE TYPE
         * ============================================================ */

        if (
            !query.sourceType ||
            !Object.values(
                DebitCreditNoteSourceType
            ).includes(query.sourceType)
        ) {
            throw new ApiError(
                "Valid source type is required",
                400
            );
        }

        const agencyId =
            query.agencyId?.trim() || undefined;

        const search =
            query.search?.trim() || undefined;

        /* ============================================================
         * RESOLVE BRANCH
         *
         * RESTRICTED USER:
         * Always actor.branchId
         *
         * ALL ACCESS USER:
         * branchId provided -> filter branch
         * branchId missing  -> all branches
         * ============================================================ */

        let branchId: string | undefined;

        if (
            actor.branchAccessType === "ALL"
        ) {
            branchId =
                query.branchId?.trim() ||
                undefined;

        } else {

            if (!actor.branchId) {
                throw new ApiError(
                    "Actor branch is not configured",
                    400
                );
            }

            branchId =
                actor.branchId;
        }

        /* ============================================================
         * PURCHASE
         * ============================================================ */

        if (
            query.sourceType ===
            DebitCreditNoteSourceType.PURCHASE
        ) {

            const purchases =
                await prisma.purchase.findMany({

                    where: {

                        status:
                            PurchaseStatus.APPROVED,

                        ...(branchId && {
                            branchId
                        }),

                        ...(agencyId && {
                            agencyId
                        }),

                        ...(search && {

                            OR: [

                                /* Invoice search */

                                {
                                    invoiceNo: {
                                        contains:
                                            search,

                                        mode:
                                            "insensitive"
                                    }
                                },

                                /* Agency search */

                                {
                                    agency: {
                                        name: {
                                            contains:
                                                search,

                                            mode:
                                                "insensitive"
                                        }
                                    }
                                }

                            ]

                        })

                    },

                    select: {

                        id: true,

                        invoiceNo: true,

                        invoiceDate: true,

                        grandTotal: true,

                        status: true,

                        remarks: true,

                        otherReference: true,

                        agency: {

                            select: {
                                id: true,
                                name: true,
                                gstin: true,
                                stateCode: true
                            }

                        },

                        branch: {

                            select: {
                                id: true,
                                name: true,
                                code: true,
                                gstin: true,
                                stateCode: true
                            }

                        }

                    },

                    orderBy: [
                        {
                            agency: {
                                name: "asc"
                            }
                        },
                        {
                            invoiceDate: "desc"
                        }
                    ]

                });

            return purchases.map(
                purchase => ({

                    id:
                        purchase.id,

                    sourceType:
                        DebitCreditNoteSourceType.PURCHASE,

                    invoiceNo:
                        purchase.invoiceNo,

                    invoiceDate:
                        purchase.invoiceDate,

                    grandTotal:
                        purchase.grandTotal,

                    status:
                        purchase.status,

                    narration:
                        purchase.remarks ??
                        purchase.otherReference ??
                        null,

                    agency:
                        purchase.agency,

                    branch:
                        purchase.branch

                })
            );
        }

        /* ============================================================
         * SALE
         * ============================================================ */

        const sales =
            await prisma.sale.findMany({

                where: {

                    status:
                        SalesStatus.APPROVED,

                    ...(branchId && {
                        branchId
                    }),

                    ...(agencyId && {
                        agencyId
                    }),

                    ...(search && {

                        OR: [

                            /* Invoice search */

                            {
                                invoiceNo: {
                                    contains:
                                        search,

                                    mode:
                                        "insensitive"
                                }
                            },

                            /* Agency search */

                            {
                                agency: {
                                    name: {
                                        contains:
                                            search,

                                        mode:
                                            "insensitive"
                                    }
                                }
                            }

                        ]

                    })

                },

                select: {

                    id: true,

                    invoiceNo: true,

                    invoiceDate: true,

                    grandTotal: true,

                    status: true,

                    remarks: true,

                    otherReference: true,

                    agency: {

                        select: {
                            id: true,
                            name: true,
                            gstin: true,
                            stateCode: true
                        }

                    },

                    branch: {

                        select: {
                            id: true,
                            name: true,
                            code: true,
                            gstin: true,
                            stateCode: true
                        }

                    }

                },

                orderBy: [
                    {
                        agency: {
                            name: "asc"
                        }
                    },
                    {
                        invoiceDate: "desc"
                    }
                ]

            });

        return sales.map(
            sale => ({

                id:
                    sale.id,

                sourceType:
                    DebitCreditNoteSourceType.SALE,

                invoiceNo:
                    sale.invoiceNo,

                invoiceDate:
                    sale.invoiceDate,

                grandTotal:
                    sale.grandTotal,

                status:
                    sale.status,

                narration:
                    sale.remarks ??
                    sale.otherReference ??
                    null,

                agency:
                    sale.agency,

                branch:
                    sale.branch

            })
        );
    }

    /* ========================================================
     * CREATE NOTE
     *
     * Only creates PENDING document.
     *
     * NO outstanding update.
     * NO ledger posting.
     * NO voucher.
     * ======================================================== */

    static async createNote(
        actor: any,
        payload: CreateNotePayload
    ) {

        await this.ensurePermission(
            actor,
            "SALE:WRITE"
        );

        if (
            !payload.agencyId ||
            !payload.branchId
        ) {
            throw new ApiError(
                "Agency ID and Branch ID are required",
                400
            );
        }

        this.validateBranchAccess(
            actor,
            payload.branchId
        );

        if (
            !payload.type ||
            !Object.values(
                DebitCreditNoteType
            ).includes(payload.type)
        ) {
            throw new ApiError(
                "Valid note type is required",
                400
            );
        }

        if (
            !payload.sourceType ||
            !Object.values(
                DebitCreditNoteSourceType
            ).includes(payload.sourceType)
        ) {
            throw new ApiError(
                "Valid source type is required",
                400
            );
        }

        const particulars = this.normalizeParticulars(
            payload.particulars,
            { requirePositiveAmount: Boolean(payload.importKey) }
        );
        const amounts = this.resolveNoteAmounts(payload, particulars);

        return prisma.$transaction(
            async tx => {

                await this.validateInvoiceContext(
                    tx,
                    payload
                );

                return tx.debitCreditNote.create({
                    data: {
                        noteNo:
                            payload.noteNo?.trim() || this.generateNoteNo(payload.type),

                        importKey:
                            payload.importKey || null,

                        categoryPath:
                            payload.categoryPath?.trim() || null,

                        accountingEntryType:
                            payload.accountingEntryType || null,

                        type:
                            payload.type,

                        sourceType:
                            payload.sourceType,

                        agencyId:
                            payload.agencyId,

                        branchId:
                            payload.branchId,

                        saleId:
                            payload.sourceType ===
                            DebitCreditNoteSourceType.SALE
                                ? payload.saleId
                                : null,

                        purchaseId:
                            payload.sourceType ===
                            DebitCreditNoteSourceType.PURCHASE
                                ? payload.purchaseId
                                : null,

                        purchaseVoucherType:
                            payload.sourceType === DebitCreditNoteSourceType.PURCHASE
                                ? payload.purchaseVoucherType || null
                                : null,

                        noteDate:
                            payload.noteDate
                                ? new Date(
                                    payload.noteDate
                                )
                                : new Date(),

                        narration:
                            payload.narration?.trim() ||
                            null,

                        gstPercent: amounts.gstPercent,
                        taxableAmount: amounts.taxableAmount,
                        cgstAmount: amounts.cgstAmount,
                        sgstAmount: amounts.sgstAmount,
                        igstAmount: amounts.igstAmount,

                        totalAmount: amounts.totalAmount,

                        status:
                            DebitCreditNoteStatus.PENDING,

                        createdById:
                            actor.id,

                        particulars: {
                            create: amounts.particulars
                        }
                    },

                    include:
                        includeNoteDetails
                });
            }
        );
    }

    /* ========================================================
     * UPDATE NOTE (PENDING drafts only)
     *
     * Same amount rules as create. Imported notes (`importKey`) keep
     * particulars-based totals. Approved/rejected notes cannot be edited.
     * ======================================================== */

    static async updateNote(
        actor: any,
        noteId: string,
        payload: UpdateNotePayload
    ) {
        await this.ensurePermission(actor, "SALE:WRITE");

        if (!noteId) {
            throw new ApiError("Note ID is required", 400);
        }

        return prisma.$transaction(async tx => {
            const existing = await tx.debitCreditNote.findUnique({
                where: { id: noteId },
                include: { particulars: true }
            });

            if (!existing) {
                throw new ApiError("Debit/Credit note not found", 404);
            }

            this.validateBranchAccess(actor, existing.branchId);

            if (existing.status !== DebitCreditNoteStatus.PENDING) {
                throw new ApiError(
                    "Only pending Debit/Credit notes can be updated",
                    400
                );
            }

            const type = payload.type ?? existing.type;
            const sourceType = payload.sourceType ?? existing.sourceType;
            const agencyId = payload.agencyId ?? existing.agencyId;
            const branchId = payload.branchId ?? existing.branchId;

            if (!agencyId || !branchId) {
                throw new ApiError("Agency ID and Branch ID are required", 400);
            }

            this.validateBranchAccess(actor, branchId);

            if (!Object.values(DebitCreditNoteType).includes(type)) {
                throw new ApiError("Valid note type is required", 400);
            }

            if (!Object.values(DebitCreditNoteSourceType).includes(sourceType)) {
                throw new ApiError("Valid source type is required", 400);
            }

            const saleId = sourceType === DebitCreditNoteSourceType.SALE
                ? (payload.saleId !== undefined ? payload.saleId : existing.saleId)
                : null;
            const purchaseId = sourceType === DebitCreditNoteSourceType.PURCHASE
                ? (payload.purchaseId !== undefined ? payload.purchaseId : existing.purchaseId)
                : null;

            await this.validateInvoiceContext(tx, {
                agencyId,
                branchId,
                sourceType,
                saleId: saleId || undefined,
                purchaseId: purchaseId || undefined
            });

            const particularsInput = payload.particulars
                ?? existing.particulars.map(item => ({
                    description: item.description,
                    amount: Number(item.amount),
                    entryType: item.entryType || undefined
                }));

            const particulars = this.normalizeParticulars(
                particularsInput,
                { requirePositiveAmount: Boolean(existing.importKey) }
            );

            const amounts = this.resolveNoteAmounts(
                {
                    importKey: existing.importKey,
                    gstPercent: payload.gstPercent !== undefined
                        ? payload.gstPercent
                        : Number(existing.gstPercent),
                    taxableAmount: payload.taxableAmount !== undefined
                        ? payload.taxableAmount
                        : Number(existing.taxableAmount),
                    cgstAmount: payload.cgstAmount !== undefined
                        ? payload.cgstAmount
                        : Number(existing.cgstAmount),
                    sgstAmount: payload.sgstAmount !== undefined
                        ? payload.sgstAmount
                        : Number(existing.sgstAmount),
                    igstAmount: payload.igstAmount !== undefined
                        ? payload.igstAmount
                        : Number(existing.igstAmount)
                },
                particulars
            );

            await tx.debitCreditNoteParticular.deleteMany({
                where: { noteId: existing.id }
            });

            return tx.debitCreditNote.update({
                where: { id: existing.id },
                data: {
                    noteNo: payload.noteNo?.trim() || existing.noteNo,
                    categoryPath: payload.categoryPath !== undefined
                        ? (payload.categoryPath?.trim() || null)
                        : existing.categoryPath,
                    accountingEntryType: payload.accountingEntryType !== undefined
                        ? payload.accountingEntryType
                        : existing.accountingEntryType,
                    type,
                    sourceType,
                    agencyId,
                    branchId,
                    saleId,
                    purchaseId,
                    purchaseVoucherType: sourceType === DebitCreditNoteSourceType.PURCHASE
                        ? (payload.purchaseVoucherType !== undefined
                            ? payload.purchaseVoucherType
                            : existing.purchaseVoucherType)
                        : null,
                    noteDate: payload.noteDate
                        ? new Date(payload.noteDate)
                        : existing.noteDate,
                    narration: payload.narration !== undefined
                        ? (payload.narration?.trim() || null)
                        : existing.narration,
                    gstPercent: amounts.gstPercent,
                    taxableAmount: amounts.taxableAmount,
                    cgstAmount: amounts.cgstAmount,
                    sgstAmount: amounts.sgstAmount,
                    igstAmount: amounts.igstAmount,
                    totalAmount: amounts.totalAmount,
                    particulars: {
                        create: amounts.particulars
                    }
                },
                include: includeNoteDetails
            });
        });
    }

    /* ========================================================
     * OUTSTANDING EFFECT
     *
     * AgencyOutstanding semantics in your project:
     *
     * DEBIT  = payable / amount due
     * CREDIT = receivable
     *
     * PURCHASE:
     *
     * Debit Note:
     * vendor payable decreases
     * => CREDIT adjustment
     *
     * Credit Note:
     * vendor payable increases
     * => DEBIT adjustment
     *
     *
     * SALE:
     *
     * Debit Note:
     * customer receivable increases
     * => CREDIT adjustment
     *
     * Credit Note:
     * customer receivable decreases
     * => DEBIT adjustment
     * ======================================================== */

    private static resolveOutstandingType(
        sourceType: DebitCreditNoteSourceType,
        noteType: DebitCreditNoteType,
        accountingEntryType?: EntryType | null
    ): OutstandingType {

        // Imported notes may explicitly carry the Excel adjustment side.
        // That side determines the outstanding movement when supplied.
        if (accountingEntryType) {
            return accountingEntryType === EntryType.DEBIT
                ? OutstandingType.DEBIT
                : OutstandingType.CREDIT;
        }

        /**
         * SALE
         *
         * Debit Note:
         * Customer owes us MORE
         * => receivable increases
         * => CREDIT
         *
         * Credit Note:
         * Customer owes us LESS
         * => receivable decreases
         * => DEBIT offsets CREDIT
         */

        if (
            sourceType ===
            DebitCreditNoteSourceType.SALE
        ) {
            return noteType ===
                DebitCreditNoteType.DEBIT_NOTE
                ? OutstandingType.CREDIT
                : OutstandingType.DEBIT;
        }

        /**
         * PURCHASE
         *
         * Debit Note:
         * We owe vendor LESS
         * => DEBIT payable reduced by CREDIT
         *
         * Credit Note:
         * We owe vendor MORE
         * => DEBIT payable increases
         */

        return noteType ===
            DebitCreditNoteType.DEBIT_NOTE
            ? OutstandingType.CREDIT
            : OutstandingType.DEBIT;
    }

    /* ========================================================
     * APPROVE NOTE
     *
     * Approval performs accounting effect.
     * ======================================================== */

    static async approveNote(
        actor: any,
        noteId: string,
        generatePdf = true
    ) {

        await this.ensurePermission(
            actor,
            "SALE:APPROVE"
        );

        /*
         * FIRST:
         * Complete accounting approval transaction.
         */
        const approvedNote =
            await prisma.$transaction(
                async tx => {

                    const note =
                        await tx.debitCreditNote.findUnique({
                            where: {
                                id: noteId
                            },

                            include: {
                                particulars: true
                            }
                        });

                    if (!note) {
                        throw new ApiError(
                            "Debit/Credit note not found",
                            404
                        );
                    }

                    this.validateBranchAccess(
                        actor,
                        note.branchId
                    );

                    if (
                        note.status !==
                        DebitCreditNoteStatus.PENDING
                    ) {
                        throw new ApiError(
                            "Only pending Debit/Credit notes can be approved",
                            400
                        );
                    }

                    /*
                     * Revalidate source invoice.
                     */
                    // Imported notes may be accounting-only when the source
                    // invoice is not present. In that case approval still
                    // updates the agency and posts the note voucher.
                    if (note.saleId || note.purchaseId) {
                        await this.validateInvoiceContext(
                            tx,
                            {
                                agencyId: note.agencyId,
                                branchId: note.branchId,
                                sourceType: note.sourceType,
                                saleId: note.saleId || undefined,
                                purchaseId: note.purchaseId || undefined
                            }
                        );
                    }

                    /*
                     * Lock note.
                     */
                    const lock =
                        await tx.debitCreditNote.updateMany({
                            where: {
                                id: note.id,

                                status:
                                    DebitCreditNoteStatus.PENDING
                            },

                            data: {
                                status:
                                    DebitCreditNoteStatus.APPROVED,

                                approvedById:
                                    actor.id,

                                approvedAt:
                                    new Date()
                            }
                        });

                    if (!lock.count) {
                        throw new ApiError(
                            "Debit/Credit note already processed",
                            409
                        );
                    }

                    /*
                     * Update AgencyOutstanding.
                     */
                    // A note can contain both debit and credit particulars.
                    // Apply each side independently so the outstanding
                    // record reflects the actual journal lines.
                    const defaultEntryType = note.accountingEntryType || (
                        note.type === DebitCreditNoteType.DEBIT_NOTE
                            ? EntryType.CREDIT
                            : EntryType.DEBIT
                    );
                    const debitAmount = note.particulars
                        .filter(particular =>
                            ((particular as any).entryType || defaultEntryType) === EntryType.DEBIT
                        )
                        .reduce((sum, particular) => sum + Number(particular.amount), 0);
                    const creditAmount = note.particulars
                        .filter(particular =>
                            ((particular as any).entryType || defaultEntryType) === EntryType.CREDIT
                        )
                        .reduce((sum, particular) => sum + Number(particular.amount), 0);

                    for (const [entryType, entryAmount] of [
                        [EntryType.DEBIT, debitAmount],
                        [EntryType.CREDIT, creditAmount]
                    ] as const) {
                        if (!note.agencyId || entryAmount <= 0) continue;
                        await TransactionService.updatePersistentOutstanding(
                            tx,
                            note.agencyId,
                            note.branchId,
                            entryAmount,
                            entryType === EntryType.DEBIT
                                ? OutstandingType.DEBIT
                                : OutstandingType.CREDIT,
                            "ADD"
                        );
                    }

                    /*
                     * Post accounting voucher / ledger.
                     */
                    const voucher =
                        await LedgerService
                            .postDebitCreditNoteApproval(
                                tx,
                                note.id
                            );

                    /*
                     * Attach voucher.
                     */
                    return tx.debitCreditNote.update({
                        where: {
                            id: note.id
                        },

                        data: {
                            voucherId:
                                voucher.id
                        },

                        include:
                            includeNoteDetails
                    });
                }
            );

        /*
         * Transaction has COMMITTED here.
         *
         * Now generate PDF.
         */
        // Accounting-only imported notes can be approved and posted without a
        // source invoice, but the invoice-based PDF template cannot render
        // without sale/purchase details.
        if (
            !approvedNote.agencyId ||
            !approvedNote.sale && !approvedNote.purchase ||
            !generatePdf
        ) {
            return { note: approvedNote, pdf: null };
        }

        const setting =
            await prisma.setting.findFirst();

        const templateData =
            DebitCreditNoteMapper.map(
                approvedNote,
                setting
            );

        const pdf =
            await DebitCreditNoteRenderer
                .generatePdf(
                    templateData
                );

        return {
            note: approvedNote,
            pdf
        };
    }

    /**
     * Approve accounting-only purchase notes through the normal approval
     * workflow. This deliberately does not perform a direct SQL status update:
     * approval must also create the voucher, update outstanding, and make the
     * entry visible to ledger/trial-balance reports.
     */
    static async approvePendingWithoutPurchase(actor: any) {
        await this.ensurePermission(actor, "SALE:APPROVE");

        const pendingNotes = await prisma.debitCreditNote.findMany({
            where: {
                status: DebitCreditNoteStatus.PENDING,
                sourceType: DebitCreditNoteSourceType.PURCHASE,
                purchaseId: null
            },
            select: { id: true }
        });

        const approved: string[] = [];
        const failed: Array<{ id: string; error: string }> = [];

        for (const pendingNote of pendingNotes) {
            try {
                await this.approveNote(actor, pendingNote.id, false);
                approved.push(pendingNote.id);
            } catch (error: any) {
                failed.push({
                    id: pendingNote.id,
                    error: error?.message || "Approval failed"
                });
            }
        }

        return {
            total: pendingNotes.length,
            approved: approved.length,
            failed: failed.length,
            approvedIds: approved,
            failures: failed
        };
    }

    /** Backfill accounting for notes approved before voucher posting was
     * enabled for purchase-less or agency-less notes. */
    static async repairApprovedNotesWithoutVoucher(actor: any) {
        await this.ensurePermission(actor, "SALE:APPROVE");

        const notes = await prisma.debitCreditNote.findMany({
            where: {
                status: DebitCreditNoteStatus.APPROVED,
                voucherId: null
            },
            select: { id: true }
        });

        const repaired: string[] = [];
        const failed: Array<{ id: string; error: string }> = [];

        for (const note of notes) {
            try {
                await prisma.$transaction(async tx => {
                    const current = await tx.debitCreditNote.findUnique({
                        where: { id: note.id },
                        select: { id: true, status: true, voucherId: true }
                    });
                    if (!current || current.status !== DebitCreditNoteStatus.APPROVED || current.voucherId) {
                        return;
                    }

                    const voucher = await LedgerService.postDebitCreditNoteApproval(tx, note.id);
                    await tx.debitCreditNote.update({
                        where: { id: note.id, voucherId: null },
                        data: { voucherId: voucher.id }
                    });
                });
                repaired.push(note.id);
            } catch (error: any) {
                failed.push({ id: note.id, error: error?.message || "Repair failed" });
            }
        }

        return {
            total: notes.length,
            repaired: repaired.length,
            failed: failed.length,
            repairedIds: repaired,
            failures: failed
        };
    }

    /* ========================================================
     * REJECT NOTE
     *
     * No accounting effect.
     * ======================================================== */

    static async rejectNote(
        actor: any,
        noteId: string,
        remarks?: string
    ) {

        await this.ensurePermission(
            actor,
            "SALE:APPROVE"
        );

        const note =
            await prisma.debitCreditNote.findUnique({
                where: {
                    id: noteId
                }
            });

        if (!note) {
            throw new ApiError(
                "Debit/Credit note not found",
                404
            );
        }

        this.validateBranchAccess(
            actor,
            note.branchId
        );

        if (
            note.status !==
            DebitCreditNoteStatus.PENDING
        ) {
            throw new ApiError(
                "Only pending Debit/Credit notes can be rejected",
                400
            );
        }

        return prisma.debitCreditNote.update({
            where: {
                id: noteId
            },

            data: {
                status:
                    DebitCreditNoteStatus.REJECTED,

                approvedById:
                    actor.id,

                approvedAt:
                    new Date(),

                rejectionRemarks:
                    remarks?.trim() ||
                    null
            },

            include:
                includeNoteDetails
        });
    }

    /* ========================================================
     * GET NOTE
     * ======================================================== */

    static async getNoteById(
        actor: any,
        noteId: string
    ) {

        if (!actor?.id) {
            throw new ApiError(
                "Unauthorized",
                401
            );
        }

        const note =
            await prisma.debitCreditNote.findUnique({
                where: {
                    id: noteId
                },

                include:
                    includeNoteDetails
            });

        if (!note) {
            throw new ApiError(
                "Debit/Credit note not found",
                404
            );
        }

        this.validateBranchAccess(
            actor,
            note.branchId
        );

        return note;
    }

    /* ========================================================
     * LIST NOTES
     * ======================================================== */

    static async listNotes(
        actor: any,
        query: ListNoteQuery = {}
    ) {

        if (!actor?.id) {
            throw new ApiError(
                "Unauthorized",
                401
            );
        }

        const page =
            Math.max(
                Number(query.page) || 1,
                1
            );

        const limit =
            Math.max(
                Number(query.limit) || 10,
                1
            );

        const skip =
            (page - 1) * limit;

        const isExport =
            Boolean(query.export);

        if (
            query.type &&
            !Object.values(
                DebitCreditNoteType
            ).includes(query.type)
        ) {
            throw new ApiError(
                "Invalid note type",
                400
            );
        }

        if (
            query.status &&
            !Object.values(
                DebitCreditNoteStatus
            ).includes(query.status)
        ) {
            throw new ApiError(
                "Invalid note status",
                400
            );
        }

        if (
            query.sourceType &&
            !Object.values(
                DebitCreditNoteSourceType
            ).includes(query.sourceType)
        ) {
            throw new ApiError(
                "Invalid source type",
                400
            );
        }

        const where:
            Prisma.DebitCreditNoteWhereInput = {

            ...(query.search?.trim() && {
                OR: [
                    {
                        noteNo: {
                            contains: query.search.trim(),
                            mode: "insensitive"
                        }
                    },
                    {
                        narration: {
                            contains: query.search.trim(),
                            mode: "insensitive"
                        }
                    },
                    {
                        agency: {
                            name: {
                                contains: query.search.trim(),
                                mode: "insensitive"
                            }
                        }
                    },
                    {
                        branch: {
                            name: {
                                contains: query.search.trim(),
                                mode: "insensitive"
                            }
                        }
                    },
                    {
                        sale: {
                            is: {
                                invoiceNo: {
                                    contains: query.search.trim(),
                                    mode: "insensitive"
                                }
                            }
                        }
                    },
                    {
                        purchase: {
                            is: {
                                invoiceNo: {
                                    contains: query.search.trim(),
                                    mode: "insensitive"
                                }
                            }
                        }
                    },
                    {
                        particulars: {
                            some: {
                                description: {
                                    contains: query.search.trim(),
                                    mode: "insensitive"
                                }
                            }
                        }
                    }
                ]
            }),

            ...(query.agencyId && {
                agencyId:
                    query.agencyId
            }),

            ...(query.saleId && {
                saleId:
                    query.saleId
            }),

            ...(query.purchaseId && {
                purchaseId:
                    query.purchaseId
            }),

            ...(query.sourceType && {
                sourceType:
                    query.sourceType
            }),

            ...(query.type && {
                type:
                    query.type
            }),

            ...(query.status && {
                status:
                    query.status
            }),

            ...((query.fromDate || query.toDate) && {
                noteDate: {
                    ...(query.fromDate && { gte: query.fromDate }),
                    ...(query.toDate && { lte: query.toDate })
                }
            })
        };

        const search = query.search?.trim();
        if (search) {
            where.OR = [
                { noteNo: { contains: search, mode: "insensitive" } },
                { narration: { contains: search, mode: "insensitive" } },
                { agency: { name: { contains: search, mode: "insensitive" } } },
                { sale: { is: { invoiceNo: { contains: search, mode: "insensitive" } } } },
                { purchase: { is: { invoiceNo: { contains: search, mode: "insensitive" } } } }
            ];
        }

        if (
            actor.branchAccessType !== "ALL"
        ) {
            where.branchId =
                actor.branchId;

        } else if (query.branchId) {

            where.branchId =
                query.branchId;
        }

        const [notes, total] =
            await Promise.all([

                prisma.debitCreditNote.findMany({
                    where,

                    include:
                        includeNoteDetails,

                    orderBy: {
                        createdAt: "desc"
                    },

                    ...(isExport ? {} : { skip, take: limit })
                }),

                prisma.debitCreditNote.count({
                    where
                })
            ]);

        return {
            data: notes,

            meta: {
                page,
                limit,
                total,

                totalPages:
                    Math.ceil(
                        total / limit
                    ),

                hasNextPage:
                    page * limit < total,

                hasPreviousPage:
                    page > 1
            }
        };
    }

    static async generatePdf(
        actor: any,
        noteId: string
    ) {

        await this.ensurePermission(
            actor,
            "SALE:VIEW"
        );

        const note =
            await this.getNoteById(
                actor,
                noteId
            );

        if (
            note.status !==
            DebitCreditNoteStatus.APPROVED
        ) {
            throw new ApiError(
                "PDF can only be generated for an approved Debit/Credit note",
                400
            );
        }

        if (!note.voucherId) {
            throw new ApiError(
                "Accounting voucher is missing for this approved Debit/Credit note",
                409
            );
        }

        if (!note.sale && !note.purchase) {
            throw new ApiError(
                "PDF is unavailable for an accounting-only Debit/Credit note without a source invoice",
                400
            );
        }

        const setting =
            await prisma.setting.findFirst();

        const templateData =
            DebitCreditNoteMapper.map(
                note,
                setting
            );

        const pdf =
            await DebitCreditNoteRenderer
                .generatePdf(
                    templateData
                );

        return {
            pdf,
            note
        };
    }
}
