export interface CreateJournalHeadDto {

    name: string;

    type: "INWARD" | "OUTWARD" | "BOTH";

    headType?: "PARENT" | "SUBHEAD";

    parentId?: string | null;

    groupCode?: string;

}

export interface CreateJournalCategoryDto {
    name: string;
    isActive?: boolean;
    journalHeadId?: string | null;
}

export interface UpdateJournalCategoryDto {
    name?: string;
    isActive?: boolean;
    journalHeadId?: string | null;
}

export interface UpdateJournalHeadDto {

    name?: string;

    type?: "INWARD" | "OUTWARD" | "BOTH";

    headType?: "PARENT" | "SUBHEAD";

    parentId?: string | null;

    isActive?: boolean;

}

import {
    EntryType,
    JournalDirection,
    JournalHeadType,
    JournalStatus,
    LedgerNature,
    LedgerType,
    PaymentMode,
    PaymentType,
    VoucherType
} from "@prisma/client";

export interface CreateJournalDto {

    branchId: string;

    agencyId?: string;

    journalHeadId?: string;

    categoryId?: string | null;

    direction?: JournalDirection;

    type?: JournalDirection;

    saleId?: string;

    amount: number;

    cgstAmount?: number;

    sgstAmount?: number;

    igstAmount?: number;

    importKey?: string;
    categoryPath?: string;

    paymentMode: PaymentMode;

    paymentThrough?: PaymentType;

    remarks?: string;

    journalDate?: Date;

}

export interface UpdateJournalDto {

    branchId?: string;

    agencyId?: string | null;

    journalHeadId?: string;

    categoryId?: string | null;

    direction?: JournalDirection | null;

    type?: JournalDirection | null;

    amount?: number;

    cgstAmount?: number | null;

    sgstAmount?: number | null;

    igstAmount?: number | null;

    paymentMode?: PaymentMode;

    paymentThrough?: PaymentType;

    remarks?: string;

    journalDate?: Date;

}

import { prisma } from "../../config/db";
import { ApiError } from "../../core/middleware/errorHandler";
import { LedgerService } from "../accounting/ledger/ledger.service";

export class JournalService {

    private static async getPaymentLedger(
        tx: any,
        branchId: string,
        paymentThrough?: PaymentType
    ) {

        if (paymentThrough === PaymentType.CASH) {

            let ledger = await tx.ledger.findFirst({
                where: {
                    category: LedgerType.CASH,
                    branchId,
                    isActive: true
                }
            });

            if (!ledger) {

                try {
                    ledger = await LedgerService.getOrCreateLedger(tx, {
                        code: `CASH-JOURNAL-${branchId.slice(0, 8).toUpperCase()}`,
                        name: "Cash-in-Hand",
                        category: LedgerType.CASH,
                        groupCode: "CASH_IN_HAND",
                        nature: LedgerNature.DEBIT,
                        branchId
                    });
                    
                } catch (error) {
                    console.error("Error creating CASH ledger:", error);
                }
            }

            return ledger;
        }

        let ledger = await tx.ledger.findFirst({

            where: {

                category: LedgerType.BANK,

                branchId,

                isActive: true

            }

        });

        if (!ledger) {

            try {

                ledger = await LedgerService.getOrCreateLedger(tx, {

                    code: `BANK-JOURNAL-${branchId.slice(0, 8).toUpperCase()}`,

                    name: "Bank Accounts",

                    category: LedgerType.BANK,

                    groupCode: "BANK_ACCOUNTS",

                    nature: LedgerNature.DEBIT,

                    branchId

                });

            } catch (error) {

                console.error("Error creating BANK ledger:", error);

            }

        }

        return ledger;

    }

    static async createJournalHead(
        actor: any,
        dto: CreateJournalHeadDto
    ) {

        const headType = dto.headType ?? "PARENT";
        const parentId = dto.parentId ?? null;
        const type = dto.type;

        if (!type || !["INWARD", "OUTWARD", "BOTH"].includes(type)) {
            throw new ApiError(
                "Journal head type is required (INWARD, OUTWARD, or BOTH).",
                400
            );
        }

        if (headType === "SUBHEAD" && !parentId) {
            throw new ApiError("parentId is required for a SUBHEAD.", 400);
        }

        if (headType === "PARENT" && parentId) {
            throw new ApiError("PARENT journal heads cannot have a parent.", 400);
        }

        if (parentId) {
            const parent = await prisma.journalHead.findUnique({
                where: { id: parentId }
            });

            if (!parent) {
                throw new ApiError("Parent journal head not found.", 404);
            }
        }

        const exists =
            await prisma.journalHead.findFirst({

                where: {

                    name: {

                        equals: dto.name.trim(),

                        mode: "insensitive"

                    },

                    parentId,
                    headType

                },

                include: {
                    ledger: true,
                    parent: true,
                    children: true
                }

            });

        if (exists) return exists;

        // Journal-head creation may be retried during imports. Reuse the
        // existing Journal ledger instead of asking createLedgerMaster to
        // create the same generated ledger code again.
        const existingLedger = await prisma.ledger.findFirst({
            where: {
                category: LedgerType.JOURNAL,
                name: {
                    equals: dto.name.trim(),
                    mode: "insensitive"
                }
            }
        });

        const ledger = existingLedger ||
            await LedgerService.createLedgerMaster(actor, {

                name: dto.name.trim(),

                category: LedgerType.JOURNAL,

                groupCode:
                    dto.groupCode ??
                    (type === "INWARD" || type === "BOTH"
                        ? "INDIRECT_INCOME"
                        : "INDIRECT_EXPENSE")

            });

        return prisma.journalHead.create({

            data: {

                name: dto.name.trim(),

                headType,
                parentId,
                type,

                ledgerId: ledger.id

            },

            include: {

                ledger: true,
                parent: true,
                children: true

            }

        });

    }

    static async updateJournalHead(

        id: string,

        dto: UpdateJournalHeadDto

    ) {

        const head =
            await prisma.journalHead.findUnique({

                where: {
                    id
                }

            });

        if (!head) {

            throw new Error(
                "Journal Head not found."
            );

        }

        if (dto.name) {

            const duplicate =
                await prisma.journalHead.findFirst({

                    where: {

                        id: {
                            not: id
                        },

                        name: {

                            equals: dto.name,

                            mode: "insensitive"

                        }

                    }

                });

            if (duplicate) {

                throw new Error(
                    "Journal Head already exists."
                );

            }

        }

        const nextParentId = dto.parentId !== undefined
            ? dto.parentId
            : head.parentId;
        const nextHeadType = dto.headType ??
            (dto.parentId !== undefined
                ? (nextParentId ? "SUBHEAD" : "PARENT")
                : head.headType);

        if (nextHeadType === "SUBHEAD" && !nextParentId) {
            throw new ApiError("parentId is required for a SUBHEAD.", 400);
        }

        if (nextHeadType === "PARENT" && nextParentId) {
            throw new ApiError("PARENT journal heads cannot have a parent.", 400);
        }

        if (nextParentId === id) {
            throw new ApiError("A journal head cannot be its own parent.", 400);
        }

        if (
            dto.type !== undefined &&
            !["INWARD", "OUTWARD", "BOTH"].includes(dto.type)
        ) {
            throw new ApiError(
                "Journal head type must be INWARD, OUTWARD, or BOTH.",
                400
            );
        }

        if (nextParentId) {
            let parentId: string | null = nextParentId;
            while (parentId) {
                const parent = await prisma.journalHead.findUnique({
                    where: { id: parentId },
                    select: { id: true, parentId: true }
                });

                if (!parent) {
                    throw new ApiError("Parent journal head not found.", 404);
                }

                if (parent.id === id) {
                    throw new ApiError("A journal head cannot be moved under its own descendant.", 400);
                }

                parentId = parent.parentId;
            }
        }

        return prisma.journalHead.update({
            where: { id },
            data: {
                name: dto.name,
                type: dto.type,
                headType: nextHeadType,
                parentId: nextParentId,
                isActive: dto.isActive
            },
            include: {
                ledger: true
                , parent: true
                , children: true
            }
        });

    }

    static async deleteJournalHead(
        id: string
    ) {

        const used =
            await prisma.journal.findFirst({

                where: {

                    journalHeadId: id

                }

            });

        if (used) {

            throw new Error(

                "Journal Head is already used in Journals."

            );

        }

        return prisma.journalHead.delete({

            where: {

                id

            }

        });

    }

    static async getJournalHeadById(
        id: string
    ) {

        const journalHead =
            await prisma.journalHead.findUnique({

                where: {

                    id

                },

                include: {

                    ledger: true,
                    parent: true,
                    children: true

                }

            });

        if (!journalHead) {

            throw new Error(
                "Journal Head not found."
            );

        }

        return journalHead;

    }

    static async listJournalHeads(
        params: {

            search?: string;

            type?: "INWARD" | "OUTWARD" | "BOTH";

            headType?: "PARENT" | "SUBHEAD";

            parentId?: string;

            isActive?: boolean;

        }
    ) {

        const {

            search,

            type,

            headType,

            parentId,

            isActive

        } = params;

        return prisma.journalHead.findMany({

            where: {

                ...(search && {

                    name: {

                        contains: search,

                        mode: "insensitive"

                    }

                }),

                ...(type && {

                    type

                }),

                ...(headType && { headType }),

                ...(parentId && { parentId }),

                ...(isActive !== undefined && {

                    isActive

                })

            },

            include: {

                ledger: {

                    select: {

                        id: true,

                        code: true,

                        name: true,

                        category: true,

                        nature: true

                    }

                },

                parent: true,
                children: true

            },

            orderBy: {

                name: "asc"

            }

        });

    }

    /** ------------ JOURNAL SERVICE ------------- */
    static async createJournalCategory(
        actor: any,
        dto: CreateJournalCategoryDto
    ) {
        if (!actor?.id) throw new ApiError("Unauthorized", 401);

        const name = dto.name?.trim();
        if (!name) throw new ApiError("Category name is required.", 400);

        const exists = await prisma.journalCategory.findFirst({
            where: {
                name: { equals: name, mode: "insensitive" },
                journalHeadId: dto.journalHeadId ?? null
            }
        });
        if (exists) throw new ApiError("Journal category already exists.", 409);

        if (dto.journalHeadId) {
            const journalHead = await prisma.journalHead.findUnique({
                where: { id: dto.journalHeadId }
            });
            if (!journalHead) throw new ApiError("Journal head not found.", 404);
            // Categories may link to either a PARENT (main head) or a SUBHEAD.
        }

        return prisma.journalCategory.create({
            data: {
                name,
                isActive: dto.isActive ?? true,
                journalHeadId: dto.journalHeadId ?? null
            },
            include: { journalHead: { include: { parent: true } } }
        });
    }

    static async updateJournalCategory(
        actor: any,
        id: string,
        dto: UpdateJournalCategoryDto
    ) {
        if (!actor?.id) throw new ApiError("Unauthorized", 401);

        const existing = await prisma.journalCategory.findUnique({ where: { id } });
        if (!existing) throw new ApiError("Journal category not found.", 404);

        const name = dto.name?.trim();
        if (name) {
            const duplicate = await prisma.journalCategory.findFirst({
                where: {
                    id: { not: id },
                    name: { equals: name, mode: "insensitive" }
                }
            });
            if (duplicate) throw new ApiError("Journal category already exists.", 409);
        }

        if (dto.journalHeadId) {
            const journalHead = await prisma.journalHead.findUnique({
                where: { id: dto.journalHeadId }
            });
            if (!journalHead) throw new ApiError("Journal head not found.", 404);
            // Categories may link to either a PARENT (main head) or a SUBHEAD.
        }

        return prisma.journalCategory.update({
            where: { id },
            data: {
                ...(name !== undefined ? { name } : {}),
                ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
                ...(dto.journalHeadId !== undefined
                    ? { journalHeadId: dto.journalHeadId }
                    : {})
            },
            include: { journalHead: { include: { parent: true } } }
        });
    }

    static async listJournalCategories(params?: {
        search?: string;
        isActive?: boolean;
        journalHeadId?: string;
    }) {
        return prisma.journalCategory.findMany({
            where: {
                ...(params?.search && {
                    name: { contains: params.search, mode: "insensitive" }
                }),
                ...(params?.isActive !== undefined ? { isActive: params.isActive } : {}),
                ...(params?.journalHeadId
                    ? { journalHeadId: params.journalHeadId }
                    : {})
            },
            include: { journalHead: { include: { parent: true } } },
            orderBy: { name: "asc" }
        });
    }

    static async getJournalCategoryById(id: string) {
        const category = await prisma.journalCategory.findUnique({
            where: { id },
            include: {
                journalHead: { include: { parent: true } },
                journals: { select: { id: true } }
            }
        });
        if (!category) throw new ApiError("Journal category not found.", 404);
        return category;
    }

    static async createJournal(
        actor: any,
        dto: CreateJournalDto
    ) {

        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const category = dto.categoryId
            ? await prisma.journalCategory.findUnique({
                where: { id: dto.categoryId }
            })
            : null;

        if (dto.categoryId && !category) {
            throw new ApiError("Journal category not found.", 404);
        }

        if (category && !category.isActive) {
            throw new ApiError("Journal category is disabled.", 400);
        }

        const resolvedJournalHeadId =
            category?.journalHeadId ?? dto.journalHeadId;

        if (!resolvedJournalHeadId) {
            throw new ApiError(
                "Select a category linked to a journal head or provide journalHeadId.",
                400
            );
        }

        if (
            category?.journalHeadId &&
            dto.journalHeadId &&
            category.journalHeadId !== dto.journalHeadId
        ) {
            throw new ApiError(
                "Selected category is linked to a different journal head.",
                400
            );
        }

        const [
            branch,
            journalHead,
            agency
        ] = await Promise.all([

            prisma.branch.findUnique({
                where: {
                    id: dto.branchId
                }
            }),

            prisma.journalHead.findUnique({
                where: {
                    id: resolvedJournalHeadId
                },
                include: {
                    ledger: true
                }
            }),

            dto.agencyId
                ? prisma.agency.findUnique({
                    where: { id: dto.agencyId }
                })
                : null

        ]);

        if (!branch) {
            throw new ApiError(
                "Branch not found.",
                404
            );
        }

        if (!journalHead) {
            throw new ApiError(
                "Journal Head not found.",
                404
            );
        }

        const direction =
            dto.direction ??
            dto.type ??
            (journalHead.type === JournalHeadType.INWARD
                ? JournalDirection.INWARD
                : journalHead.type === JournalHeadType.OUTWARD
                    ? JournalDirection.OUTWARD
                    : undefined);

        if (!direction) {
            throw new ApiError(
                "direction is required (INWARD or OUTWARD).",
                400
            );
        }

        // INWARD vouchers may use INWARD or BOTH heads; OUTWARD may use OUTWARD or BOTH.
        if (
            !journalHead.type ||
            (journalHead.type !== JournalHeadType.BOTH &&
                journalHead.type !== direction)
        ) {
            throw new ApiError(
                `Selected journal head type (${journalHead.type ?? "unset"}) is not valid for ${direction} vouchers. Use a ${direction} or BOTH head.`,
                400
            );
        }

        if (dto.agencyId && !agency) {
            throw new ApiError("Agency not found.", 404);
        }

        if (
            dto.amount <= 0
        ) {
            throw new ApiError(
                "Amount must be greater than zero.",
                400
            );
        }

        return prisma.journal.create({

            data: {

                branchId:
                    dto.branchId,

                agencyId:
                    dto.agencyId ?? null,

                journalHeadId:
                    resolvedJournalHeadId,

                categoryId:
                    dto.categoryId ?? null,

                saleId:
                    dto.saleId ?? null,

                paymentMode:
                    dto.paymentMode,

                paymentThrough:
                    dto.paymentThrough,

                importKey:
                    dto.importKey ?? null,

                categoryPath:
                    dto.categoryPath?.trim() || null,

                amount:
                    dto.amount,

                direction,

                cgstAmount:
                    dto.cgstAmount ?? null,

                sgstAmount:
                    dto.sgstAmount ?? null,

                igstAmount:
                    dto.igstAmount ?? null,

                remarks:
                    dto.remarks,

                journalDate:
                    dto.journalDate ??
                    new Date(),

                status:
                    "PENDING",

                createdById:
                    actor.id

            },

            include: {

                branch: true,

                agency: true,

                category: true,

                journalHead: {
                    include: {
                        ledger: true
                    }
                },

                createdBy: {
                    select: {
                        id: true,
                        name: true
                    }
                }
            }

        });

    }

    static async updateJournal(
        actor: any,
        id: string,
        dto: UpdateJournalDto
    ) {

        if (!actor?.id) {

            throw new ApiError(
                "Unauthorized",
                401
            );

        }

        const journal =
            await prisma.journal.findUnique({

                where: {
                    id
                },

                include: {
                    journalHead: true,
                    category: true
                }

            });

        if (!journal) {

            throw new ApiError(
                "Journal not found.",
                404
            );

        }

        if (
            journal.status !== "PENDING"
        ) {

            throw new ApiError(

                "Approved Journal cannot be modified.",

                400

            );

        }

        if (
            dto.branchId
        ) {

            const exists =
                await prisma.branch.findUnique({

                    where: {
                        id: dto.branchId
                    }

                });

            if (!exists) {

                throw new ApiError(
                    "Branch not found.",
                    404
                );

            }

        }

        if (dto.agencyId) {
            const agency = await prisma.agency.findUnique({
                where: { id: dto.agencyId }
            });

            if (!agency) {
                throw new ApiError("Agency not found.", 404);
            }
        }

        const category = dto.categoryId
            ? await prisma.journalCategory.findUnique({
                where: { id: dto.categoryId }
            })
            : null;

        if (dto.categoryId) {
            if (!category) throw new ApiError("Journal category not found.", 404);
            if (!category.isActive) throw new ApiError("Journal category is disabled.", 400);
        }

        const effectiveCategory = dto.categoryId === undefined
            ? journal.category
            : category;

        if (
            effectiveCategory?.journalHeadId &&
            dto.journalHeadId &&
            effectiveCategory.journalHeadId !== dto.journalHeadId
        ) {
            throw new ApiError(
                "Selected category is linked to a different journal head.",
                400
            );
        }

        const resolvedJournalHeadId =
            effectiveCategory?.journalHeadId ??
            dto.journalHeadId ??
            journal.journalHeadId;

        let journalHead = journal.journalHead;

        if (resolvedJournalHeadId !== journal.journalHeadId) {

            const head =
                await prisma.journalHead.findUnique({

                    where: {
                        id: resolvedJournalHeadId
                    }

                });

            if (!head) {

                throw new ApiError(
                    "Journal Head not found.",
                    404
                );

            }

            journalHead = head;

        }

        const direction =
            dto.direction ??
            dto.type ??
            journal.direction ??
            (journalHead.type === JournalHeadType.INWARD
                ? JournalDirection.INWARD
                : journalHead.type === JournalHeadType.OUTWARD
                    ? JournalDirection.OUTWARD
                    : undefined);

        if (!direction) {
            throw new ApiError(
                "direction is required (INWARD or OUTWARD).",
                400
            );
        }

        if (
            !journalHead.type ||
            (journalHead.type !== JournalHeadType.BOTH &&
                journalHead.type !== direction)
        ) {
            throw new ApiError(
                `Selected journal head type (${journalHead.type ?? "unset"}) is not valid for ${direction} vouchers. Use a ${direction} or BOTH head.`,
                400
            );
        }

        if (
            dto.amount !== undefined &&
            dto.amount <= 0
        ) {

            throw new ApiError(

                "Amount must be greater than zero.",

                400

            );

        }

        return prisma.journal.update({

            where: {

                id

            },

            data: {

                branchId:
                    dto.branchId,

                agencyId:
                    dto.agencyId,

                journalHeadId:
                    resolvedJournalHeadId,

                categoryId:
                    dto.categoryId,

                paymentMode:
                    dto.paymentMode,

                paymentThrough:
                    dto.paymentThrough,

                amount:
                    dto.amount,

                direction,

                cgstAmount:
                    dto.cgstAmount,

                sgstAmount:
                    dto.sgstAmount,

                igstAmount:
                    dto.igstAmount,

                remarks:
                    dto.remarks,

                journalDate:
                    dto.journalDate

            },

            include: {

                branch: true,

                agency: true,

                category: true,

                journalHead: {

                    include: {

                        ledger: true

                    }

                }

            }

        });

    }

    static async deleteJournal(journalId: string) {
        return prisma.$transaction(async (tx) => {
            const journal = await tx.journal.findUnique({
                where: { id: journalId },
                select: { id: true, voucherId: true }
            });

            if (!journal) {
                throw new ApiError("Journal not found.", 404);
            }

            await tx.journal.delete({ where: { id: journalId } });

            // A voucher created exclusively for this journal is dependent on
            // it. Deleting it also cascades its ledger entries as defined in
            // the Prisma schema. Never remove a shared voucher.
            if (journal.voucherId) {
                const remaining = await tx.voucher.findUnique({
                    where: { id: journal.voucherId },
                    select: {
                        journals: { select: { id: true }, take: 1 },
                        entries: { select: { id: true }, take: 1 },
                        transaction: { select: { id: true }, take: 1 },
                        debitCreditNotes: { select: { id: true }, take: 1 },
                        manufactures: { select: { id: true }, take: 1 }
                    }
                });

                if (remaining && !remaining.journals.length &&
                    !remaining.entries.length && !remaining.transaction.length &&
                    !remaining.debitCreditNotes.length && !remaining.manufactures.length) {
                    await tx.voucher.delete({ where: { id: journal.voucherId } });
                }
            }

            return journal;
        });
    }

    static async getJournalById(
        id: string
    ) {

        const journal =
            await prisma.journal.findUnique({

                where: {
                    id
                },

                include: {
                    branch: {
                        select: {
                            id: true,
                            code: true,
                            name: true
                        }
                    },

                    agency: true,

                    category: true,

                    journalHead: {
                        include: {
                            ledger: true,
                            parent: true,
                            children: true
                        }
                    },

                    voucher: {
                        select: {
                            id: true,
                            voucherNo: true,
                            voucherType: true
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
                    }
                }
            });

        if (!journal) {
            throw new ApiError(
                "Journal not found.",
                404
            );
        }

        return journal;

    }

    static async listJournals(
        params: {
            page?: number;
            limit?: number;
            search?: string;
            branchId?: string;
            status?: JournalStatus;
            journalHeadId?: string;
            agencyId?: string;
            categoryId?: string;
            fromDate?: Date;
            toDate?: Date;
        }
    ) {

        const {
            page = 1,
            limit = 20,
            search,
            branchId,
            status,
            journalHeadId,
            agencyId,
            categoryId,
            fromDate,
            toDate
        } = params;

        const where: any = {
            ...(branchId && {
                branchId
            }),

            ...(status && {
                status
            }),

            ...(journalHeadId && {
                journalHeadId
            }),

            ...(agencyId && {
                agencyId
            }),

            ...(categoryId && {
                categoryId
            }),

            ...(fromDate || toDate
                ? {
                    journalDate: {
                        ...(fromDate && {
                            gte: fromDate
                        }),

                        ...(toDate && {
                            lte: toDate
                        })
                    }
                }
                : {}),

            ...(search
                ? {
                    OR: [
                        {
                            voucherNo: {
                                contains: search,
                                mode: "insensitive"
                            }
                        },

                        {
                            voucher: {
                                is: {
                                    voucherNo: {
                                        contains: search,
                                        mode: "insensitive"
                                    }
                                }
                            }
                        },

                        {
                            remarks: {
                                contains: search,
                                mode: "insensitive"
                            }
                        },

                        {
                            journalHead: {
                                name: {
                                    contains: search,
                                    mode: "insensitive"
                                }
                            }
                        },

                        {
                            branch: {
                                name: {
                                    contains: search,
                                    mode: "insensitive"
                                }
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
                            category: {
                                name: {
                                    contains: search,
                                    mode: "insensitive"
                                }
                            }
                        }
                    ]
                }
            : {})
        };

        const [
            total,
            journals
        ] = await prisma.$transaction([

            prisma.journal.count({
                where
            }),

            prisma.journal.findMany({
                where,
                skip:
                    (page - 1) * limit,
                take:
                    limit,
                orderBy: {
                    journalDate: "desc"
                },

                include: {
                    branch: {
                        select: {
                            id: true,
                            code: true,
                            name: true
                        }
                    },

                    agency: true,

                    category: true,

                    journalHead: {
                        include: {
                            ledger: true,
                            parent: true,
                            children: true
                        }
                    },

                    voucher: {
                        select: {
                            id: true,
                            voucherNo: true,
                            voucherType: true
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
                }
            })
        ]);

        return {
            data: journals,
            meta: {
                page,
                limit,
                total,
                totalPages:
                    Math.ceil(total / limit)
            }

        };

    }

    static async approveJournal(
        actor: any,
        journalId: string
    ) {

        if (!actor?.id) {

            throw new ApiError(
                "Unauthorized",
                401
            );

        }

        return prisma.$transaction(async (tx) => {

            const journal =
                await tx.journal.findUnique({

                    where: {
                        id: journalId
                    },

                    include: {

                        branch: true,

                        journalHead: {

                            include: {

                                ledger: true

                            }

                        }

                    }

                });

            if (!journal) {

                throw new ApiError(
                    "Journal not found.",
                    404
                );

            }

            if (

                journal.status !== JournalStatus.PENDING

            ) {

                throw new ApiError(

                    "Journal already processed.",

                    400

                );

            }

            /**
             * Resolve Payment Ledger
             */

            const paymentLedger =
                await this.getPaymentLedger(

                    tx,

                    journal.branchId,

                    journal.paymentThrough

                );

            if (!paymentLedger) {

                throw new ApiError(

                    "Payment Ledger not configured.",

                    400

                );

            }

            /**
             * Create Voucher
             */

            const importedVoucherType = String(journal.importKey || "")
                .replace(/\s+/g, " ")
                .replace(/_/g, " ")
                .trim()
                .toUpperCase();
            const explicitImportedVoucherType =
                importedVoucherType.startsWith("OPENING BALANCE ")
                    ? VoucherType.OPENING_BALANCE
                    : importedVoucherType.startsWith("CASH RECEIPT ")
                    ? VoucherType.CASH_RECEIPT
                    : importedVoucherType.startsWith("BANK RECEIPT ")
                        ? VoucherType.BANK_RECEIPT
                        : importedVoucherType.startsWith("CASH PAYMENT ")
                            ? VoucherType.CASH_PAYMENT
                            : importedVoucherType.startsWith("BANK PAYMENT ")
                                ? VoucherType.BANK_PAYMENT
                                : null;

            const journalDirection =
                journal.direction ??
                (journal.journalHead.type === JournalHeadType.INWARD
                    ? JournalDirection.INWARD
                    : JournalDirection.OUTWARD);

            const voucher =
                await LedgerService.createVoucher(
                    {

                        voucherType: explicitImportedVoucherType ?? (
                            journalDirection === JournalDirection.OUTWARD &&
                                journal.paymentThrough === PaymentType.CASH
                                ? VoucherType.CASH_PAYMENT
                                : journalDirection === JournalDirection.OUTWARD
                                    ? VoucherType.BANK_PAYMENT
                                    : VoucherType.JOURNAL
                        ),

                        sourceId:
                            journal.id,

                        branchId:
                            journal.branchId,

                        narration:
                            journal.remarks,

                        voucherDate:
                            journal.journalDate,

                        entries:

                            journalDirection === JournalDirection.OUTWARD

                                ?

                                [

                                    {

                                        ledgerId:
                                            journal.journalHead.ledgerId,

                                        entryType:
                                            EntryType.DEBIT,

                                        amount:
                                            Number(
                                                journal.amount
                                            )

                                    },

                                    {

                                        ledgerId:
                                            paymentLedger.id,

                                        entryType:
                                            EntryType.CREDIT,

                                        amount:
                                            Number(
                                                journal.amount
                                            )

                                    }

                                ]

                                :

                                [

                                    {

                                        ledgerId:
                                            paymentLedger.id,

                                        entryType:
                                            EntryType.DEBIT,

                                        amount:
                                            Number(
                                                journal.amount
                                            )

                                    },

                                    {

                                        ledgerId:
                                            journal.journalHead.ledgerId,

                                        entryType:
                                            EntryType.CREDIT,

                                        amount:
                                            Number(
                                                journal.amount
                                            )

                                    }

                                ]

                    },
                    tx
                );

            /**
             * Approve Journal
             */

            return tx.journal.update({

                where: {

                    id: journal.id

                },

                data: {

                    status:
                        JournalStatus.APPROVED,

                    approvedById:
                        actor.id,

                    approvedAt:
                        new Date(),

                    voucherId:
                        voucher.id

                },

                include: {

                    voucher: {

                        include: {

                            entries: {

                                include: {

                                    ledger: true

                                }

                            }

                        }

                    },

                    journalHead: {

                        include: {

                            ledger: true

                        }

                    },

                    branch: true,

                    approvedBy: {

                        select: {

                            id: true,

                            name: true

                        }

                    }

                }

            });

        });

    }

    static async rejectJournal(
        actor: any,
        journalId: string,
        remarks?: string
    ) {

        if (!actor?.id) {

            throw new ApiError(
                "Unauthorized",
                401
            );

        }

        const journal =
            await prisma.journal.findUnique({

                where: {
                    id: journalId
                }

            });

        if (!journal) {

            throw new ApiError(
                "Journal not found.",
                404
            );

        }

        if (

            journal.status !== JournalStatus.PENDING

        ) {

            throw new ApiError(

                "Journal already processed.",

                400

            );

        }

        return prisma.journal.update({

            where: {

                id: journalId

            },

            data: {

                status:
                    JournalStatus.REJECTED,

                approvedById:
                    actor.id,

                approvedAt:
                    new Date(),

                remarks:
                    remarks
                        ? `${journal.remarks ?? ""}\nRejected: ${remarks}`.trim()
                        : journal.remarks

            },

            include: {

                branch: {

                    select: {

                        id: true,

                        code: true,

                        name: true

                    }

                },

                journalHead: {

                    include: {

                        ledger: true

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

            }

        });

    }

}

