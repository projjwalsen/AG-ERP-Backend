export type JournalGroupTypeValue = "ASSET" | "LIABILITY" | "EXPENSES" | "INCOME";

export interface CreateJournalHeadDto {

    name: string;

    /** Legacy direction; optional for new Group creation. */
    type?: "INWARD" | "OUTWARD" | "BOTH" | null;

    /** Primary-group classification (ASSET / LIABILITY / EXPENSES / INCOME). */
    groupType?: JournalGroupTypeValue | null;

    headType?: "PARENT" | "SUBHEAD";

    parentId?: string | null;

    groupCode?: string;

}

export interface CreateJournalCategoryDto {
    name: string;
    isActive?: boolean;
    journalHeadId?: string | null;
    isTdsApplicable?: boolean | null;
    isTcsApplicable?: boolean | null;
}

export interface UpdateJournalCategoryDto {
    name?: string;
    isActive?: boolean;
    journalHeadId?: string | null;
    isTdsApplicable?: boolean | null;
    isTcsApplicable?: boolean | null;
}

export interface UpdateJournalHeadDto {

    name?: string;

    type?: "INWARD" | "OUTWARD" | "BOTH" | null;

    groupType?: JournalGroupTypeValue | null;

    headType?: "PARENT" | "SUBHEAD";

    parentId?: string | null;

    isActive?: boolean;

}

import {
    EntryType,
    JournalDirection,
    JournalGroupType,
    JournalHeadType,
    JournalStatus,
    LedgerNature,
    LedgerType,
    PaymentMode,
    PaymentType,
    VoucherType
} from "@prisma/client";

const TYPE_CONTAINER_NAMES = new Set(["assets", "liabilities", "expenses", "income"]);

const TALLY_PRIMARY_HEADS = [
    "Branch / Divisions",
    "Capital Account",
    "Current Assets",
    "Current Liabilities",
    "Direct Expenses",
    "Fixed Assets",
    "Indirect Expenses",
    "Indirect Incomes",
    "Investments",
    "Loans (Liability)",
    "Profit & Loss A/c",
    "Purchase Accounts",
    "Sales Accounts"
];

const normalizeHeadName = (value: string) =>
    value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

const tallyHeadForType = (
    groupType: JournalGroupTypeValue | null | undefined,
    name: string
) => {
    const label = normalizeHeadName(name);
    if (groupType === "ASSET") {
        if (label.includes("fixed")) return "Fixed Assets";
        if (label.includes("invest")) return "Investments";
        return "Current Assets";
    }
    if (groupType === "LIABILITY") {
        if (label.includes("loan")) return "Loans (Liability)";
        if (label.includes("capital")) return "Capital Account";
        return "Current Liabilities";
    }
    if (groupType === "EXPENSES") {
        if (label.includes("direct")) return "Direct Expenses";
        if (label.includes("purchase")) return "Purchase Accounts";
        return "Indirect Expenses";
    }
    if (groupType === "INCOME") {
        if (label.includes("sales")) return "Sales Accounts";
        return "Indirect Incomes";
    }
    return null;
};

const parseOptionalBoolean = (value: unknown): boolean | null | undefined => {
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value === "boolean") return value;
    if (value === "true" || value === "YES" || value === "yes") return true;
    if (value === "false" || value === "NO" || value === "no") return false;
    return Boolean(value);
};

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

    isTdsApplicable?: boolean | null;
    tdsPercent?: number | null;
    tdsAmount?: number | null;
    tdsCategoryId?: string | null;
    isTcsApplicable?: boolean | null;
    tcsPercent?: number | null;
    tcsAmount?: number | null;
    tcsCategoryId?: string | null;

    /** Internal: skip auto TDS/TCS companion journals. */
    skipTaxCompanions?: boolean;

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

    isTdsApplicable?: boolean | null;
    tdsPercent?: number | null;
    tdsAmount?: number | null;
    tdsCategoryId?: string | null;
    isTcsApplicable?: boolean | null;
    tcsPercent?: number | null;
    tcsAmount?: number | null;
    tcsCategoryId?: string | null;

}

import { prisma } from "../../config/db";
import { ApiError } from "../../core/middleware/errorHandler";
import { resolveBranchFilter } from "../../core/utils/branch-filter";
import { LedgerService } from "../accounting/ledger/ledger.service";

const taxHeadNameMatches = (name: string, kind: "TDS" | "TCS") => {
    const normalized = String(name || "").toUpperCase();
    return kind === "TDS"
        ? /\bTDS\b/.test(normalized)
        : /\bTCS\b/.test(normalized);
};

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

    private static async rootLedgerGroupByName(name: string) {
        const groups = await prisma.ledgerGroup.findMany({
            where: { parentId: null },
            select: { id: true, code: true, name: true }
        });
        const key = normalizeHeadName(name);
        return groups.find((group) => normalizeHeadName(group.name) === key) || null;
    }

    /**
     * A journal type is not a Trial Balance parent. Ledgers land in the
     * selected Tally head (Current Assets, Fixed Assets, and the rest),
     * never in Assets, Liabilities, Expenses, or Income.
     */
    private static async resolveJournalLedgerGroupCode(
        dto: CreateJournalHeadDto,
        parentId: string | null
    ) {
        if (dto.groupCode) return dto.groupCode;

        if (parentId) {
            const parent = await prisma.journalHead.findUnique({
                where: { id: parentId },
                include: { ledger: { include: { group: true } } }
            });
            const group = parent?.ledger?.group;
            if (group && !TYPE_CONTAINER_NAMES.has(normalizeHeadName(group.name))) {
                return group.code;
            }
            const typed = tallyHeadForType(parent?.groupType, parent?.name || dto.name);
            const typedGroup = typed ? await this.rootLedgerGroupByName(typed) : null;
            if (typedGroup) return typedGroup.code;
        }

        const named = await this.rootLedgerGroupByName(dto.name.trim());
        if (named && !TYPE_CONTAINER_NAMES.has(normalizeHeadName(named.name))) {
            return named.code;
        }

        const typed = tallyHeadForType(dto.groupType, dto.name);
        const typedGroup = typed ? await this.rootLedgerGroupByName(typed) : null;
        if (typedGroup) return typedGroup.code;

        const fallback = dto.type === "INWARD" || dto.type === "BOTH"
            ? "Indirect Incomes"
            : "Indirect Expenses";
        const fallbackGroup = await this.rootLedgerGroupByName(fallback);
        return fallbackGroup?.code || (dto.type === "INWARD" || dto.type === "BOTH"
            ? "INDIRECT_INCOME"
            : "INDIRECT_EXPENSE");
    }

    /** The Tally primary heads are the journal parents users can classify. */
    static async ensureTallyPrimaryHeads(actor: any) {
        for (const name of TALLY_PRIMARY_HEADS) {
            const existing = await prisma.journalHead.findFirst({
                where: {
                    headType: "PARENT",
                    parentId: null,
                    name: { equals: name, mode: "insensitive" }
                },
                select: { id: true }
            });
            if (existing) continue;
            await this.createJournalHead(actor, {
                name,
                headType: "PARENT"
            });
        }
    }

    static async createJournalHead(
        actor: any,
        dto: CreateJournalHeadDto
    ) {

        const headType = dto.headType ?? "PARENT";
        const parentId = dto.parentId ?? null;
        const type = dto.type ?? null;
        const groupType =
            headType === "PARENT" ? (dto.groupType ?? null) : null;

        if (type && !["INWARD", "OUTWARD", "BOTH"].includes(type)) {
            throw new ApiError(
                "Journal head type must be INWARD, OUTWARD, or BOTH when provided.",
                400
            );
        }

        if (
            groupType &&
            !["ASSET", "LIABILITY", "EXPENSES", "INCOME"].includes(groupType)
        ) {
            throw new ApiError(
                "groupType must be ASSET, LIABILITY, EXPENSES, or INCOME when provided.",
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
            },
            include: { group: true }
        });

        const resolvedGroupCode = await this.resolveJournalLedgerGroupCode(dto, parentId);

        let ledger = existingLedger;
        const resolvedGroup = await prisma.ledgerGroup.findUnique({
            where: { code: resolvedGroupCode },
            select: { id: true }
        });
        if (
            ledger &&
            resolvedGroup &&
            ledger.group &&
            TYPE_CONTAINER_NAMES.has(normalizeHeadName(ledger.group.name)) &&
            ledger.groupId !== resolvedGroup.id
        ) {
            ledger = await prisma.ledger.update({
                where: { id: ledger.id },
                data: { groupId: resolvedGroup.id },
                include: { group: true }
            });
        }
        ledger = ledger ||
            await LedgerService.createLedgerMaster(actor, {

                name: dto.name.trim(),

                category: LedgerType.JOURNAL,

                groupCode: resolvedGroupCode

            });

        return prisma.journalHead.create({

            data: {

                name: dto.name.trim(),

                headType,
                parentId,
                type: type as JournalHeadType | null,
                groupType: groupType as JournalGroupType | null,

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
            dto.type !== null &&
            !["INWARD", "OUTWARD", "BOTH"].includes(dto.type)
        ) {
            throw new ApiError(
                "Journal head type must be INWARD, OUTWARD, or BOTH.",
                400
            );
        }

        if (
            dto.groupType !== undefined &&
            dto.groupType !== null &&
            !["ASSET", "LIABILITY", "EXPENSES", "INCOME"].includes(dto.groupType)
        ) {
            throw new ApiError(
                "groupType must be ASSET, LIABILITY, EXPENSES, or INCOME when provided.",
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

        const nextGroupType =
            nextHeadType === "SUBHEAD"
                ? null
                : dto.groupType !== undefined
                    ? dto.groupType
                    : undefined;

        return prisma.journalHead.update({
            where: { id },
            data: {
                name: dto.name,
                type: dto.type,
                ...(nextGroupType !== undefined
                    ? { groupType: nextGroupType as JournalGroupType | null }
                    : {}),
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
                journalHeadId: dto.journalHeadId ?? null,
                isTdsApplicable: parseOptionalBoolean(dto.isTdsApplicable) ?? null,
                isTcsApplicable: parseOptionalBoolean(dto.isTcsApplicable) ?? null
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

        const isTdsApplicable = parseOptionalBoolean(dto.isTdsApplicable);
        const isTcsApplicable = parseOptionalBoolean(dto.isTcsApplicable);

        return prisma.journalCategory.update({
            where: { id },
            data: {
                ...(name !== undefined ? { name } : {}),
                ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
                ...(dto.journalHeadId !== undefined
                    ? { journalHeadId: dto.journalHeadId }
                    : {}),
                ...(isTdsApplicable !== undefined
                    ? { isTdsApplicable }
                    : {}),
                ...(isTcsApplicable !== undefined
                    ? { isTcsApplicable }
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

    /**
     * Ledgers (journal categories) linked to TDS or TCS journal subheads.
     * Matches subheads whose name contains TDS/TCS, or whose parent name does.
     */
    static async listTaxCategories(kind: "TDS" | "TCS") {
        const heads = await prisma.journalHead.findMany({
            where: { isActive: true },
            include: { parent: true },
            orderBy: { name: "asc" }
        });

        const matchingHeadIds = heads
            .filter((head) => {
                const selfMatch = taxHeadNameMatches(head.name, kind);
                const parentMatch = head.parent
                    ? taxHeadNameMatches(head.parent.name, kind)
                    : false;
                return selfMatch || parentMatch;
            })
            .map((head) => head.id);

        if (matchingHeadIds.length === 0) return [];

        return prisma.journalCategory.findMany({
            where: {
                isActive: true,
                journalHeadId: { in: matchingHeadIds }
            },
            include: { journalHead: { include: { parent: true } } },
            orderBy: { name: "asc" }
        });
    }

    /**
     * Ledgers under Direct Expenses groups. A head qualifies when it, or its
     * parent, is an EXPENSES group and is not an indirect-expense heading.
     * Both primary groups and subheads are included.
     */
    /**
     * Direct Expenses is the main group. Each named ledger is a subgroup
     * under it, with its own ledger, plus a category the distillation
     * overhead list can select.
     */
    static async createDirectExpenseLedger(actor: any, name: string) {
        const ledgerName = name?.trim();
        if (!ledgerName) throw new ApiError("Ledger name is required.", 400);

        const parent = await this.createJournalHead(actor, {
            name: "Direct Expenses",
            headType: "PARENT",
            groupType: "EXPENSES",
            groupCode: "DIRECT_EXPENSE"
        });

        const subhead = await this.createJournalHead(actor, {
            name: ledgerName,
            headType: "SUBHEAD",
            parentId: parent.id,
            groupCode: "DIRECT_EXPENSE"
        });

        const existing = await prisma.journalCategory.findFirst({
            where: {
                journalHeadId: subhead.id,
                name: { equals: ledgerName, mode: "insensitive" }
            },
            include: { journalHead: { include: { parent: true } } }
        });
        if (existing) return existing;

        return this.createJournalCategory(actor, {
            name: ledgerName,
            journalHeadId: subhead.id,
            isActive: true
        });
    }

    static async listDirectExpenseCategories() {
        const heads = await prisma.journalHead.findMany({
            where: { isActive: true },
            include: { parent: true }
        });
        const matchingHeadIds = heads
            .filter((head) => {
                const label = `${head.name} ${head.parent?.name || ""}`.toLowerCase();
                if (label.includes("indirect")) return false;
                const typedExpense =
                    head.groupType === "EXPENSES" ||
                    head.parent?.groupType === "EXPENSES";
                const namedDirect = label.includes("direct expense");
                return typedExpense || namedDirect;
            })
            .map((head) => head.id);

        if (matchingHeadIds.length === 0) return [];

        return prisma.journalCategory.findMany({
            where: {
                isActive: true,
                journalHeadId: { in: matchingHeadIds }
            },
            include: { journalHead: { include: { parent: true } } },
            orderBy: { name: "asc" }
        });
    }

    /**
     * Creates a companion journal for TDS/TCS against the selected ledger/category.
     * Naming: "TDS for {reference}" / "TCS for {reference}".
     */
    static async createTaxCompanionJournal(
        actor: any,
        params: {
            kind: "TDS" | "TCS";
            categoryId: string;
            amount: number;
            branchId: string;
            agencyId?: string | null;
            referenceLabel: string;
            paymentMode?: PaymentMode;
            paymentThrough?: PaymentType;
            journalDate?: Date;
        }
    ) {
        if (!(params.amount > 0)) {
            throw new ApiError(`${params.kind} amount must be greater than zero.`, 400);
        }

        const category = await prisma.journalCategory.findUnique({
            where: { id: params.categoryId },
            include: { journalHead: true }
        });
        if (!category || !category.isActive) {
            throw new ApiError(`${params.kind} ledger/category not found.`, 404);
        }
        if (!category.journalHeadId) {
            throw new ApiError(
                `${params.kind} ledger must be linked to a journal group/subhead.`,
                400
            );
        }

        const remarks = `${params.kind} for ${params.referenceLabel}`.slice(0, 500);

        return this.createJournal(actor, {
            branchId: params.branchId,
            agencyId: params.agencyId ?? undefined,
            journalHeadId: category.journalHeadId,
            categoryId: category.id,
            amount: params.amount,
            paymentMode: params.paymentMode ?? PaymentMode.OFFLINE,
            paymentThrough: params.paymentThrough ?? PaymentType.CASH,
            direction:
                params.kind === "TDS"
                    ? JournalDirection.OUTWARD
                    : JournalDirection.INWARD,
            remarks,
            journalDate: params.journalDate,
            skipTaxCompanions: true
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

        // Direction is chosen on the voucher and is not restricted by head type.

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

        const isTdsApplicable = parseOptionalBoolean(dto.isTdsApplicable) ?? null;
        const isTcsApplicable = parseOptionalBoolean(dto.isTcsApplicable) ?? null;
        const tdsCategoryId = isTdsApplicable ? (dto.tdsCategoryId ?? null) : null;
        const tcsCategoryId = isTcsApplicable ? (dto.tcsCategoryId ?? null) : null;

        if (isTdsApplicable && !dto.skipTaxCompanions && !tdsCategoryId) {
            throw new ApiError("Select a TDS ledger when TDS is applicable.", 400);
        }
        if (isTcsApplicable && !dto.skipTaxCompanions && !tcsCategoryId) {
            throw new ApiError("Select a TCS ledger when TCS is applicable.", 400);
        }

        const journal = await prisma.journal.create({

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

                direction: direction ?? null,

                cgstAmount:
                    dto.cgstAmount ?? null,

                sgstAmount:
                    dto.sgstAmount ?? null,

                igstAmount:
                    dto.igstAmount ?? null,

                isTdsApplicable,
                tdsPercent: isTdsApplicable ? (dto.tdsPercent ?? null) : null,
                tdsAmount: isTdsApplicable ? (dto.tdsAmount ?? null) : null,
                tdsCategoryId,
                isTcsApplicable,
                tcsPercent: isTcsApplicable ? (dto.tcsPercent ?? null) : null,
                tcsAmount: isTcsApplicable ? (dto.tcsAmount ?? null) : null,
                tcsCategoryId,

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

        if (!dto.skipTaxCompanions) {
            const referenceLabel = journal.id;

            if (isTdsApplicable && tdsCategoryId && Number(dto.tdsAmount) > 0) {
                await this.createTaxCompanionJournal(actor, {
                    kind: "TDS",
                    categoryId: tdsCategoryId,
                    amount: Number(dto.tdsAmount),
                    branchId: dto.branchId,
                    agencyId: dto.agencyId,
                    referenceLabel,
                    paymentMode: dto.paymentMode,
                    paymentThrough: dto.paymentThrough,
                    journalDate: dto.journalDate
                });
            }

            if (isTcsApplicable && tcsCategoryId && Number(dto.tcsAmount) > 0) {
                await this.createTaxCompanionJournal(actor, {
                    kind: "TCS",
                    categoryId: tcsCategoryId,
                    amount: Number(dto.tcsAmount),
                    branchId: dto.branchId,
                    agencyId: dto.agencyId,
                    referenceLabel,
                    paymentMode: dto.paymentMode,
                    paymentThrough: dto.paymentThrough,
                    journalDate: dto.journalDate
                });
            }
        }

        return journal;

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

        if (
            dto.amount !== undefined &&
            dto.amount <= 0
        ) {

            throw new ApiError(

                "Amount must be greater than zero.",

                400

            );

        }

        const isTdsApplicable = parseOptionalBoolean(dto.isTdsApplicable);
        const isTcsApplicable = parseOptionalBoolean(dto.isTcsApplicable);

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

                direction: direction ?? null,

                cgstAmount:
                    dto.cgstAmount,

                sgstAmount:
                    dto.sgstAmount,

                igstAmount:
                    dto.igstAmount,

                ...(isTdsApplicable !== undefined
                    ? {
                        isTdsApplicable,
                        tdsPercent: isTdsApplicable ? (dto.tdsPercent ?? null) : null,
                        tdsAmount: isTdsApplicable ? (dto.tdsAmount ?? null) : null
                    }
                    : {}),
                ...(isTcsApplicable !== undefined
                    ? {
                        isTcsApplicable,
                        tcsPercent: isTcsApplicable ? (dto.tcsPercent ?? null) : null,
                        tcsAmount: isTcsApplicable ? (dto.tcsAmount ?? null) : null
                    }
                    : {}),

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
        actor: any,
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
            export?: boolean;
        }
    ) {

        const {
            page = 1,
            limit = 20,
            search,
            branchId: requestedBranchId,
            status,
            journalHeadId,
            agencyId,
            categoryId,
            fromDate,
            toDate,
            export: isExport
        } = params;

        const branchId = resolveBranchFilter(actor, requestedBranchId);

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
            journals,
            aggregate,
            outwardAggregate,
            inwardAggregate,
            legacyOutwardAggregate,
            legacyInwardAggregate
        ] = await prisma.$transaction([

            prisma.journal.count({
                where
            }),

            prisma.journal.findMany((isExport
                ? {
                    where,
                    orderBy: {
                        journalDate: "desc"
                    },
                    select: {
                        voucherNo: true,
                        amount: true,
                        direction: true,
                        cgstAmount: true,
                        sgstAmount: true,
                        igstAmount: true,
                        paymentMode: true,
                        paymentThrough: true,
                        remarks: true,
                        journalDate: true,
                        status: true,
                        createdAt: true,
                        categoryPath: true,
                        branch: { select: { name: true } },
                        agency: { select: { name: true } },
                        category: { select: { name: true } },
                        journalHead: { select: { name: true } },
                        voucher: { select: { voucherNo: true } },
                        createdBy: { select: { name: true } }
                    }
                }
                : {
                    where,
                    skip: (page - 1) * limit,
                    take: limit,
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
                        tdsCategory: {
                            select: { id: true, name: true }
                        },
                        tcsCategory: {
                            select: { id: true, name: true }
                        },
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
                }) as any),
            prisma.journal.aggregate({
                where,
                _sum: {
                    amount: true,
                    cgstAmount: true,
                    sgstAmount: true,
                    igstAmount: true
                }
            }),
            prisma.journal.aggregate({
                where: { ...where, direction: JournalDirection.OUTWARD },
                _sum: { amount: true }
            }),
            prisma.journal.aggregate({
                where: { ...where, direction: JournalDirection.INWARD },
                _sum: { amount: true }
            }),
            // Older journal rows may have a null direction; approval falls back to the head type.
            prisma.journal.aggregate({
                where: { ...where, direction: null, journalHead: { type: { in: [JournalHeadType.OUTWARD, JournalHeadType.BOTH] } } },
                _sum: { amount: true }
            }),
            prisma.journal.aggregate({
                where: { ...where, direction: null, journalHead: { type: JournalHeadType.INWARD } },
                _sum: { amount: true }
            })
        ]);

        const totalAmount = Number(aggregate._sum.amount || 0);
        const gstAmount = Number(aggregate._sum.cgstAmount || 0) +
            Number(aggregate._sum.sgstAmount || 0) +
            Number(aggregate._sum.igstAmount || 0);
        const totalDebitAmount = Number(outwardAggregate._sum.amount || 0) + Number(legacyOutwardAggregate._sum.amount || 0);
        const totalCreditAmount = Number(inwardAggregate._sum.amount || 0) + Number(legacyInwardAggregate._sum.amount || 0);

        return {
            data: journals,
            summary: {
                totalJournals: total,
                totalAmount,
                totalDebitAmount,
                totalCreditAmount,
                cgstAmount: Number(aggregate._sum.cgstAmount || 0),
                sgstAmount: Number(aggregate._sum.sgstAmount || 0),
                igstAmount: Number(aggregate._sum.igstAmount || 0),
                gstAmount,
                amountIncludingGST: totalAmount + gstAmount
            },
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

        const approved = await prisma.$transaction(async (tx) => {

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

        const remarks = String(approved.remarks || "");
        const isTaxCompanion = remarks.startsWith("TDS for ") || remarks.startsWith("TCS for ");
        if (!isTaxCompanion) {
            await this.approveTaxCompanionsForDocument(
                actor,
                approved.id,
                approved.branchId
            );
        }

        return approved;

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

    /**
     * Approves the pending TDS/TCS journals created for a purchase or sale
     * invoice. Companion remarks are "TDS for {invoiceNo}" / "TCS for {invoiceNo}".
     */
    static async approveTaxCompanionsForDocument(
        actor: any,
        referenceLabel: string,
        branchId: string
    ) {
        const label = String(referenceLabel || "").trim();
        if (!label || !branchId) return [];

        const journals = await prisma.journal.findMany({
            where: {
                branchId,
                status: "PENDING",
                remarks: {
                    in: [`TDS for ${label}`, `TCS for ${label}`]
                }
            },
            select: { id: true, remarks: true }
        });

        const approved = [];
        for (const journal of journals) {
            approved.push(await this.approveJournal(actor, journal.id));
        }
        return approved;
    }

}

