import {
    AgencyType,
    DebitCreditNoteSourceType,
    DebitCreditNoteStatus,
    DebitCreditNoteType,
    EntryType,
    JournalDirection,
    JournalStatus,
    LedgerNature,
    LedgerType,
    PaymentMode,
    PaymentType,
    Prisma,
    PurchaseStatus,
    SettlementType,
    TransactionDirection,
    TransactionPaymentType,
    TransactionStatus,
    VoucherType
} from "@prisma/client";
import { restrictedBranchId, restrictedBranchIds, runWithoutBranchScope } from "../../../core/branchScope";
import { assertBranchAccess, branchIdFilter, canAccessBranch, resolveRequestedBranchId } from "../../../core/branchAccess.util";
import { createHash, randomUUID } from "crypto";
import { prisma } from "../../../config/db";
import { ApiError } from "../../../core/middleware/errorHandler";
import { formatISTDate, formatISTDateOnly, parseDate, resolveBalanceType } from "../../../core/utils/loc.utils";
import { areVoucherTotalsBalanced } from "./voucher-balance.utils";
import {
    importedPurchaseNotePosting,
    importedTransactionTypeFromPath,
    normalizeImportedTransactionPath,
    normalizeImportedTransactionType
} from "../../import/transaction-import.utils";
import {
    normalizeTallyBankAccountName,
    TALLY_BANK_ACCOUNT_ALLOWLIST,
    TALLY_BANK_ACCOUNT_BRANCH_ID
} from "../../reports/tally-bank-accounts.allowlist";
import {
    isOperationalBankLedgerCode,
    keepBankAccountTrialBalanceRow,
    ledgerNameMatchesBankAccount
} from "../../reports/trial-balance.utils";

type DbClient = any;
type TaxKind = "CGST" | "SGST" | "IGST";

const istCalendarDay = (value: Date) =>
    new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).format(value);

const istStartOfDay = (value: Date) =>
    new Date(`${istCalendarDay(value)}T00:00:00.000+05:30`);

const istEndOfDay = (value: Date) =>
    new Date(`${istCalendarDay(value)}T23:59:59.999+05:30`);

type LedgerMasterPayload = {
    name: string;
    code?: string;
    category: LedgerType;
    groupId?: string;
    groupCode?: string;
    branchId?: string;
    agencyId?: string;
    productId?: string;
    gstApplicable?: boolean;
    gstin?: string;
    pan?: string;
    openingBalance?: number;
    openingDebit?: number;
    openingCredit?: number;
    openingBalanceDate?: Date;
    creditLimit?: number;
};

type VoucherEntryPayload = {
    ledgerId: string;
    entryType: EntryType;
    amount: number;
    branchId?: string | null;
    productId?: string | null;
    narration?: string;
};

type CreateVoucherPayload = {
    voucherNo?: string;
    voucherType: VoucherType;
    sourceId?: string;
    branchId?: string;
    narration?: string;
    voucherDate?: Date;
    allowVoucherNoReuseOnDifferentDate?: boolean;
    entries: VoucherEntryPayload[];
};

type LedgerSeed = {
    code: string;
    name: string;
    category: LedgerType;
    groupCode?: string;
    groupId?: string;
    nature: LedgerNature;
    branchId?: string | null;
    agencyId?: string | null;
    productId?: string | null;
    gstApplicable?: boolean;
    gstin?: string | null;
    pan?: string | null;
    openingBalance?: number;
    openingDebit?: number;
    openingCredit?: number;
    openingBalanceDate?: Date;
    creditLimit?: number | null;
    createdById?: string | null;
};

const money = (value: unknown) => Math.round(Number(value || 0) * 100) / 100;

const getJournalDirection = (journal: {
    direction?: JournalDirection | null;
    journalHead: { type?: string | null };
}): JournalDirection => journal.direction ?? (
    journal.journalHead.type === "INWARD"
        ? JournalDirection.INWARD
        : JournalDirection.OUTWARD
);

const journalGstFields = {
    cgstAmount: true,
    sgstAmount: true,
    igstAmount: true,
    isRcm: true,
    importKey: true
} as const;

/** What was paid or received for a journal: its amount plus the GST posted with it. */
const journalPaidAmount = (journal: {
    amount: unknown;
    cgstAmount: unknown;
    sgstAmount: unknown;
    igstAmount: unknown;
    isRcm: boolean;
    importKey: string | null;
}) => journal.isRcm || journal.importKey
    ? Number(journal.amount)
    : money(
        Number(journal.amount) +
        Number(journal.cgstAmount || 0) +
        Number(journal.sgstAmount || 0) +
        Number(journal.igstAmount || 0)
    );

const ROOT_GROUPS: Record<string, { name: string; nature: LedgerNature }> = {
    ASSETS: { name: "Assets", nature: LedgerNature.DEBIT },
    LIABILITIES: { name: "Liabilities", nature: LedgerNature.CREDIT },
    INCOME: { name: "Income", nature: LedgerNature.CREDIT },
    EXPENSES: { name: "Expenses", nature: LedgerNature.DEBIT },
    PURCHASE_ACCOUNTS: { name: "Purchase Accounts", nature: LedgerNature.DEBIT },
    SALES_ACCOUNTS: { name: "Sales Accounts", nature: LedgerNature.CREDIT }
};

const headingKey = (name: string) =>
    String(name || "").normalize("NFKC").toLocaleLowerCase().replace(/[^a-z0-9]/g, "");

const descendantGroupIds = (
    groups: Array<{ id: string; parentId: string | null }>,
    rootId: string
) => {
    const ids = new Set([rootId]);
    let changed = true;
    while (changed) {
        changed = false;
        for (const group of groups) {
            if (group.parentId && ids.has(group.parentId) && !ids.has(group.id)) {
                ids.add(group.id);
                changed = true;
            }
        }
    }
    return ids;
};

const CHILD_GROUPS: Record<string, { name: string; parentCode: string; nature: LedgerNature }> = {
    CASH_IN_HAND: { name: "Cash-in-Hand", parentCode: "ASSETS", nature: LedgerNature.DEBIT },
    BANK_ACCOUNTS: { name: "Bank Accounts", parentCode: "ASSETS", nature: LedgerNature.DEBIT },
    SUNDRY_DEBTORS: { name: "Sundry Debtors", parentCode: "ASSETS", nature: LedgerNature.DEBIT },
    FIXED_ASSETS: { name: "Fixed Assets", parentCode: "ASSETS", nature: LedgerNature.DEBIT },
    INPUT_GST_CGST: { name: "Input GST CGST", parentCode: "ASSETS", nature: LedgerNature.DEBIT },
    INPUT_GST_SGST: { name: "Input GST SGST", parentCode: "ASSETS", nature: LedgerNature.DEBIT },
    INPUT_GST_IGST: { name: "Input GST IGST", parentCode: "ASSETS", nature: LedgerNature.DEBIT },

    SUNDRY_CREDITORS: { name: "Sundry Creditors", parentCode: "LIABILITIES", nature: LedgerNature.CREDIT },
    LOANS: { name: "Loans", parentCode: "LIABILITIES", nature: LedgerNature.CREDIT },
    DUTIES_AND_TAXES: { name: "Duties & Taxes", parentCode: "LIABILITIES", nature: LedgerNature.CREDIT },
    OUTPUT_GST_CGST: { name: "Output GST CGST", parentCode: "DUTIES_AND_TAXES", nature: LedgerNature.CREDIT },
    OUTPUT_GST_SGST: { name: "Output GST SGST", parentCode: "DUTIES_AND_TAXES", nature: LedgerNature.CREDIT },
    OUTPUT_GST_IGST: { name: "Output GST IGST", parentCode: "DUTIES_AND_TAXES", nature: LedgerNature.CREDIT },
    TCS_PAYABLE: { name: "TCS Payable", parentCode: "DUTIES_AND_TAXES", nature: LedgerNature.CREDIT },
    SUSPENSE_ACCOUNT: { name: "Suspense Account", parentCode: "LIABILITIES", nature: LedgerNature.CREDIT },

    SALES: { name: "Sales", parentCode: "SALES_ACCOUNTS", nature: LedgerNature.CREDIT },
    DIRECT_INCOME: { name: "Direct Income", parentCode: "INCOME", nature: LedgerNature.CREDIT },
    INDIRECT_INCOME: { name: "Indirect Income", parentCode: "INCOME", nature: LedgerNature.CREDIT },

    PURCHASE: { name: "Purchase", parentCode: "PURCHASE_ACCOUNTS", nature: LedgerNature.DEBIT },
    CONSUMABLE_PRODUCT: { name: "Consumable Product", parentCode: "DIRECT_EXPENSE", nature: LedgerNature.DEBIT },
    DIRECT_EXPENSE: { name: "Direct Expense", parentCode: "EXPENSES", nature: LedgerNature.DEBIT },
    INDIRECT_EXPENSE: { name: "Indirect Expense", parentCode: "EXPENSES", nature: LedgerNature.DEBIT }
};

export class LedgerService {
    private static normalizeCode(value: string) {
        return value.replace(/[^A-Z0-9]/gi, "_").replace(/_+/g, "_").replace(/^_|_$/g, "").toUpperCase();
    }

    static async getOrCreateImportedJournalGroup(
        client: DbClient,
        name: string,
        parentId: string | null,
        nature: LedgerNature
    ) {
        const normalized = String(name || "").replace(/\s+/g, " ").trim();
        if (!normalized) throw new ApiError("Imported journal group name is required", 400);
        const existing = await client.ledgerGroup.findFirst({
            where: { parentId, name: { equals: normalized, mode: "insensitive" } }
        });
        if (existing) return existing;
        const code = `JRNIMP-${createHash("sha1").update(`${parentId || "ROOT"}|${normalized.toUpperCase()}`).digest("hex").slice(0, 20)}`;
        try {
            return await client.ledgerGroup.create({ data: { code, name: normalized, parentId, nature } });
        } catch (error: any) {
            // Concurrent journal rows can discover the same missing group at
            // the same time. Reuse the row created by the other transaction.
            if (error?.code === "P2002") {
                const raced = await client.ledgerGroup.findFirst({
                    where: { parentId, name: { equals: normalized, mode: "insensitive" } }
                });
                if (raced) return raced;
            }
            throw error;
        }
    }

    static async getOrCreateImportedJournalLedger(
        client: DbClient,
        branchId: string,
        name: string,
        groupId: string,
        nature: LedgerNature
    ) {
        const normalized = String(name || "").replace(/\s+/g, " ").trim();
        if (!normalized) throw new ApiError("Imported journal account name is required", 400);
        const existing = await client.ledger.findFirst({
            where: { branchId, groupId, category: LedgerType.JOURNAL, name: { equals: normalized, mode: "insensitive" } }
        });
        if (existing) return existing;
        const sameName = await client.ledger.findMany({
            where: {
                branchId,
                category: LedgerType.JOURNAL,
                name: { equals: normalized, mode: "insensitive" }
            },
            select: { id: true, groupId: true }
        });
        if (sameName.length) {
            const groups = await client.ledgerGroup.findMany({
                select: { id: true, code: true, name: true, parentId: true }
            });
            const groupById = new Map(groups.map((group: { id: string }) => [group.id, group]));
            const fundSection = (id?: string | null) => {
                const keys: string[] = [];
                const seen = new Set<string>();
                let current = id ? groupById.get(id) as { id: string; code: string | null; name: string; parentId: string | null } | undefined : undefined;
                while (current && !seen.has(current.id)) {
                    seen.add(current.id);
                    keys.push(headingKey(current.name));
                    if (current.code) keys.push(headingKey(current.code));
                    current = current.parentId ? groupById.get(current.parentId) as typeof current : undefined;
                }
                if (keys.some(key => key.includes("bankod") || key.includes("bankocc"))) return "BANK_OD_CC";
                if (keys.includes("bankaccounts") || keys.includes("bankaccount")) return "BANK_ACCOUNTS";
                if (keys.includes("cashinhand") || keys[0] === "cash") return "CASH";
                return null;
            };
            const targetSection = fundSection(groupId);
            if (targetSection) {
                const reused = sameName.find((ledger: { groupId: string }) => fundSection(ledger.groupId) === targetSection);
                if (reused) {
                    return client.ledger.findFirst({ where: { id: reused.id } });
                }
            }
        }
        const code = `JRNIMP-${createHash("sha1").update(`${branchId}|${groupId}|${normalized.toUpperCase()}`).digest("hex").slice(0, 24)}`;
        try {
            return await client.ledger.create({
                data: { code, name: normalized, category: LedgerType.JOURNAL, groupId, nature, branchId }
            });
        } catch (error: any) {
            // The deterministic code is intentionally shared by identical
            // imported ledgers. If concurrent rows race during creation,
            // reuse the ledger created by the winner.
            if (error?.code === "P2002") {
                const raced = await client.ledger.findFirst({
                    where: { branchId, groupId, category: LedgerType.JOURNAL, name: { equals: normalized, mode: "insensitive" } }
                });
                if (raced) return raced;
            }
            throw error;
        }
    }

    private static voucherPrefix(voucherType: VoucherType) {
        const prefixes: Record<string, string> = {
            SALE: "SALE",
            PURCHASE: "PUR",
            RECEIPT: "RCPT",
            CASH_RECEIPT: "CRCT",
            PAYMENT: "PAY",
            CASH_PAYMENT: "CP",
            BANK_PAYMENT: "BP",
            BANK_RECEIPT: "BRCT",
            JOURNAL: "JRN",
            CONTRA: "CTR",
            DEBIT_NOTE: "DBN",
            CREDIT_NOTE: "CRN",
            OPENING_BALANCE: "OPN"
        };

        return prefixes[voucherType] || voucherType;
    }

    private static generateVoucherNo(voucherType: VoucherType, sourceId?: string) {
        const unique = randomUUID().replace(/-/g, "").substring(0, 10).toUpperCase();
        const source = sourceId ? `-${sourceId.substring(0, 8).toUpperCase()}` : "";
        return `${this.voucherPrefix(voucherType)}${source}-${unique}`;
    }

    private static async getBranchCode(client: DbClient, branchId: string) {
        const branch = await client.branch.findUnique({
            where: { id: branchId },
            select: { code: true }
        });

        if (!branch) {
            throw new ApiError("Branch not found", 404);
        }

        return this.normalizeCode(branch.code);
    }

    private static async getAgency(client: DbClient, agencyId: string) {
        const agency = await client.agency.findUnique({
            where: { id: agencyId },
            select: { id: true, name: true, type: true, gstin: true, stateCode: true }
        });

        if (!agency) {
            throw new ApiError("Agency not found", 404);
        }

        return agency;
    }

    public static async getOrCreateGroup(client: DbClient, code: string) {
        const existing = await client.ledgerGroup.findUnique({
            where: { code }
        });

        if (existing) {
            return existing;
        }

        const root = ROOT_GROUPS[code];
        if (root) {
            return client.ledgerGroup.upsert({
                where: { code },
                update: {
                    name: root.name,
                    nature: root.nature
                },
                create: {
                    code,
                    name: root.name,
                    nature: root.nature
                }
            });
        }

        const child = CHILD_GROUPS[code];
        if (!child) {
            throw new ApiError(`Invalid ledger group code ${code}`, 400);
        }

        const parent = await this.getOrCreateGroup(client, child.parentCode);

        return client.ledgerGroup.upsert({
            where: { code },
            update: {
                name: child.name,
                parentId: parent.id,
                nature: child.nature
            },
            create: {
                code,
                name: child.name,
                parentId: parent.id,
                nature: child.nature
            }
        });
    }

    static async ensureDefaultLedgerGroups(client: DbClient = prisma) {
        for (const code of Object.keys(ROOT_GROUPS)) {
            await this.getOrCreateGroup(client, code);
        }

        for (const code of Object.keys(CHILD_GROUPS)) {
            await this.getOrCreateGroup(client, code);
        }
    }

    static async getLedgerGroups() {
        await this.ensureDefaultLedgerGroups();

        return prisma.ledgerGroup.findMany({
            include: {
                parent: true,
                children: true,
                _count: {
                    select: { ledgers: true }
                }
            },
            orderBy: [{ parentId: "asc" }, { name: "asc" }]
        });
    }

    private static async resolveGroupForLedger(
        client: DbClient,
        payload: Pick<LedgerMasterPayload, "groupId" | "groupCode" | "category">
    ) {
        if (payload.groupId) {
            const group = await client.ledgerGroup.findUnique({
                where: { id: payload.groupId }
            });

            if (!group) {
                throw new ApiError("Ledger group not found", 404);
            }

            return group;
        }

        if (payload.groupCode) {
            return this.getOrCreateGroup(client, payload.groupCode);
        }

        const defaultGroupCodeByType: Record<LedgerType, string> = {
            CUSTOMER: "SUNDRY_DEBTORS",
            VENDOR: "SUNDRY_CREDITORS",
            BANK: "BANK_ACCOUNTS",
            CASH: "CASH_IN_HAND",
            GST: "DUTIES_AND_TAXES",
            SALES: "SALES",
            PURCHASE: "PURCHASE",
            PRODUCT: "ASSETS",
            SUSPENSE: "SUSPENSE_ACCOUNT",
            ROUND_OFF: "INDIRECT_EXPENSE",
            JOURNAL: "JOURNAL",
        };

        return this.getOrCreateGroup(client, defaultGroupCodeByType[payload.category]);
    }

    private static cacheDelta(nature: LedgerNature, entryType: EntryType, amount: number) {
        if (nature === LedgerNature.DEBIT) {
            return entryType === EntryType.DEBIT ? money(amount) : money(-amount);
        }

        return entryType === EntryType.CREDIT ? money(amount) : money(-amount);
    }

    static async syncCachedBalance(client: DbClient, ledgerId: string) {
        // The stored balance covers every branch, whoever triggers the update.
        return runWithoutBranchScope(async () => {
            const balance = await this.calculateLedgerBalance(ledgerId, client);

            await client.ledger.update({
                where: { id: ledgerId },
                data: { currentBalance: balance.closingBalance }
            });

            return balance;
        });
    }

    public static async getOrCreateLedger(client: DbClient, seed: LedgerSeed) {
        const existing = await client.ledger.findUnique({
            where: { code: seed.code }
        });

        if (existing) {
            return existing;
        }

        const group = seed.groupId
            ? await client.ledgerGroup.findUnique({ where: { id: seed.groupId } })
            : await this.getOrCreateGroup(client, seed.groupCode);

        if (!group) {
            throw new ApiError("Ledger group not found", 404);
        }

        try {
            return await client.ledger.create({
                data: {
                    code: seed.code,
                    name: seed.name,
                    category: seed.category,
                    groupId: group.id,
                    nature: seed.nature,
                    branchId: seed.branchId || null,
                    agencyId: seed.agencyId || null,
                    productId: seed.productId || null,
                    gstApplicable: seed.gstApplicable || false,
                    gstin: seed.gstin || null,
                    pan: seed.pan || null,
                    openingBalance: money(seed.openingBalance),
                    openingDebit: money(seed.openingDebit),
                    openingCredit: money(seed.openingCredit),
                    openingBalanceDate: seed.openingBalanceDate,
                    currentBalance: money(
                        (seed.openingDebit || 0) -
                        (seed.openingCredit || 0) ||
                        seed.openingBalance
                    ),
                    creditLimit: seed.creditLimit ?? null,
                    createdById: seed.createdById || null
                }
            });
        } catch {
            const raced = await client.ledger.findUnique({
                where: { code: seed.code }
            });

            if (raced) {
                return raced;
            }

            throw new ApiError(`Unable to create ledger ${seed.code}`, 500);
        }
    }

    static async createLedgerMaster(actor: any, payload: LedgerMasterPayload, groupCode?: string) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        if (!payload.name?.trim()) {
            throw new ApiError("Ledger name is required", 400);
        }

        if (!payload.category) {
            throw new ApiError("Ledger category is required", 400);
        }

        if (payload.openingBalance !== undefined && payload.openingBalance < 0) {
            throw new ApiError("Opening balance cannot be negative", 400);
        }

        if (payload.creditLimit !== undefined && payload.creditLimit < 0) {
            throw new ApiError("Credit limit cannot be negative", 400);
        }

        return prisma.$transaction(async (tx) => {
            const group = await this.resolveGroupForLedger(tx, payload);
            const code = this.normalizeCode(payload.code || `${payload.name}-${group.code}-${payload.branchId || "GLOBAL"}`);

            const existing = await tx.ledger.findUnique({
                where: { code }
            });

            if (existing) {
                throw new ApiError("Ledger code already exists", 409);
            }

            return tx.ledger.create({
                data: {
                    code,
                    name: payload.name.trim(),
                    category: payload.category,
                    groupId: group.id,
                    nature: group.nature,
                    branchId: payload.branchId || null,
                    agencyId: payload.agencyId || null,
                    productId: payload.productId || null,
                    gstApplicable: payload.gstApplicable || false,
                    gstin: payload.gstin?.trim().toUpperCase() || null,
                    pan: payload.pan?.trim().toUpperCase() || null,
                    openingBalance: money(payload.openingBalance),
                    currentBalance: money(payload.openingBalance),
                    creditLimit: payload.creditLimit ?? null,
                    createdById: actor.id
                },
                include: { group: true, branch: true, agency: true, product: true }
            });
        });
    }

    static async updateLedgerMaster(
        actor: any,
        ledgerId: string,
        payload: Partial<LedgerMasterPayload> & { isActive?: boolean }
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const existing = await prisma.ledger.findUnique({
            where: { id: ledgerId }
        });

        if (!existing) {
            throw new ApiError("Ledger not found", 404);
        }

        if (payload.openingBalance !== undefined && payload.openingBalance < 0) {
            throw new ApiError("Opening balance cannot be negative", 400);
        }

        return prisma.$transaction(async (tx) => {
            const group = payload.groupId || payload.groupCode || payload.category
                ? await this.resolveGroupForLedger(tx, {
                    groupId: payload.groupId,
                    groupCode: payload.groupCode,
                    category: payload.category || existing.category
                })
                : null;

            const updated = await tx.ledger.update({
                where: { id: ledgerId },
                data: {
                    name: payload.name?.trim(),
                    category: payload.category,
                    groupId: group?.id,
                    nature: group?.nature,
                    branchId: payload.branchId,
                    agencyId: payload.agencyId,
                    productId: payload.productId,
                    gstApplicable: payload.gstApplicable,
                    gstin: payload.gstin !== undefined ? payload.gstin?.trim().toUpperCase() || null : undefined,
                    pan: payload.pan !== undefined ? payload.pan?.trim().toUpperCase() || null : undefined,
                    openingBalance: payload.openingBalance !== undefined ? money(payload.openingBalance) : undefined,
                    creditLimit: payload.creditLimit,
                    isActive: payload.isActive
                },
                include: { group: true, branch: true, agency: true, product: true }
            });

            if (payload.openingBalance !== undefined || group) {
                await this.syncCachedBalance(tx, ledgerId);
            }

            return updated;
        });
    }

    static async getLedgers(
        actor: any,
        query?: {
            branchId?: string;
            view?: "BRANCH" | "AGENCY" | "SUSPENSE";
            category?: LedgerType;
            search?: string;
            isActive?: boolean;
            page?: number;
            limit?: number;
            startDate?: string;
            endDate?: string;
            export?: boolean;
        }
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const page = query?.page || 1;
        const limit = query?.limit || 25;
        const skip = (page - 1) * limit;

        const startDate =
            query?.startDate
                ? parseDate(query.startDate, "startDate")
                : undefined;

        const endDate =
            query?.endDate
                ? parseDate(query.endDate, "endDate")
                : undefined;

        if (startDate) {
            startDate.setHours(0, 0, 0, 0);
        }

        if (endDate) {
            endDate.setHours(23, 59, 59, 999);
        }

        const branchId = resolveRequestedBranchId(actor, query?.branchId);

        const andFilters: Prisma.LedgerWhereInput[] = [];

        if (branchId) {
            andFilters.push({ OR: [{ branchId }, { branchId: null }] });
        }

        if (query?.search) {
            andFilters.push({
                OR: [
                    { name: { contains: query.search, mode: "insensitive" } },
                    { code: { contains: query.search, mode: "insensitive" } },
                    { gstin: { contains: query.search, mode: "insensitive" } },
                    { pan: { contains: query.search, mode: "insensitive" } }
                ]
            });
        }

        let viewFilter: Prisma.LedgerWhereInput = {};

        if (query?.view === "BRANCH") {
            // Batch + cached currentBalance (avoids N× ledger findMany and
            // N× calculateLedgerBalance round-trips that made this ~30s+).
            const branchWhere: Prisma.BranchWhereInput = {
                ...(branchId && { id: branchId }),
                ...(query?.search && {
                    OR: [
                        { name: { contains: query.search, mode: "insensitive" } },
                        { code: { contains: query.search, mode: "insensitive" } },
                        { gstin: { contains: query.search, mode: "insensitive" } }
                    ]
                })
            };

            const [branches, totalBranches] = await Promise.all([
                prisma.branch.findMany({
                    where: branchWhere,
                    select: {
                        id: true,
                        code: true,
                        name: true,
                        gstin: true,
                        createdAt: true,
                        updatedAt: true,
                        _count: { select: { ledger: true } }
                    },
                    orderBy: { name: "asc" },
                    ...(query?.export ? {} : { skip, take: limit })
                }),
                prisma.branch.count({ where: branchWhere })
            ]);

            const branchLedgers = branches.length
                ? await prisma.ledger.findMany({
                    where: { branchId: { in: branches.map(branch => branch.id) } },
                    select: {
                        branchId: true,
                        category: true,
                        openingBalance: true,
                        currentBalance: true
                    }
                })
                : [];

            const ledgersByBranch = new Map<string, typeof branchLedgers>();
            for (const ledger of branchLedgers) {
                if (!ledger.branchId) continue;
                const rows = ledgersByBranch.get(ledger.branchId) || [];
                rows.push(ledger);
                ledgersByBranch.set(ledger.branchId, rows);
            }

            const branchRows = branches.map(branch => {
                const ledgers = ledgersByBranch.get(branch.id) || [];
                let openingBalance = 0;
                let amountReceivable = 0;
                let amountPayable = 0;

                for (const ledger of ledgers) {
                    openingBalance += Number(ledger.openingBalance);
                    const closing = Number(ledger.currentBalance);
                    if (ledger.category === LedgerType.CUSTOMER) {
                        amountReceivable += Math.abs(closing);
                    }
                    if (ledger.category === LedgerType.VENDOR) {
                        amountPayable += Math.abs(closing);
                    }
                }

                return {
                    id: branch.id,
                    code: branch.code,
                    name: branch.name,
                    gstin: branch.gstin,
                    ledgerCount: branch._count.ledger,
                    openingBalance: money(openingBalance),
                    totalReceivable: money(amountReceivable),
                    totalPayable: money(amountPayable),
                    closingBalance: money(Math.abs(amountReceivable - amountPayable)),
                    balanceType:
                        amountReceivable >= amountPayable
                            ? "RECEIVABLE"
                            : "PAYABLE",
                    createdAt: branch.createdAt,
                    updatedAt: branch.updatedAt
                };
            });

            return {
                data: branchRows,
                ...(query?.export
                    ? {}
                    : {
                        meta: {
                            page,
                            limit,
                            total: totalBranches,
                            totalPages: Math.ceil(totalBranches / limit) || 1
                        }
                    })
            };
        }

        if (query?.view === "AGENCY") {
            // Same pattern as BRANCH: one agency page + one ledger batch,
            // then sum openingBalance / currentBalance in memory.
            // Prefer selected/access branch; fall back to Maharashtra.
            let agencyBranchId = branchId;
            if (!agencyBranchId) {
                const maharashtraBranch = await prisma.branch.findFirst({
                    where: {
                        isActive: true,
                        OR: [
                            { name: { contains: "Maharashtra", mode: "insensitive" } },
                            { code: { contains: "MAHARASHTRA", mode: "insensitive" } },
                            { code: { equals: "AG_ASHTAVINAYAKA_PETROCHEM-MH", mode: "insensitive" } },
                            { state: { equals: "Maharashtra", mode: "insensitive" } }
                        ]
                    },
                    select: { id: true },
                    orderBy: { createdAt: "asc" }
                });

                if (!maharashtraBranch) {
                    throw new ApiError("Maharashtra branch not found", 404);
                }

                agencyBranchId = maharashtraBranch.id;
            }

            const agencyWhere: Prisma.AgencyWhereInput = {
                isActive: true,
                ledger: { some: { branchId: agencyBranchId } },
                ...(query?.search && {
                    OR: [
                        { name: { contains: query.search, mode: "insensitive" } },
                        { gstin: { contains: query.search, mode: "insensitive" } }
                    ]
                })
            };

            const [agencies, totalAgencies] = await Promise.all([
                prisma.agency.findMany({
                    where: agencyWhere,
                    select: {
                        id: true,
                        name: true,
                        gstin: true,
                        createdAt: true,
                        updatedAt: true
                    },
                    orderBy: { name: "asc" },
                    ...(query?.export ? {} : { skip, take: limit })
                }),
                prisma.agency.count({ where: agencyWhere })
            ]);

            const agencyLedgers = agencies.length
                ? await prisma.ledger.findMany({
                    where: {
                        agencyId: { in: agencies.map(agency => agency.id) },
                        branchId: agencyBranchId
                    },
                    select: {
                        agencyId: true,
                        category: true,
                        openingBalance: true,
                        currentBalance: true
                    }
                })
                : [];

            const ledgersByAgency = new Map<string, typeof agencyLedgers>();
            for (const ledger of agencyLedgers) {
                if (!ledger.agencyId) continue;
                const rows = ledgersByAgency.get(ledger.agencyId) || [];
                rows.push(ledger);
                ledgersByAgency.set(ledger.agencyId, rows);
            }

            const agencyRows = agencies.map(agency => {
                const ledgers = ledgersByAgency.get(agency.id) || [];
                let openingBalance = 0;
                let amountReceivable = 0;
                let amountPayable = 0;

                for (const ledger of ledgers) {
                    openingBalance += Number(ledger.openingBalance);
                    const closing = Number(ledger.currentBalance);
                    if (ledger.category === LedgerType.CUSTOMER) {
                        amountReceivable += Math.abs(closing);
                    }
                    if (ledger.category === LedgerType.VENDOR) {
                        amountPayable += Math.abs(closing);
                    }
                }

                return {
                    id: agency.id,
                    name: agency.name,
                    gstin: agency.gstin,
                    branchId: agencyBranchId,
                    ledgerCount: ledgers.length,
                    openingBalance: money(openingBalance),
                    totalReceivable: money(amountReceivable),
                    totalPayable: money(amountPayable),
                    closingBalance: money(Math.abs(amountReceivable - amountPayable)),
                    balanceType:
                        amountReceivable >= amountPayable
                            ? "RECEIVABLE"
                            : "PAYABLE",
                    createdAt: agency.createdAt,
                    updatedAt: agency.updatedAt
                };
            });

            return {
                data: agencyRows,
                ...(query?.export
                    ? {}
                    : {
                        meta: {
                            page,
                            limit,
                            total: totalAgencies,
                            totalPages: Math.ceil(totalAgencies / limit) || 1
                        }
                    })
            };
        }

        if (query?.view === "SUSPENSE") {

            const transactions =
                await prisma.transaction.findMany({
                    where: {

            suspenseAccount: true,

            ...(branchId && {
                branchId
            }),

            ...(query?.search && {

                OR: [

                    {
                        transactionNo: {
                            contains: query.search,
                            mode: "insensitive"
                        }
                    },

                    {
                        branch: {
                            name: {
                                contains: query.search,
                                mode: "insensitive"
                            }
                        }
                    },

                    {
                        agency: {
                            name: {
                                contains: query.search,
                                mode: "insensitive"
                            }
                        }
                    }
                ]
            })
        },

                    include: {
                        branch: true,
                        agency: true
                    },

                    orderBy: {
                        createdAt: "desc"
                    }
                });

            return {

                summary: {

                    totalTransactions:
                        transactions.length,

                    totalInward:
                        money(
                            transactions
                                .filter(
                                    x =>
                                        x.direction ===
                                        TransactionDirection.INWARD
                                )
                                .reduce(
                                    (sum, x) =>
                                        sum + Number(x.amount),
                                    0
                                )
                        ),

                    totalOutward:
                        money(
                            transactions
                                .filter(
                                    x =>
                                        x.direction ===
                                        TransactionDirection.OUTWARD
                                )
                                .reduce(
                                    (sum, x) =>
                                        sum + Number(x.amount),
                                    0
                                )
                        )
                },

                data: transactions.map(
                    transaction => ({
                        id: transaction.id,

                        transactionNo:
                            transaction.transactionNo,

                        branch:
                            transaction.branch,

                        agency:
                            transaction.agency,

                        direction:
                            transaction.direction,

                        amount:
                            money(
                                transaction.amount
                            ),

                        paymentMode:
                            transaction.paymentMode,

                        paymentType:
                            transaction.paymentType,

                        remarks:
                            transaction.remarks,

                        createdAt:
                            transaction.createdAt,

                        updatedAt:
                            transaction.updatedAt
                    })
                )
            };
        }

        const where: Prisma.LedgerWhereInput = {
            ...(andFilters.length > 0 && { AND: andFilters }),
            ...(viewFilter && viewFilter),
            ...(query?.category && { category: query.category }),
            ...(query?.isActive !== undefined && { isActive: query.isActive }),
            ...(startDate || endDate
                ? {
                    createdAt: {
                        ...(startDate && { gte: startDate }),
                        ...(endDate && { lte: endDate })
                    }
                }
                : {}
            ),
        };

        const [ledgers, total] = await Promise.all([
            prisma.ledger.findMany({
                where,
                include: { group: true, branch: true, agency: true, product: true },
                orderBy: [{ group: { code: "asc" } }, { name: "asc" }],
                ...(query?.export ? {} : { skip, take: limit })
            }),
            prisma.ledger.count({ where })
        ]);

        const rows = await Promise.all(
            ledgers.map(async ledger => {

                const balance =
                    await this.calculateLedgerBalance(
                        ledger.id
                    );

                return {
                    id: ledger.id,

                    code: ledger.code,

                    name: ledger.name,

                    category: ledger.category,

                    nature: ledger.nature,

                    group: {
                        code: ledger.group.code,
                        name: ledger.group.name
                    },

                    branch: ledger.branch
                        ? {
                            id: ledger.branch.id,
                            code: ledger.branch.code,
                            name: ledger.branch.name
                        }
                        : null,

                    agency: ledger.agency
                        ? {
                            id: ledger.agency.id,
                            name: ledger.agency.name
                        }
                        : null,

                    openingBalance:
                        money(ledger.openingBalance),

                    debit:
                        balance.totalDebit,

                    credit:
                        balance.totalCredit,

                    closingBalance:
                        Math.abs(balance.closingBalance),

                    balanceType:
                        balance.closingBalance >= 0
                            ? (
                                ledger.nature === LedgerNature.DEBIT
                                    ? "DR"
                                    : "CR"
                            )
                            : (
                                ledger.nature === LedgerNature.DEBIT
                                    ? "CR"
                                    : "DR"
                            ),

                    gstin: ledger.gstin,

                    pan: ledger.pan,

                    isActive: ledger.isActive,

                    createdAt: ledger.createdAt,
                    updatedAt: ledger.updatedAt,
                };
            })
        );

        return {
            data: rows,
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

    static async getLedgerById(
        actor: any,
        ledgerId: string
    ) {
        if (!actor?.id) {
            throw new ApiError(
                "Unauthorized",
                401
            );
        }

        const ledger =
            await prisma.ledger.findUnique({
                where: {
                    id: ledgerId
                },

                include: {
                    group: true,
                    branch: true,
                    agency: true,
                    createdBy: true
                }
            });

        if (!ledger) {
            throw new ApiError(
                "Ledger not found",
                404
            );
        }

        if (ledger.branchId && !canAccessBranch(actor, ledger.branchId)) {
            throw new ApiError(
                "You do not have access to this ledger",
                403
            );
        }

        const [
            balance,
            voucherCount,
            outstanding
        ] = await Promise.all([

            this.calculateLedgerBalance(
                ledgerId
            ),

            prisma.ledgerEntry.count({
                where: {
                    ledgerId
                }
            }),

            ledger.agencyId && ledger.branchId
                ? await prisma.agencyOutstanding.findUnique({
                    where: {
                        agencyId_branchId: {
                            agencyId: ledger.agencyId,
                            branchId: ledger.branchId
                        }
                    }
                })
                : Promise.resolve(null)
        ]);

        let agencies: { id: string; name: string }[] = [];

        if (
            ledger.category === LedgerType.SALES ||
            ledger.category === LedgerType.PURCHASE
        ) {
            const voucherEntries =
                await prisma.ledgerEntry.findMany({
                    where: {
                        ledgerId
                    },
                    select: {
                        voucher: {
                            select: {
                                sourceId: true
                            }
                        }
                    }
                });

            const sourceIds =
                voucherEntries
                    .map(x => x.voucher.sourceId)
                    .filter(Boolean);

            if (ledger.category === LedgerType.SALES) {

                const sales =
                    await prisma.sale.findMany({
                        where: {
                            id: {
                                in: sourceIds
                            }
                        },
                        select: {
                            agency: {
                                select: {
                                    id: true,
                                    name: true
                                }
                            }
                        }
                    });

                agencies =
                    sales.map(x => x.agency);
            }

            if (ledger.category === LedgerType.PURCHASE) {

                const purchases =
                    await prisma.purchase.findMany({
                        where: {
                            id: {
                                in: sourceIds
                            }
                        },
                        select: {
                            agency: {
                                select: {
                                    id: true,
                                    name: true
                                }
                            }
                        }
                    });

                agencies =
                    purchases.map(x => x.agency);
            }
        }

        const ledgerData: any = {
            id: ledger.id,
            code: ledger.code,
            name: ledger.name,
            category: ledger.category,
            nature: ledger.nature,

            gstApplicable: ledger.gstApplicable,
            gstin: ledger.gstin,
            pan: ledger.pan,

            creditLimit: ledger.creditLimit
                ? money(ledger.creditLimit)
                : null,

            group: {
                id: ledger.group.id,
                code: ledger.group.code,
                name: ledger.group.name
            },

            branch: ledger.branch,

            isActive: ledger.isActive,

            createdBy: ledger.createdBy
        };

        if (ledger.agency) {
            ledgerData.agency = ledger.agency;
        }

        if (agencies.length > 0) {
            ledgerData.agencies = agencies;
        }

        return {

            ledger: ledgerData,

            balances: {

                openingBalance:
                    money(
                        ledger.openingBalance
                    ),
                
                // The stored balance of a shared ledger includes other branches.
                currentBalance:
                    restrictedBranchIds().length > 0 && !ledger.branch
                        ? balance.closingBalance
                        : money(
                            ledger.currentBalance
                        ),

                debit:
                    balance.totalDebit,

                credit:
                    balance.totalCredit,

                closingBalance:
                    Math.abs(
                        balance.closingBalance
                    ),

                balanceType:
                    balance.closingBalance >= 0
                        ? (
                            ledger.nature === LedgerNature.DEBIT
                                ? "DR"
                                : "CR"
                        )
                        : (
                            ledger.nature === LedgerNature.DEBIT
                                ? "CR"
                                : "DR"
                        )
            },

            outstanding:
                ledger.category === LedgerType.CUSTOMER ||
                ledger.category === LedgerType.VENDOR
                    ? {
                        amount: Math.abs(balance.closingBalance),

                        type:
                            ledger.category === LedgerType.CUSTOMER
                                ? "RECEIVABLE"
                                : "PAYABLE"
                    }
                    : null,

            statistics: {

                voucherCount
            }
        };
    }

    /**
     * Branch cash book or bank book, using the same Trial Balance heads:
     * Cash, Bank Accounts, and Bank OD & CC.
     * Cash payments imported with only an expense line still belong in Cash.
     * Payments that credit a Bank OD ledger belong under Bank OD & CC.
     */
    private static async getBranchFundBook(
        branch: { id: string; code: string; name: string },
        category: "CASH" | "BANK",
        startDate?: Date,
        endDate?: Date
    ) {
        if (startDate) startDate = istStartOfDay(startDate);
        if (endDate) endDate = istEndOfDay(endDate);
        const label = category === "CASH" ? "Cash" : "Bank";
        const ledgerGroups = await prisma.ledgerGroup.findMany({
            select: { id: true, code: true, name: true, parentId: true }
        });
        const groupById = new Map(ledgerGroups.map(group => [group.id, group]));
        const ancestorKeys = (groupId?: string | null) => {
            const keys: string[] = [];
            const seen = new Set<string>();
            let current = groupId ? groupById.get(groupId) : undefined;

            while (current && !seen.has(current.id)) {
                seen.add(current.id);
                keys.push(headingKey(current.name));
                if (current.code) keys.push(headingKey(current.code));
                current = current.parentId
                    ? groupById.get(current.parentId)
                    : undefined;
            }

            return keys;
        };
        const sectionFor = (groupId?: string | null) => {
            const keys = ancestorKeys(groupId);
            if (keys.some(key => key.includes("bankod") || key.includes("bankocc"))) {
                return "BANK_OD_CC" as const;
            }
            if (keys.includes("bankaccounts") || keys.includes("bankaccount")) {
                return "BANK_ACCOUNTS" as const;
            }
            if (keys.includes("cashinhand") || keys[0] === "cash") {
                return "CASH" as const;
            }
            return null;
        };

        const restrictBankNames = branch.id === TALLY_BANK_ACCOUNT_BRANCH_ID;
        const operationalBankAccountNumbers = restrictBankNames
            ? (await prisma.bankAccount.findMany({
                where: { branchId: branch.id, isActive: true },
                select: { accountNumber: true }
            })).map(account => account.accountNumber)
            : [];
        const fundGroupIds = ledgerGroups
            .filter(group => sectionFor(group.id))
            .map(group => group.id);
        const classifiedLedgers = fundGroupIds.length
            ? await prisma.ledger.findMany({
                where: { branchId: branch.id, isActive: true, groupId: { in: fundGroupIds } },
                select: {
                    id: true,
                    name: true,
                    code: true,
                    category: true,
                    nature: true,
                    groupId: true,
                    openingBalance: true,
                    openingDebit: true,
                    openingCredit: true,
                    openingBalanceDate: true
                }
            })
            : [];
        const displayLedgers: any[] = classifiedLedgers.filter(ledger => {
            const section = sectionFor(ledger.groupId);
            if (
                section === "BANK_ACCOUNTS" &&
                restrictBankNames &&
                !TALLY_BANK_ACCOUNT_ALLOWLIST.has(
                    normalizeTallyBankAccountName(ledger.name)
                ) &&
                !keepBankAccountTrialBalanceRow(
                    { account: ledger.name, ledgerCode: ledger.code },
                    operationalBankAccountNumbers
                )
            ) {
                return false;
            }
            return true;
        });
        const sectionByLedgerId = new Map(
            displayLedgers.map(ledger => [ledger.id, sectionFor(ledger.groupId)!])
        );
        const classifiedIds = classifiedLedgers.map(ledger => ledger.id);
        const fundIds = new Set(displayLedgers.map(ledger => ledger.id));

        const outstandingLedgers = await prisma.ledger.findMany({
            where: {
                branchId: branch.id,
                category: { in: [LedgerType.CUSTOMER, LedgerType.VENDOR] }
            },
            select: {
                id: true,
                category: true,
                nature: true,
                currentBalance: true,
                openingBalance: true,
                openingDebit: true,
                openingCredit: true,
                openingBalanceDate: true
            }
        });
        let amountReceivable = 0;
        let amountPayable = 0;
        const partyBalanceById = new Map<string, number>();
        if (endDate && outstandingLedgers.length) {
            const partyIds = outstandingLedgers.map(ledger => ledger.id);
            const [partyOpenings, partyEntries, partyJournals] = await Promise.all([
                prisma.ledgerEntry.findMany({
                    where: {
                        ledgerId: { in: partyIds },
                        voucher: {
                            voucherType: VoucherType.OPENING_BALANCE,
                            voucherDate: { lte: endDate }
                        }
                    },
                    select: {
                        ledgerId: true,
                        entryType: true,
                        amount: true,
                        voucher: { select: { voucherDate: true } }
                    }
                }),
                prisma.ledgerEntry.findMany({
                    where: {
                        ledgerId: { in: partyIds },
                        voucher: {
                            voucherType: { not: VoucherType.OPENING_BALANCE },
                            voucherDate: { lte: endDate }
                        }
                    },
                    select: {
                        ledgerId: true,
                        entryType: true,
                        amount: true,
                        voucher: { select: { voucherDate: true } }
                    }
                }),
                prisma.journal.findMany({
                    where: {
                        status: JournalStatus.APPROVED,
                        voucherId: null,
                        branchId: branch.id,
                        journalDate: { lte: endDate },
                        journalHead: { ledgerId: { in: partyIds } }
                    },
                    select: {
                        amount: true,
                        direction: true,
                        journalDate: true,
                        journalHead: { select: { ledgerId: true, type: true } }
                    }
                })
            ]);
            const openingsByParty = new Map<string, typeof partyOpenings>();
            for (const entry of partyOpenings) {
                const list = openingsByParty.get(entry.ledgerId) || [];
                list.push(entry);
                openingsByParty.set(entry.ledgerId, list);
            }
            const entriesByParty = new Map<string, typeof partyEntries>();
            for (const entry of partyEntries) {
                const list = entriesByParty.get(entry.ledgerId) || [];
                list.push(entry);
                entriesByParty.set(entry.ledgerId, list);
            }
            const journalsByParty = new Map<string, typeof partyJournals>();
            for (const journal of partyJournals) {
                const ledgerId = journal.journalHead.ledgerId;
                const list = journalsByParty.get(ledgerId) || [];
                list.push(journal);
                journalsByParty.set(ledgerId, list);
            }
            for (const ledger of outstandingLedgers) {
                const openings = openingsByParty.get(ledger.id) || [];
                let anchor: Date | null = null;
                let signed = 0;
                if (openings.length) {
                    anchor = openings[0].voucher.voucherDate;
                    for (const entry of openings) {
                        if (entry.voucher.voucherDate > anchor) anchor = entry.voucher.voucherDate;
                    }
                    const anchorDay = formatISTDateOnly(anchor);
                    const seen = new Set<string>();
                    for (const entry of openings) {
                        if (formatISTDateOnly(entry.voucher.voucherDate) !== anchorDay) continue;
                        const key = `${entry.entryType}|${money(entry.amount).toFixed(2)}`;
                        if (seen.has(key)) continue;
                        seen.add(key);
                        signed = money(signed + (entry.entryType === EntryType.DEBIT ? money(entry.amount) : -money(entry.amount)));
                    }
                } else if (
                    !ledger.openingBalanceDate ||
                    ledger.openingBalanceDate <= endDate
                ) {
                    const openingDebit = money(ledger.openingDebit);
                    const openingCredit = money(ledger.openingCredit);
                    signed = openingDebit || openingCredit
                        ? money(openingDebit - openingCredit)
                        : ledger.nature === LedgerNature.CREDIT
                            ? -money(ledger.openingBalance)
                            : money(ledger.openingBalance);
                    anchor = ledger.openingBalanceDate;
                }
                for (const entry of entriesByParty.get(ledger.id) || []) {
                    if (anchor && entry.voucher.voucherDate < anchor) continue;
                    signed = money(signed + (entry.entryType === EntryType.DEBIT ? money(entry.amount) : -money(entry.amount)));
                }
                for (const journal of journalsByParty.get(ledger.id) || []) {
                    if (anchor && journal.journalDate < anchor) continue;
                    const amount = money(journal.amount);
                    signed = money(signed + (getJournalDirection(journal) === JournalDirection.INWARD ? amount : -amount));
                }
                partyBalanceById.set(ledger.id, signed);
            }
        }
        for (const ledger of outstandingLedgers) {
            const balance = Math.abs(
                endDate
                    ? money(partyBalanceById.get(ledger.id) || 0)
                    : money(ledger.currentBalance)
            );
            if (ledger.category === LedgerType.CUSTOMER) amountReceivable += balance;
            else amountPayable += balance;
        }

        const signedOpening = (ledger: any) => {
            const openingDebit = money(ledger.openingDebit);
            const openingCredit = money(ledger.openingCredit);
            const legacyOpening = money(ledger.openingBalance);

            if (openingDebit || openingCredit) {
                return money(openingDebit - openingCredit);
            }

            return ledger.nature === LedgerNature.CREDIT
                ? -legacyOpening
                : legacyOpening;
        };

        const openingByLedger = new Map<string, number>(
            displayLedgers.map(ledger => [ledger.id, signedOpening(ledger)])
        );
        const addOpening = (ledgerId: string, amount: number) => {
            openingByLedger.set(
                ledgerId,
                money((openingByLedger.get(ledgerId) || 0) + amount)
            );
        };
        const anchorByLedger = new Map<string, Date>();
        const lastActivityByLedger = new Map<string, number>();

        const bookLedgerIds = displayLedgers
            .filter(ledger => {
                const section = sectionByLedgerId.get(ledger.id);
                return category === "CASH"
                    ? section === "CASH"
                    : section === "BANK_ACCOUNTS" || section === "BANK_OD_CC";
            })
            .map(ledger => ledger.id);

        const ledgerCategoryById = new Map<string, LedgerType>(
            displayLedgers.map(ledger => [ledger.id, ledger.category])
        );
        const bankVoucherTypeSet = new Set<VoucherType>([
            VoucherType.BANK_RECEIPT,
            VoucherType.BANK_PAYMENT,
            VoucherType.RECEIPT,
            VoucherType.PAYMENT,
            VoucherType.CONTRA
        ]);
        const isEligibleBookEntry = (
            ledgerId: string,
            voucherType: VoucherType,
            journals?: Array<{
                status: JournalStatus;
                paymentLedgerId?: string | null;
                journalHead?: { name: string; parent?: { name: string } | null } | null;
            }>
        ) => {
            // A journal paid through this very account always belongs in its book.
            if (journals?.some(journal => journal.paymentLedgerId === ledgerId)) return true;
            const ledgerCategory = ledgerCategoryById.get(ledgerId);
            if (ledgerCategory === LedgerType.CASH) {
                if (voucherType !== VoucherType.JOURNAL) return false;
                return Boolean(
                    journals?.some(
                        journal =>
                            journal.status === JournalStatus.APPROVED &&
                            headingKey(journal.journalHead?.name || "") === "cash" &&
                            headingKey(journal.journalHead?.parent?.name || "") === "cashinhand"
                    )
                );
            }
            if (ledgerCategory === LedgerType.BANK) {
                return bankVoucherTypeSet.has(voucherType);
            }
            return true;
        };

        if (bookLedgerIds.length > 0) {
            const activityRows = await prisma.ledgerEntry.findMany({
                where: { ledgerId: { in: bookLedgerIds } },
                select: { ledgerId: true, voucher: { select: { voucherDate: true } } }
            });
            for (const row of activityRows) {
                const time = row.voucher.voucherDate.getTime();
                if (time > (lastActivityByLedger.get(row.ledgerId) || 0)) {
                    lastActivityByLedger.set(row.ledgerId, time);
                }
            }
            const openingCutoff = startDate || endDate;
            const [openingLines, priorLines, priorJournals] = await Promise.all([
                prisma.ledgerEntry.findMany({
                    where: {
                        ledgerId: { in: bookLedgerIds },
                        voucher: {
                            voucherType: VoucherType.OPENING_BALANCE,
                            ...(openingCutoff ? { voucherDate: { lte: openingCutoff } } : {})
                        }
                    },
                    select: {
                        ledgerId: true,
                        entryType: true,
                        amount: true,
                        voucher: { select: { voucherDate: true } }
                    }
                }),
                startDate
                    ? prisma.ledgerEntry.findMany({
                        where: {
                            ledgerId: { in: bookLedgerIds },
                            voucher: {
                                voucherType: { not: VoucherType.OPENING_BALANCE },
                                voucherDate: { lt: startDate }
                            }
                        },
                        select: {
                            ledgerId: true,
                            entryType: true,
                            amount: true,
                            voucher: {
                                select: {
                                    voucherDate: true,
                                    voucherType: true,
                                    journals: {
                                        select: {
                                            status: true,
                                            paymentLedgerId: true,
                                            journalHead: {
                                                select: {
                                                    name: true,
                                                    parent: { select: { name: true } }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    })
                    : Promise.resolve([]),
                startDate
                    ? prisma.journal.findMany({
                        where: {
                            status: JournalStatus.APPROVED,
                            voucherId: null,
                            branchId: branch.id,
                            journalHead: { ledgerId: { in: bookLedgerIds } },
                            journalDate: { lt: startDate }
                        },
                        select: {
                            amount: true,
                            direction: true,
                            journalDate: true,
                            journalHead: { select: { ledgerId: true, type: true } }
                        }
                    })
                    : Promise.resolve([])
            ]);

            const openingsByLedger = new Map<string, typeof openingLines>();
            for (const line of openingLines) {
                if (startDate) {
                    const onStartDay = formatISTDateOnly(line.voucher.voucherDate) === formatISTDateOnly(startDate);
                    if (line.voucher.voucherDate >= startDate && !onStartDay) continue;
                }
                const list = openingsByLedger.get(line.ledgerId) || [];
                list.push(line);
                openingsByLedger.set(line.ledgerId, list);
            }

            for (const ledger of displayLedgers) {
                if (!bookLedgerIds.includes(ledger.id)) continue;
                const openings = openingsByLedger.get(ledger.id) || [];
                if (openings.length) {
                    let anchor = openings[0].voucher.voucherDate;
                    for (const line of openings) {
                        if (line.voucher.voucherDate > anchor) anchor = line.voucher.voucherDate;
                    }
                    const anchorDay = formatISTDateOnly(anchor);
                    const seen = new Set<string>();
                    let signed = 0;
                    for (const line of openings) {
                        if (formatISTDateOnly(line.voucher.voucherDate) !== anchorDay) continue;
                        const key = `${line.entryType}|${money(line.amount).toFixed(2)}`;
                        if (seen.has(key)) continue;
                        seen.add(key);
                        signed = money(signed + (line.entryType === EntryType.DEBIT ? money(line.amount) : -money(line.amount)));
                    }
                    openingByLedger.set(ledger.id, signed);
                    anchorByLedger.set(ledger.id, anchor);
                    continue;
                }

                const fieldDate = ledger.openingBalanceDate as Date | null;
                const fieldApplies = !fieldDate || !startDate || fieldDate < startDate ||
                    formatISTDateOnly(fieldDate) === formatISTDateOnly(startDate);
                if (!fieldApplies) {
                    openingByLedger.set(ledger.id, 0);
                    continue;
                }
                openingByLedger.set(ledger.id, signedOpening(ledger));
                if (fieldDate) anchorByLedger.set(ledger.id, fieldDate);
            }

            if (startDate) {
                for (const line of priorLines) {
                    if (!isEligibleBookEntry(line.ledgerId, line.voucher.voucherType, line.voucher.journals)) {
                        continue;
                    }
                    const anchor = anchorByLedger.get(line.ledgerId);
                    if (anchor && line.voucher.voucherDate < anchor) continue;
                    addOpening(
                        line.ledgerId,
                        line.entryType === EntryType.DEBIT ? money(line.amount) : -money(line.amount)
                    );
                }
                for (const journal of priorJournals) {
                    const ledgerId = journal.journalHead.ledgerId;
                    const anchor = anchorByLedger.get(ledgerId);
                    if (anchor && journal.journalDate < anchor) continue;
                    const amount = money(journal.amount);
                    addOpening(
                        ledgerId,
                        getJournalDirection(journal) === JournalDirection.INWARD ? amount : -amount
                    );
                }
            }
        }

        const startDay = startDate ? istCalendarDay(startDate) : null;
        const endDay = endDate ? istCalendarDay(endDate) : null;
        const inBookPeriod = (value: Date) => {
            const day = istCalendarDay(value);
            if (startDay && day < startDay) return false;
            if (endDay && day > endDay) return false;
            return true;
        };

        const voucherDateFilter = startDate || endDate
            ? {
                ...(startDate && { gte: startDate }),
                ...(endDate && { lte: endDate })
            }
            : undefined;

        const [vouchers, legacyJournals] = await Promise.all([
            bookLedgerIds.length > 0
                ? prisma.voucher.findMany({
                    where: {
                        AND: [
                            {
                                voucherType: { not: VoucherType.OPENING_BALANCE },
                                entries: {
                                    some: { ledgerId: { in: bookLedgerIds } }
                                }
                            },
                            ...(voucherDateFilter
                                ? [{ voucherDate: voucherDateFilter }]
                                : [])
                        ]
                    },
                    include: {
                        entries: {
                            select: {
                                ledgerId: true,
                                entryType: true,
                                amount: true,
                                ledger: {
                                    select: { name: true }
                                }
                            }
                        },
                        journals: {
                            select: {
                                status: true,
                                paymentLedgerId: true,
                                journalHead: {
                                    select: {
                                        name: true,
                                        parent: { select: { name: true } }
                                    }
                                }
                            }
                        },
                        transaction: {
                            select: {
                                transactionNo: true,
                                paymentMode: true,
                                paymentThrough: true,
                                agency: { select: { name: true } },
                                thirdPartyAgency: { select: { name: true } }
                            }
                        }
                    },
                    orderBy: [
                        { voucherDate: "asc" },
                        { createdAt: "asc" }
                    ]
                })
                : Promise.resolve([]),
            prisma.journal.findMany({
                where: {
                    status: JournalStatus.APPROVED,
                    voucherId: null,
                    branchId: branch.id,
                    ...(bookLedgerIds.length
                        ? { journalHead: { ledgerId: { in: bookLedgerIds } } }
                        : { id: { in: [] } }),
                    ...(voucherDateFilter
                        ? { journalDate: voucherDateFilter }
                        : {})
                },
                include: {
                    agency: { select: { name: true } },
                    journalHead: { select: { ledgerId: true, name: true, type: true } }
                },
                orderBy: { journalDate: "asc" }
            })
        ]);

        const buckets = new Map<string, Array<{ sortAt: number; voucherNo: string; row: any }>>();
        const pushMovement = (ledgerId: string, movement: { sortAt: number; voucherNo: string; row: any }) => {
            const rows = buckets.get(ledgerId) || [];
            rows.push(movement);
            buckets.set(ledgerId, rows);
        };

        const describeMovement = (
            voucherLabel: string,
            income: number,
            expense: number,
            counterNames: string[],
            narration: string,
            txn?: { agency?: { name: string } | null; thirdPartyAgency?: { name: string } | null }
        ) => {
            if (txn?.thirdPartyAgency) {
                return `${txn.thirdPartyAgency.name} paid on behalf of ${txn.agency?.name || "party"}`;
            }
            const party = counterNames.join(", ") || txn?.agency?.name;
            if (income > 0 && expense === 0) {
                return party
                    ? `${voucherLabel} received from ${party}`
                    : narration || `${voucherLabel} received`;
            }
            if (expense > 0 && income === 0) {
                return party
                    ? `${voucherLabel} paid to ${party}`
                    : narration || `${voucherLabel} paid`;
            }
            return narration || party || `${voucherLabel} voucher`;
        };

        for (const voucher of vouchers) {
            if (!inBookPeriod(voucher.voucherDate)) continue;
            const displayLines = voucher.entries.filter(entry =>
                fundIds.has(entry.ledgerId) &&
                isEligibleBookEntry(entry.ledgerId, voucher.voucherType, voucher.journals)
            );
            const amountsByLedger = new Map<string, { income: number; expense: number }>();

            for (const line of displayLines) {
                const anchor = anchorByLedger.get(line.ledgerId);
                if (!startDate && anchor && voucher.voucherDate < anchor) continue;
                const current = amountsByLedger.get(line.ledgerId) || { income: 0, expense: 0 };
                const amount = money(line.amount);
                if (line.entryType === EntryType.DEBIT) current.income = money(current.income + amount);
                else current.expense = money(current.expense + amount);
                amountsByLedger.set(line.ledgerId, current);
            }

            if (amountsByLedger.size === 0) continue;

            const txn = voucher.transaction.find(row => row.thirdPartyAgency)
                || voucher.transaction[0];

            for (const [ledgerId, amounts] of amountsByLedger) {
                if (amounts.income === 0 && amounts.expense === 0) continue;
                const section = sectionByLedgerId.get(ledgerId) || "CASH";
                const voucherLabel = section === "CASH" ? "Cash" : "Bank";
                const counterNames: string[] = Array.from(
                    new Set<string>(
                        voucher.entries
                            .filter(entry => entry.ledgerId !== ledgerId)
                            .map(entry => entry.ledger?.name)
                            .filter((name): name is string => Boolean(name))
                    )
                );
                const description = describeMovement(
                    voucherLabel,
                    amounts.income,
                    amounts.expense,
                    counterNames,
                    voucher.narration || "",
                    txn
                );

                pushMovement(ledgerId, {
                    sortAt: voucher.voucherDate.getTime(),
                    voucherNo: voucher.voucherNo,
                    row: {
                        date: formatISTDate(voucher.voucherDate),
                        transactionDate: voucher.voucherDate,
                        voucherNo: voucher.voucherNo,
                        voucherType: voucher.voucherType,
                        paymentMode: txn?.paymentMode ?? null,
                        paymentThrough: txn?.paymentThrough
                            ?? (section === "CASH" ? PaymentType.CASH : null),
                        description,
                        narration: description,
                        income: amounts.income,
                        expense: amounts.expense,
                        debit: amounts.income,
                        credit: amounts.expense
                    }
                });
            }
        }

        for (const journal of legacyJournals) {
            if (!inBookPeriod(journal.journalDate)) continue;
            const inward = getJournalDirection(journal) === JournalDirection.INWARD;
            const amount = money(journal.amount);

            if (amount === 0) {
                continue;
            }

            const party = journal.agency?.name || journal.journalHead?.name;
            const description = inward
                ? (party
                    ? `${label} received from ${party}`
                    : journal.remarks || `${label} received`)
                : (party
                    ? `${label} paid to ${party}`
                    : journal.remarks || `${label} paid`);
            const voucherType = inward
                ? (category === "CASH"
                    ? VoucherType.CASH_RECEIPT
                    : VoucherType.BANK_RECEIPT)
                : (category === "CASH"
                    ? VoucherType.CASH_PAYMENT
                    : VoucherType.BANK_PAYMENT);

            if (!fundIds.has(journal.journalHead.ledgerId)) continue;
            const journalAnchor = anchorByLedger.get(journal.journalHead.ledgerId);
            if (!startDate && journalAnchor && journal.journalDate < journalAnchor) continue;

            const section = sectionByLedgerId.get(journal.journalHead.ledgerId) || "CASH";
            pushMovement(journal.journalHead.ledgerId, {
                sortAt: journal.journalDate.getTime(),
                voucherNo: journal.voucherNo || journal.serialNo || "JOURNAL",
                row: {
                    date: formatISTDate(journal.journalDate),
                    transactionDate: journal.journalDate,
                    voucherNo: journal.voucherNo || journal.serialNo || "JOURNAL",
                    voucherType,
                    paymentMode: journal.paymentMode,
                    paymentThrough: journal.paymentThrough
                        ?? (section === "CASH" ? PaymentType.CASH : null),
                    description,
                    narration: description,
                    income: inward ? amount : 0,
                    expense: inward ? 0 : amount,
                    debit: inward ? amount : 0,
                    credit: inward ? 0 : amount
                }
            });
        }

        const subGroupNameFor = (ledger: any, sectionKey: "CASH" | "BANK_ACCOUNTS" | "BANK_OD_CC") => {
            if (!ledger.groupId) return null;
            const grp = groupById.get(ledger.groupId);
            if (!grp) return null;
            const key = headingKey(grp.name);
            if (sectionKey === "BANK_ACCOUNTS" && key !== "bankaccounts" && key !== "bankaccount") {
                return grp.name;
            }
            if (sectionKey === "CASH" && key !== "cashinhand" && key !== "cash") {
                return grp.name;
            }
            return null;
        };

        const mergedStatementFor = (
            groupLedgers: any[],
            sectionKey: "CASH" | "BANK_ACCOUNTS" | "BANK_OD_CC"
        ) => {
            const sortedLedgers = [...groupLedgers].sort((a, b) => {
                const aRows = (buckets.get(a.id) || []).length;
                const bRows = (buckets.get(b.id) || []).length;
                if (aRows !== bRows) return bRows - aRows;
                return Math.abs(openingByLedger.get(b.id) || 0) - Math.abs(openingByLedger.get(a.id) || 0);
            });
            const primary = sortedLedgers[0];
            const opening = money(
                groupLedgers.reduce((sum, l) => sum + (openingByLedger.get(l.id) || 0), 0)
            );
            const rows = groupLedgers.flatMap(l => buckets.get(l.id) || []).filter(movement => {
                const raw = movement.row.transactionDate;
                return raw ? inBookPeriod(new Date(raw)) : true;
            });
            rows.sort((a, b) => a.sortAt - b.sortAt || a.voucherNo.localeCompare(b.voucherNo));
            let balance = opening;
            const voucherRows = rows.map((movement, index) => {
                balance = money(balance + Number(movement.row.income || 0) - Number(movement.row.expense || 0));
                return {
                    serialNo: index + 1,
                    ...movement.row,
                    ledgerId: primary.id,
                    ledgerName: primary.name,
                    balance,
                    balanceType: balance >= 0 ? "Dr" : "Cr"
                };
            });
            const totalIncome = money(voucherRows.reduce((sum, row) => sum + row.income, 0));
            const totalExpense = money(voucherRows.reduce((sum, row) => sum + row.expense, 0));
            const closingBalance = money(opening + totalIncome - totalExpense);
            const entries = opening !== 0 || startDate
                ? [{
                    serialNo: 0,
                    date: startDate ? formatISTDate(startDate) : "",
                    transactionDate: startDate || null,
                    voucherNo: "OB",
                    voucherType: "OPENING_BALANCE",
                    description: "Opening Balance",
                    narration: "Opening Balance",
                    ledgerId: primary.id,
                    ledgerName: primary.name,
                    income: 0,
                    expense: 0,
                    debit: 0,
                    credit: 0,
                    balance: opening,
                    balanceType: opening >= 0 ? "Dr" : "Cr"
                }, ...voucherRows]
                : voucherRows;

            return {
                id: primary.id,
                name: primary.name,
                code: primary.code,
                subGroupName: subGroupNameFor(primary, sectionKey),
                openingBalance: opening,
                summary: {
                    openingBalance: opening,
                    totalTransactions: voucherRows.length,
                    totalIncome,
                    totalExpense,
                    closingBalance,
                    closingDebit: closingBalance > 0 ? closingBalance : 0,
                    closingCredit: closingBalance < 0 ? money(-closingBalance) : 0
                },
                entries
            };
        };

        const sections = category === "CASH"
            ? [{ key: "CASH" as const, name: "Cash-in-hand" }]
            : [
                { key: "BANK_ACCOUNTS" as const, name: "Bank Accounts" },
                { key: "BANK_OD_CC" as const, name: "Bank OD A/c & CC A/c" }
            ];

        const groups = sections.map(section => {
            const sectionLedgers = (() => {
                const inSection = displayLedgers.filter(
                    ledger => sectionByLedgerId.get(ledger.id) === section.key
                );
                const byName = new Map<string, any[]>();
                for (const ledger of inSection) {
                    const key = headingKey(ledger.name);
                    const list = byName.get(key) || [];
                    list.push(ledger);
                    byName.set(key, list);
                }
                return [...byName.values()]
                    .map(list => mergedStatementFor(list, section.key))
                    .filter(ledger =>
                        ledger.summary.totalTransactions > 0 ||
                        ledger.summary.openingBalance !== 0 ||
                        ledger.summary.closingBalance !== 0
                    )
                    .sort((a, b) => a.name.localeCompare(b.name));
            })();
            const openingBalance = money(sectionLedgers.reduce((sum, ledger) => sum + ledger.summary.openingBalance, 0));
            const totalIncome = money(sectionLedgers.reduce((sum, ledger) => sum + ledger.summary.totalIncome, 0));
            const totalExpense = money(sectionLedgers.reduce((sum, ledger) => sum + ledger.summary.totalExpense, 0));
            const totalTransactions = sectionLedgers.reduce((sum, ledger) => sum + ledger.summary.totalTransactions, 0);
            const closingDebit = money(sectionLedgers.reduce((sum, ledger) => sum + ledger.summary.closingDebit, 0));
            const closingCredit = money(sectionLedgers.reduce((sum, ledger) => sum + ledger.summary.closingCredit, 0));

            return {
                key: section.key,
                name: section.name,
                summary: {
                    openingBalance,
                    totalTransactions,
                    totalIncome,
                    totalExpense,
                    closingBalance: money(openingBalance + totalIncome - totalExpense),
                    closingDebit,
                    closingCredit
                },
                ledgers: sectionLedgers
            };
        }).filter(group => group.ledgers.length > 0);

        const entries = groups.flatMap(group =>
            group.ledgers.flatMap(ledger =>
                ledger.entries.map(entry => ({
                    ...entry,
                    groupName: group.name,
                    groupKey: group.key
                }))
            )
        );
        const openingBalance = money(groups.reduce((sum, group) => sum + group.summary.openingBalance, 0));
        const totalIncome = money(groups.reduce((sum, group) => sum + group.summary.totalIncome, 0));
        const totalExpense = money(groups.reduce((sum, group) => sum + group.summary.totalExpense, 0));
        const closingDebit = money(groups.reduce((sum, group) => sum + group.summary.closingDebit, 0));
        const closingCredit = money(groups.reduce((sum, group) => sum + group.summary.closingCredit, 0));

        return {
            branch: {
                id: branch.id,
                code: branch.code,
                name: branch.name,
                amountReceivable: money(amountReceivable),
                amountPayable: money(amountPayable)
            },
            category,
            summary: {
                openingBalance,
                totalTransactions: groups.reduce((sum, group) => sum + group.summary.totalTransactions, 0),
                totalIncome,
                totalExpense,
                closingBalance: money(openingBalance + totalIncome - totalExpense),
                closingDebit,
                closingCredit
            },
            groups,
            entries
        };
    }

    static async getLedgerByBranchId(
        actor: any,
        branchId: string,
        category?:
            | "ACCOUNTING_LEDGER"
            | "CASH"
            | "BANK"
            | "GST"
            | "DEBTORS"
            | "CREDITORS",
             query?: {
                startDate?: string;
                endDate?: string;
                book?: "CASH" | "BANK";
            }
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        if (!canAccessBranch(actor, branchId)) {
            throw new ApiError(
                "You do not have access to this branch",
                403
            );
        }

        const startDate =
            query?.startDate
                ? parseDate(
                    query.startDate,
                    "startDate"
                )
                : undefined;

        const endDate =
            query?.endDate
                ? parseDate(
                    query.endDate,
                    "endDate"
                )
                : undefined;

                if (startDate) {

                    startDate.setHours(
                        0,
                        0,
                        0,
                        0
                    );
                }

                if (endDate) {

                    endDate.setHours(
                        23,
                        59,
                        59,
                        999
                    );
                }

                if (startDate && endDate && startDate > endDate) {
                    throw new ApiError("startDate cannot be after endDate", 400);
                }

        const branch =
            await prisma.branch.findUnique({
                where: {
                    id: branchId
                }
            });

        if (!branch) {
            throw new ApiError(
                "Branch not found",
                404
            );
        }

        const fundCategory = category === "CASH" || category === "BANK"
            ? category
            : query?.book;

        if (fundCategory === "CASH" || fundCategory === "BANK") {
            let bookStartDate = startDate;
            let bookEndDate = endDate;
            if (!bookStartDate) {
                bookStartDate = parseDate("2025-04-01", "startDate");
                bookStartDate.setHours(0, 0, 0, 0);
            }
            if (!bookEndDate) {
                bookEndDate = parseDate("2026-03-31", "endDate");
                bookEndDate.setHours(23, 59, 59, 999);
            }
            return this.getBranchFundBook(
                branch,
                fundCategory,
                bookStartDate,
                bookEndDate
            );
        }

        const ledgers =
            await prisma.ledger.findMany({
                where: {
                    branchId
                },

                include: {
                    group: true,
                    branch: true,
                    agency: true
                },

                orderBy: {
                    name: "asc"
                }
            });

        const ledgerRows =
            await Promise.all(
                ledgers.map(async ledger => {

                    const balance =
                        await this.calculateLedgerBalance(
                            ledger.id
                        );

                    return {
                        id: ledger.id,
                        code: ledger.code,
                        name: ledger.name,
                        category: ledger.category,
                        nature: ledger.nature,

                        group: {
                            code: ledger.group.code,
                            name: ledger.group.name
                        },

                        branch: ledger.branch
                            ? {
                                id: ledger.branch.id,
                                code: ledger.branch.code,
                                name: ledger.branch.name
                            }
                            : null,

                        agency: ledger.agency
                            ? {
                                id: ledger.agency.id,
                                name: ledger.agency.name
                            }
                            : null,

                        openingBalance:
                            money(ledger.openingBalance),

                        debit:
                            balance.totalDebit,

                        credit:
                            balance.totalCredit,

                        closingBalance:
                            Math.abs(balance.closingBalance),

                        balanceType:
                            resolveBalanceType(
                                balance.closingBalance,
                                ledger.nature
                            ),

                        gstin: ledger.gstin,
                        pan: ledger.pan,

                        isActive:
                            ledger.isActive,

                        createdAt:
                            ledger.createdAt,

                        updatedAt:
                            ledger.updatedAt
                    };
                })
            );

        const inward =
            await prisma.transaction.aggregate({
                where: {
                    branchId,
                    direction: TransactionDirection.INWARD
                },
                _sum: {
                    amount: true
                }
            });

        const outward =
            await prisma.transaction.aggregate({
                where: {
                    branchId,
                    direction: TransactionDirection.OUTWARD
                },
                _sum: {
                    amount: true
                }
            });

        switch (category) {

                case "GST":

                    const gstLedgers =
                        ledgerRows.filter(
                            x =>
                                x.category === LedgerType.GST
                        );

                    return {
                        branch: {
                            id: branch.id,
                            code: branch.code,
                            name: branch.name
                        },

                        category: "GST",

                        summary: {
                            totalGSTLedgers:
                                gstLedgers.length,

                            totalDebit:
                                money(
                                    gstLedgers.reduce(
                                        (sum, x) => sum + x.debit,
                                        0
                                    )
                                ),

                            totalCredit:
                                money(
                                    gstLedgers.reduce(
                                        (sum, x) => sum + x.credit,
                                        0
                                    )
                                ),

                            totalBalance:
                                money(
                                    gstLedgers.reduce(
                                        (sum, x) => sum + x.closingBalance,
                                        0
                                    )
                                ),

                            createdAt:
                                gstLedgers.length
                                    ? gstLedgers.reduce(
                                        (a, b) =>
                                            a.createdAt < b.createdAt
                                                ? a
                                                : b
                                    ).createdAt
                                    : null,

                            updatedAt:
                                gstLedgers.length
                                    ? gstLedgers.reduce(
                                        (a, b) =>
                                            a.updatedAt > b.updatedAt
                                                ? a
                                                : b
                                    ).updatedAt
                                    : null
                        },

                        ledgers: gstLedgers
                    };

            case "DEBTORS":

                const debtorLedgers =
                    ledgers.filter(
                        x =>
                            x.category === LedgerType.CUSTOMER
                    );

                const statements =
                    await Promise.all(

                        debtorLedgers.map(
                            async ledger => {

                                const statement =
                                    await this.getLedgerStatement(
                                        actor,
                                        ledger.id,
                                        {
                                            startDate: query?.startDate,
                                            endDate: query?.endDate,
                                            page: 1,
                                            limit: 100000
                                        }
                                    );

                                return {
                                    ledger: {
                                        id: ledger.id,
                                        name: ledger.name,
                                        code: ledger.code,
                                        agency: ledger.agency
                                    },

                                    entries:
                                        statement.entries,

                                    summary:
                                        statement.summary
                                };
                            }
                        )
                    );

                return {

                    branch,

                    category: "DEBTORS",

                    data:
                        statements
                };
            case "CREDITORS": {
                const ledgerGroups = await prisma.ledgerGroup.findMany({
                    select: { id: true, name: true, parentId: true }
                });
                const currentLiabilityIds = new Set(
                    ledgerGroups
                        .filter(group => headingKey(group.name) === "currentliabilities")
                        .map(group => group.id)
                );
                const tallyCreditors = ledgerGroups.find(group =>
                    headingKey(group.name) === "sundrycreditors" &&
                    group.parentId != null &&
                    currentLiabilityIds.has(group.parentId)
                );
                const tallyCreditorGroupIds = tallyCreditors
                    ? descendantGroupIds(ledgerGroups, tallyCreditors.id)
                    : new Set<string>();
                const creditorLedgers = tallyCreditorGroupIds.size
                    ? ledgers.filter(ledger => tallyCreditorGroupIds.has(ledger.groupId))
                    : ledgers.filter(ledger => ledger.category === LedgerType.VENDOR);

                const statemnt =
                    await Promise.all(

                        creditorLedgers.map(
                            async ledger => {

                                const statement =
                                    await this.getLedgerStatement(
                                        actor,
                                        ledger.id,
                                        {
                                            startDate: query?.startDate,
                                            endDate: query?.endDate,
                                            page: 1,
                                            limit: 100000
                                        }
                                    );

                                return {
                                    ledger: {
                                        id: ledger.id,
                                        name: ledger.name,
                                        code: ledger.code,
                                        agency: ledger.agency
                                    },

                                    entries:
                                        statement.entries,

                                    summary:
                                        statement.summary
                                };
                            }
                        )
                    );

                return {

                    branch,

                    category: "CREDITORS",

                    data:
                        statemnt
                };
            }
            case "ACCOUNTING_LEDGER":
            default: {

                let openingBalance = 0;

                if (startDate) {

                    const previousDayEnd =
                        startDate
                            ? new Date(startDate)
                            : null;

                    if (previousDayEnd) {

                        previousDayEnd.setMilliseconds(
                            previousDayEnd.getMilliseconds() - 1
                        );
                    }

                    const previousTransactions =
                        await prisma.transaction.findMany({

                            where: {

                                branchId,

                                status:
                                    TransactionStatus.APPROVED,

                                ...(previousDayEnd && {
                                    createdAt: {
                                        lte: previousDayEnd
                                    }
                                })
                            }
                        });


                    openingBalance =
                        previousTransactions.reduce(
                            (balance, txn) => {

                                const amount =
                                    Number(txn.amount);

                                return txn.direction ===
                                    TransactionDirection.INWARD
                                    ? balance + amount
                                    : balance - amount;

                            },
                            0
                        );
                }

                const transactions =
                    await prisma.transaction.findMany({

                        where: {

                            branchId,

                            status:
                                TransactionStatus.APPROVED,

                            ...(startDate || endDate
                                ? {
                                    createdAt: {
                                        ...(startDate && {
                                            gte: startDate
                                        }),
                                        ...(endDate && {
                                            lte: endDate
                                        })
                                    }
                                }
                                : {})
                        },

                        include: {
                            agency: true,
                            thirdPartyAgency: true,
                            sale: {
                                select: {
                                    voucherType: true,
                                    invoiceNo: true
                                }
                            },
                            purchase: {
                                select: {
                                    voucherType: true,
                                    invoiceNo: true
                                }
                            }
                        },

                        orderBy: {
                            createdAt: "asc"
                        }
                    });
                    

                let balance = openingBalance;

                const entries = [

                    {
                        serialNo: 0,
                        date: null,
                        description: "Opening Balance",
                        income: 0,
                        expense: 0,
                        balance: openingBalance
                    },

                    ...transactions.map(
                        (txn, index) => {

                            const income =
                                txn.direction ===
                                    TransactionDirection.INWARD
                                    ? Number(txn.amount)
                                    : 0;

                            const expense =
                                txn.direction ===
                                    TransactionDirection.OUTWARD
                                    ? Number(txn.amount)
                                    : 0;

                            balance =
                                balance +
                                income -
                                expense;

                            let description = "";

                            if (
                                txn.thirdPartyAgency
                            ) {

                                description =
                                    `${txn.thirdPartyAgency.name} paid on behalf of ${txn.agency?.name}`;

                            } else if (
                                txn.direction ===
                                TransactionDirection.INWARD
                            ) {

                                description =
                                    `Amount received from ${txn.agency?.name}`;

                            } else {

                                description =
                                    `Amount paid to ${txn.agency?.name}`;
                            }

                            return {

                                serialNo: index + 1,

                                transactionDate: txn.createdAt,

                                voucherType:
                                    txn.sale?.voucherType ??
                                    txn.purchase?.voucherType ??
                                    "-",

                                voucherNo:
                                    txn.sale?.invoiceNo ??
                                    txn.purchase?.invoiceNo ??
                                    txn.transactionNo,

                                paymentMode:
                                    txn.paymentMode,

                                description,

                                income,

                                expense,

                                balance
                            };
                        }
                    )
                ];

                return {

                    branch: {
                        id: branch.id,
                        code: branch.code,
                        name: branch.name
                    },

                    category:
                        "ACCOUNTING_LEDGER",

                    summary: {

                        openingBalance,

                        totalIncome:
                            entries.reduce(
                                (sum, row) =>
                                    sum +
                                    Number(
                                        row.income || 0
                                    ),
                                0
                            ),

                        totalExpense:
                            entries.reduce(
                                (sum, row) =>
                                    sum +
                                    Number(
                                        row.expense || 0
                                    ),
                                0
                            ),

                        closingBalance:
                            balance
                    },

                    entries
                };
            }
        }
    }

    static async getLedgerByAgencyId(
        actor: any,
        agencyId: string,
        category?: 
            | "ACCOUNTING_LEDGER"
            | "CASH"
            | "DEBTORS"
            | "CREDITORS",
             query?: {
                startDate?: string;
                endDate?: string;
            }
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const agency =
            await prisma.agency.findUnique({
                where: {
                    id: agencyId
                }
            });

        if (!agency) {
            throw new ApiError("Agency not found", 404);
        }

        const startDate =
            query?.startDate
                ? parseDate(
                    query.startDate,
                    "startDate"
                )
                : undefined;

        const endDate =
            query?.endDate
                ? parseDate(
                    query.endDate,
                    "endDate"
                )
                : undefined;

        const ledgers = await prisma.ledger.findMany({
            where: {
                OR: [
                    { agencyId },
                    {
                        journalHeads: {
                            some: {
                                journals: {
                                    some: {
                                        agencyId,
                                        status: JournalStatus.APPROVED
                                    }
                                }
                            }
                        }
                    }
                ]
            },

            include: {
                group: true,
                branch: true,
                agency: true,
                journalHeads: {
                    select: { id: true }
                }
            },

            orderBy: {
                name: "asc"
            }
        });

        const ledgerRows =
            await Promise.all(
                ledgers.map(async ledger => {

                    const balance =
                        await this.calculateLedgerBalance(
                            ledger.id
                        );

                    return {
                        id: ledger.id,
                        code: ledger.code,
                        name: ledger.name,
                        category: ledger.category,
                        nature: ledger.nature,

                        group: {
                            code: ledger.group.code,
                            name: ledger.group.name
                        },

                        branch: ledger.branch
                            ? ledger.branch
                            : null,

                        agency: ledger.agency!,

                        openingBalance:
                            money(ledger.openingBalance),

                        debit:
                            balance.totalDebit,

                        credit:
                            balance.totalCredit,

                        closingBalance:
                            Math.abs(balance.closingBalance),

                        balanceType:
                            resolveBalanceType(
                                balance.closingBalance,
                                ledger.nature
                            ),

                        gstin: ledger.gstin,

                        isActive:
                            ledger.isActive,

                        createdAt:
                            ledger.createdAt,

                        updatedAt:
                            ledger.updatedAt
                    };
                })
            );

        switch (category) {
            
            case "CASH": {

                const transactions =
                    await prisma.transaction.findMany({

                        where: {

                            status:
                                TransactionStatus.APPROVED,

                            paymentMode:
                                PaymentMode.OFFLINE,

                            OR: [
                                {
                                    agencyId
                                },
                                {
                                    thirdPartyAgencyId: agencyId
                                }
                            ]
                        },

                        include: {
                            agency: true,
                            thirdPartyAgency: true,
                            branch: true
                        },

                        orderBy: {
                            createdAt: "desc"
                        }
                    });

                    // console.table(
                    //     transactions.map(x => ({
                    //         transactionNo: x.transactionNo,
                    //         agencyId: x.agencyId,
                    //         agencyName: x.agency?.name,
                    //         thirdPartyAgencyId: x.thirdPartyAgencyId,
                    //         amount: x.amount
                    //     }))
                    // );

                let runningBalance = 0;

                const rows =
                    transactions
                        .sort(
                            (a, b) =>
                                a.createdAt.getTime() -
                                b.createdAt.getTime()
                        )
                        .map(txn => {

                            const debit =
                                txn.direction === TransactionDirection.INWARD
                                    ? Number(txn.amount)
                                    : 0;

                            const credit =
                                txn.direction === TransactionDirection.OUTWARD
                                    ? Number(txn.amount)
                                    : 0;

                            runningBalance =
                                runningBalance +
                                debit -
                                credit;

                            return {

                                date:
                                    formatISTDate(txn.createdAt),

                                voucherNo:
                                    txn.transactionNo,

                                particular:
                                    txn.thirdPartyAgencyId
                                        ? `${txn.agency?.name} via ${txn.thirdPartyAgency?.name}`
                                        : txn.agency?.name,

                                debit,

                                credit,

                                balance:
                                    runningBalance
                            };
                        });

                const agencyLedgers =
                    await prisma.ledger.findMany({
                        where: {
                            agencyId,
                            category: {
                                in: [
                                    LedgerType.CUSTOMER,
                                    LedgerType.VENDOR
                                ]
                            }
                        }
                    });

                let amountReceivable = 0;
                let amountPayable = 0;

                for (const ledger of agencyLedgers) {

                    const balance =
                        await this.calculateLedgerBalance(
                            ledger.id
                        );

                    if (
                        ledger.category === LedgerType.CUSTOMER
                    ) {

                        amountReceivable +=
                            Math.abs(
                                balance.closingBalance
                            );
                    }

                    if (
                        ledger.category === LedgerType.VENDOR
                    ) {

                        amountPayable +=
                            Math.abs(
                                balance.closingBalance
                            );
                    }
                }
        return {

            agency: {
                id: agency.id,
                name: agency.name,
                type: agency.type,
                gstin: agency.gstin,

                amountReceivable:
                    money(amountReceivable),

                amountPayable:
                    money(amountPayable)
            },

            category: "CASH",

            summary: {

            totalTransactions:
                rows.length,
            },

                entries:
                    rows
                };
            }

            case "ACCOUNTING_LEDGER":
            default: {
                try {
                    
                                    const accountingLedgers =
                                        ledgers.filter(
                                            x =>
                                                x.category === LedgerType.CUSTOMER ||
                                                x.category === LedgerType.VENDOR ||
                                                // Imported journal heads use JOURNAL ledgers.
                                                // Include them in the agency financial ledger.
                                                x.journalHeads?.length > 0
                                        );
                    
                                    if (accountingLedgers.length === 0) {
                                        return {
                                            agency,
                                            category: "ACCOUNTING_LEDGER",
                    
                                            summary: {
                                                openingBalance: 0,
                                                totalPurchases: 0,
                                                totalPayments: 0,
                                                closingBalance: 0
                                            },
                    
                                            entries: []
                                        };
                                    }
                    
                                    let openingBalance = 0;
                                    let totalPurchases = 0;
                                    let totalPayments = 0;
                    
                                    const allEntries: any[] = [];
                    
                                    for (const ledger of accountingLedgers) {
                    
                                        const statement =
                                            await this.getLedgerStatement(
                                                actor,
                                                ledger.id,
                                                {
                                                    startDate: query?.startDate,
                                                    endDate: query?.endDate
                                                }
                                            );
                    
                                        openingBalance +=
                                            Number(
                                                statement.summary.openingBalance || 0
                                            );
                    
                                        allEntries.push(
                                            ...statement.entries
                                                .filter(
                                                    row => row.type !== "OPENING"
                                                )
                                                .map(row => {
                    
                                                    const debit =
                                                        Number(row.debit || 0);
                    
                                                    const credit =
                                                        Number(row.credit || 0);
                    
                                                    totalPurchases += debit;
                                                    totalPayments += credit;
                    
                                                    let particular =
                                                        row.narration ||
                                                        `${row.voucherType} Voucher`;
                                                    if (
                                                        row.voucherType === VoucherType.CONTRA
                                                    ) {
                    
                                                        const thirdParty =
                                                            row.counterLedgers?.[0]?.name;
                    
                                                        particular =
                                                            thirdParty
                                                                ? `Payment via ${thirdParty}`
                                                                : "Third Party Payment";
                                                    }
                    
                                                    const paymentMethod =
                                                            row.paymentThrough ||
                                                            row.paymentMode ||
                                                            row.paymentType;
                    
                    
                                                    if (
                                                        row.voucherType === VoucherType.SALE
                                                    ) {
                                                        particular =
                                                            `Sale Invoice ${row.invoiceNo || row.voucherNo}`;
                                                    }
                    
                                                    if (
                                                        row.voucherType === VoucherType.PURCHASE
                                                    ) {
                                                        particular =
                                                            `Purchase Invoice ${row.invoiceNo || row.voucherNo}`;
                                                    }
                    
                                                    if (
                                                        row.voucherType === VoucherType.RECEIPT ||
                                                        row.voucherType === VoucherType.CASH_RECEIPT ||
                                                        row.voucherType === VoucherType.BANK_RECEIPT
                                                    ) {
                    
                                                        particular =
                                                            paymentMethod
                                                                ? `Payment received through ${String(paymentMethod)
                                                                    .toUpperCase()}`
                                                                : "Payment received";
                                                    }
                    
                                                    if (
                                                        row.voucherType === VoucherType.PAYMENT ||
                                                        row.voucherType === VoucherType.CASH_PAYMENT ||
                                                        row.voucherType === VoucherType.BANK_PAYMENT
                                                    ) {
                    
                                                        particular =
                                                            paymentMethod
                                                                ? `Payment made through ${String(paymentMethod)
                                                                    .toUpperCase()}`
                                                                : "Payment made";
                                                    }
                    
                                                    return {
                                                        date: row.date,
                                                        voucherNo:
                                                            row.invoiceNo ||
                                                            row.voucherNo,
                                                        particular,
                                                        debit,
                                                        credit,
                                                        balance:
                                                            row.runningBalance,
                                                        ...(row.rcm ? { rcm: row.rcm } : {})
                                                    };
                                                })
                                        );
                                    }
                    
                                    allEntries.sort(
                                        (a, b) =>
                                            new Date(a.date).getTime() -
                                            new Date(b.date).getTime()
                                    );
                    
                                    const entries = [
                    
                                        {
                                            date:
                                                startDate
                                                    ? formatISTDate(startDate)
                                                    : "",
                    
                                            voucherNo: "OB",
                    
                                            particular: "Opening Balance",
                    
                                            debit: 0,
                    
                                            credit: 0,
                    
                                            balance: openingBalance
                                        },
                    
                                        ...allEntries.map(row => ({
                                            ...row,
                                            date:
                                                formatISTDate(row.date)
                                        }))
                                    ];
                    
                                    return {
                    
                                        agency: {
                                            id: agency.id,
                                            name: agency.name,
                                            type: agency.type,
                                            gstin: agency.gstin,
                                            contactPerson: agency.contactPerson,
                                            mobileNumber: agency.mobileNumber,
                                            email: agency.email
                                        },
                    
                                        category: "ACCOUNTING_LEDGER",
                    
                                        summary: {
                    
                                            openingBalance:
                                                money(openingBalance),
                    
                                            totalPurchases:
                                                money(totalPurchases),
                    
                                            totalPayments:
                                                money(totalPayments),
                    
                                            closingBalance:
                                                money(
                                                    openingBalance +
                                                    totalPurchases -
                                                    totalPayments
                                                )
                                        },
                    
                                        entries
                                    };
                    
                } catch (error) {
                    console.error("Error fetching accounting ledger for agency:", error);
                    throw error
                }
            }
        }
    }

    static async getCompanyLedger(
        actor: any,
        query?: {
            branchId?: string;
            startDate?: string;
            endDate?: string;
            page?: number;
            limit?: number;
            export?: boolean;
        }
    ) {

        if (!actor?.id) {
            throw new ApiError(
                "Unauthorized",
                401
            );
        }

        const branchId = resolveRequestedBranchId(actor, query?.branchId);

        const startDate =
            query?.startDate
                ? parseDate(
                    query.startDate,
                    "startDate"
                )
                : undefined;

        const endDate =
            query?.endDate
                ? parseDate(
                    query.endDate,
                    "endDate"
                )
                : undefined;

                let openingBalance = 0;

                if (startDate) {
                    // Aggregate prior period instead of hydrating every row.
                    const previousTxnWhere: Prisma.TransactionWhereInput = {
                        status: TransactionStatus.APPROVED,
                        ...(branchId && { branchId }),
                        createdAt: { lt: startDate }
                    };
                    const previousJournalWhere: Prisma.JournalWhereInput = {
                        status: "APPROVED",
                        // No money moves in an automatic reverse-charge entry.
                        rcmAccount: null,
                        ...(branchId && { branchId }),
                        journalDate: { lt: startDate }
                    };

                    const [
                        previousTxnIn,
                        previousTxnOut,
                        previousJournals
                    ] = await Promise.all([
                        prisma.transaction.aggregate({
                            where: {
                                ...previousTxnWhere,
                                direction: TransactionDirection.INWARD
                            },
                            _sum: { amount: true }
                        }),
                        prisma.transaction.aggregate({
                            where: {
                                ...previousTxnWhere,
                                direction: TransactionDirection.OUTWARD
                            },
                            _sum: { amount: true }
                        }),
                        prisma.journal.findMany({
                            where: previousJournalWhere,
                            select: {
                                amount: true,
                                direction: true,
                                ...journalGstFields,
                                journalHead: { select: { type: true } }
                            }
                        })
                    ]);

                    openingBalance =
                        Number(previousTxnIn._sum.amount || 0) -
                        Number(previousTxnOut._sum.amount || 0);

                    for (const journal of previousJournals) {
                        const amount = journalPaidAmount(journal);
                        if (getJournalDirection(journal) === JournalDirection.INWARD) {
                            openingBalance += amount;
                        } else {
                            openingBalance -= amount;
                        }
                    }
                }

        const [
            transactions,
            journals
        ] = await Promise.all([

            prisma.transaction.findMany({

                where: {

                    status:
                        TransactionStatus.APPROVED,

                    ...(branchId && {
                        branchId
                    }),

                    ...(startDate || endDate
                        ? {
                            createdAt: {
                                ...(startDate && {
                                    gte: startDate
                                }),
                                ...(endDate && {
                                    lte: endDate
                                })
                            }
                        }
                        : {})
                },

                select: {
                    amount: true,
                    direction: true,
                    createdAt: true,
                    thirdPartyAgencyId: true,
                    agency: { select: { name: true } },
                    thirdPartyAgency: { select: { name: true } },
                    branch: { select: { name: true } }
                }

            }),

            prisma.journal.findMany({

                where: {

                    status: "APPROVED",

                    rcmAccount: null,

                    ...(branchId && {
                        branchId
                    }),

                    ...(startDate || endDate
                        ? {
                            journalDate: {
                                ...(startDate && {
                                    gte: startDate
                                }),
                                ...(endDate && {
                                    lte: endDate
                                })
                            }
                        }
                        : {})
                },

                select: {
                    amount: true,
                    direction: true,
                    ...journalGstFields,
                    journalDate: true,
                    branch: { select: { name: true } },
                    journalHead: { select: { name: true, type: true } }
                }

            })

        ]);

        let runningBalance = openingBalance;

        let serialNo = 1;

        const ledgerRows: any[] = [];

        const rows: any[] = [];

        rows.push({

            serialNo: 0,

            date:
                startDate
                    ? formatISTDate(startDate)
                    : null,

            branch: null,

            description:
                "Opening Balance",

            income: 0,

            expense: 0,

            balance:
                openingBalance
        });

        for (const txn of transactions) {

            const amount = Number(txn.amount);

            /**
             * NORMAL TRANSACTION
             */
            if (!txn.thirdPartyAgencyId) {

                ledgerRows.push({

                    date: txn.createdAt,

                    branch: txn.branch?.name,

                    description:
                        txn.direction === TransactionDirection.INWARD
                            ? `Amount received from ${txn.agency?.name}`
                            : `Amount paid to ${txn.agency?.name}`,

                    income:
                        txn.direction === TransactionDirection.INWARD
                            ? amount
                            : 0,

                    expense:
                        txn.direction === TransactionDirection.OUTWARD
                            ? amount
                            : 0

                });

                continue;
            }

            /**
             * THIRD PARTY INWARD
             */
            if (txn.direction === TransactionDirection.INWARD) {

                ledgerRows.push({

                    date: txn.createdAt,

                    branch: txn.branch?.name,

                    description:
                        `Amount received from ${txn.agency?.name}`,

                    income: amount,

                    expense: 0

                });

                ledgerRows.push({

                    date: txn.createdAt,

                    branch: txn.branch?.name,

                    description:
                        `Amount paid by ${txn.thirdPartyAgency?.name} on behalf of ${txn.agency?.name}`,

                    income: 0,

                    expense: amount

                });

                continue;
            }

            /**
             * THIRD PARTY OUTWARD
             */

            ledgerRows.push({

                date: txn.createdAt,

                branch: txn.branch?.name,

                description:
                    `Amount paid to ${txn.agency?.name}`,

                income: 0,

                expense: amount

            });

            ledgerRows.push({

                date: txn.createdAt,

                branch: txn.branch?.name,

                description:
                    `Amount recovered from ${txn.thirdPartyAgency?.name} against payment for ${txn.agency?.name}`,

                income: amount,

                expense: 0

            });

        }

        for (const journal of journals) {

            const amount = journalPaidAmount(journal);
            ledgerRows.push({

                date: journal.journalDate,

                branch: journal.branch?.name,

                description:
                    `Journal - ${journal.journalHead.name}`,

                income:
                    getJournalDirection(journal) === JournalDirection.INWARD
                        ? amount
                        : 0,

                expense:
                    getJournalDirection(journal) === JournalDirection.OUTWARD
                        ? amount
                        : 0

            });

        }

        ledgerRows.sort(
            (a, b) =>
                new Date(a.date).getTime() -
                new Date(b.date).getTime()
        );

        for (const entry of ledgerRows) {

            runningBalance +=
                Number(entry.income) -
                Number(entry.expense);

            rows.push({

                serialNo:
                    serialNo++,

                date:
                    formatISTDate(entry.date),

                branch:
                    entry.branch,

                description:
                    entry.description,

                income:
                    entry.income,

                expense:
                    entry.expense,

                balance:
                    runningBalance

            });

        }

        const page = query?.page || 1;
        const limit = query?.limit || 10;

        const totalEntries = rows.length;

        const paginatedRows = query?.export
            ? rows
            : rows.slice(
                (page - 1) * limit,
                page * limit
            );

        // console.log("page :", page, "limit :", limit, "totalEntries :", totalEntries);

        return {

            company: {
                name:
                    "ASHTAVINAYAKA"
            },

            summary: {

                openingBalance,

                totalIncome:
                    money(
                        rows.reduce(
                            (s, x) =>
                                s + Number(x.income || 0),
                            0
                        )
                    ),

                totalExpense:
                    money(
                        rows.reduce(
                            (s, x) =>
                                s + Number(x.expense || 0),
                            0
                        )
                    ),

                closingBalance:
                    money(runningBalance)

            },

            pagination: {

                page,

                limit,

                totalEntries,

                totalPages:
                    Math.ceil(totalEntries / limit)

            },

            entries:
                paginatedRows

        };
    }





    static async getLedgerBySuspenseId(
        actor: any,
        branchId: string,
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        if (!canAccessBranch(actor, branchId)) {
            throw new ApiError(
                "You do not have access to this branch",
                403
            );
        }

        const branch =
            await prisma.branch.findUnique({
                where: {
                    id: branchId
                }
            });

        if (!branch) {
            throw new ApiError(
                "Branch not found",
                404
            );
        }

        const transactions =
            await prisma.transaction.findMany({
                where: {
                    branchId,
                    suspenseAccount: true
                },

                include: {
                    agency: true,
                    thirdPartyAgency: true
                },

                orderBy: {
                    createdAt: "desc"
                }
            });

        const entries =
            transactions.map(
                (txn, index) => ({

                    serialNo:
                        index + 1,

                    date:
                        formatISTDate(
                            txn.createdAt
                        ),

                    voucherNo:
                        txn.transactionNo,

                    description:
                        txn.thirdPartyAgency
                            ? `${txn.thirdPartyAgency.name} paid on behalf of ${txn.agency?.name}`
                            : txn.direction === TransactionDirection.INWARD
                                ? `Amount received from ${txn.agency?.name}`
                                : `Amount paid to ${txn.agency?.name}`,

                    income:
                        txn.direction === TransactionDirection.INWARD
                            ? Number(txn.amount)
                            : 0,

                    expense:
                        txn.direction === TransactionDirection.OUTWARD
                            ? Number(txn.amount)
                            : 0,

                    paymentMode:
                        txn.paymentMode,

                    paymentType:
                        txn.paymentType,

                    transactionRefNo:
                        txn.transactionRefNo,

                    remarks:
                        txn.remarks
                })
            );

            return {

                branch: {
                    id: branch.id,
                    code: branch.code,
                    name: branch.name,
                    gstin: branch.gstin
                },

                summary: {

                    totalTransactions:
                        entries.length,

                    totalIncome:
                        money(
                            entries.reduce(
                                (s, x) =>
                                    s + x.income,
                                0
                            )
                        ),

                    totalExpense:
                        money(
                            entries.reduce(
                                (s, x) =>
                                    s + x.expense,
                                0
                            )
                        ),

                    closingBalance:
                        money(
                            entries.reduce(
                                (s, x) =>
                                    s + x.income - x.expense,
                                0
                            )
                        )
                },

                entries
            };
    }

    static async calculateLedgerBalance( //✅
        ledgerId: string,
        client: DbClient = prisma,
        dateFilter?: { startDate?: Date; endDate?: Date }
    ) {
        const ledger = await client.ledger.findUnique({
            where: { id: ledgerId },
            include: { group: true }
        });

        if (!ledger) {
            throw new ApiError("Ledger not found", 404);
        }

        const where: Prisma.LedgerEntryWhereInput = {
            ledgerId,
            ...(dateFilter?.startDate || dateFilter?.endDate
                ? {
                    voucher: {
                        voucherDate: {
                            ...(dateFilter?.startDate && { gte: dateFilter.startDate }),
                            ...(dateFilter?.endDate && { lte: dateFilter.endDate })
                        }
                    }
                }
                : {})
        };

        const aggregates = await client.ledgerEntry.groupBy({
            by: ["entryType"],
            where,
            _sum: { amount: true }
        });

        const debitAgg = aggregates.find((row) => row.entryType === EntryType.DEBIT);
        const creditAgg = aggregates.find((row) => row.entryType === EntryType.CREDIT);

        const debit = money(debitAgg?._sum?.amount || 0);
        const credit = money(creditAgg?._sum?.amount || 0);

        // Imported journals are stored as Journal -> JournalHead -> Ledger,
        // not as LedgerEntry rows. Include approved journals in the same
        // ledger-balance calculation so agency ledgers and reports agree.
        const journals = await client.journal.findMany({
            where: {
                journalHead: { ledgerId },
                status: "APPROVED",
                // Voucher-backed journals are already represented by LedgerEntry.
                // Count only legacy direct journal postings here.
                voucherId: null,
                ...(dateFilter?.startDate || dateFilter?.endDate
                    ? {
                        journalDate: {
                            ...(dateFilter?.startDate && { gte: dateFilter.startDate }),
                            ...(dateFilter?.endDate && { lte: dateFilter.endDate })
                        }
                    }
                    : {})
            },
            select: {
                amount: true,
                journalHead: { select: { type: true } }
            }
        });

        const journalDebit = money(journals
            .filter((journal) => getJournalDirection(journal) === JournalDirection.INWARD)
            .reduce((sum, journal) => sum + Number(journal.amount), 0));
        const journalCredit = money(journals
            .filter((journal) => getJournalDirection(journal) === JournalDirection.OUTWARD)
            .reduce((sum, journal) => sum + Number(journal.amount), 0));

        const totalDebit = money(debit + journalDebit);
        const totalCredit = money(credit + journalCredit);
        const openingDebit = money((ledger as any).openingDebit);
        const openingCredit = money((ledger as any).openingCredit);
        const legacyOpening = money(ledger.openingBalance);
        const opening = openingDebit || openingCredit
            ? money(openingDebit - openingCredit)
            : (ledger.nature === LedgerNature.CREDIT ? -legacyOpening : legacyOpening);
        const closing = money(opening + totalDebit - totalCredit);

        const debitBalance = Math.max(closing, 0);
        const creditBalance = Math.max(-closing, 0);

        return {
            openingBalance: opening,
            openingDebit,
            openingCredit,
            totalDebit,
            totalCredit,
            closingBalance: closing,
            debitBalance: money(debitBalance),
            creditBalance: money(creditBalance)
        };
    }

    static async createVoucher( //✅
        payload: CreateVoucherPayload,
        txClient?: Prisma.TransactionClient
    ) {
        const execute = async (tx: Prisma.TransactionClient) => {
            if (!payload.entries || payload.entries.length < 2) {
                throw new ApiError("A voucher must contain at least two ledger entries", 400);
            }

            const lines = payload.entries.map(entry => ({
                ...entry,
                amount: money(entry.amount)
            }));

            const zeroEntries = lines.filter(x => x.amount === 0);

            if (zeroEntries.length) {
                console.warn("Zero amount ledger entries", zeroEntries);
            }

            const totalDebit = money(lines
                .filter((entry) => entry.entryType === EntryType.DEBIT)
                .reduce((sum, entry) => sum + money(entry.amount), 0));
            const totalCredit = money(lines
                .filter((entry) => entry.entryType === EntryType.CREDIT)
                .reduce((sum, entry) => sum + money(entry.amount), 0));


            // console.log(
            //     "Debit",
            //     totalDebit,
            //     "Credit",
            //     totalCredit,
            //     "Diff",
            //     totalDebit - totalCredit
            // );
            if (
                lines.length < 2 ||
                totalDebit <= 0 ||
                totalCredit <= 0 ||
                !areVoucherTotalsBalanced(totalDebit, totalCredit)
            ) {
                throw new ApiError(`Double entry validation failed. Debit ${totalDebit}, Credit ${totalCredit}`, 400);
            }

            const sourceId = payload.sourceId || randomUUID();

            const existingBySource = await tx.voucher.findFirst({
                where: {
                    voucherType: payload.voucherType,
                    sourceId
                },
                include: { entries: true }
            });

            if (existingBySource) {
                return existingBySource;
            }

            const voucherNo = payload.voucherNo || this.generateVoucherNo(payload.voucherType, sourceId);
            const duplicateCheckDate = payload.voucherDate || new Date();
            const duplicateCheckStart = new Date(Date.UTC(
                duplicateCheckDate.getUTCFullYear(), duplicateCheckDate.getUTCMonth(), duplicateCheckDate.getUTCDate()
            ));
            const duplicateCheckEnd = new Date(duplicateCheckStart.getTime() + 24 * 60 * 60 * 1000 - 1);
            const existingVoucherNo = await tx.voucher.findFirst({
                where: payload.allowVoucherNoReuseOnDifferentDate
                    ? {
                        voucherNo,
                        voucherType: payload.voucherType,
                        branchId: payload.branchId || null,
                        voucherDate: { gte: duplicateCheckStart, lte: duplicateCheckEnd }
                    }
                    : { voucherNo, voucherType: payload.voucherType }
            });

            if (existingVoucherNo) {
                throw new ApiError("Voucher number and voucher type already exist", 409);
            }

            let voucher;
            try {
                voucher = await tx.voucher.create({
                    data: {
                        voucherNo,
                        voucherType: payload.voucherType,
                        sourceId,
                        branchId: payload.branchId || null,
                        narration: payload.narration,
                        totalDebit,
                        totalCredit,
                        voucherDate: payload.voucherDate ?? new Date(),
                        createdAt: payload.voucherDate ?? new Date(),
                        entries: {
                            create: lines.map((entry) => ({
                                ledgerId: entry.ledgerId,
                                branchId: entry.branchId || payload.branchId || null,
                                productId: entry.productId || null,
                                entryType: entry.entryType,
                                amount: money(entry.amount),
                                narration: entry.narration || payload.narration,
                                createdAt: payload.voucherDate ?? new Date()
                            }))
                        }
                    },
                    include: { entries: true }
                });
            } catch {
                const raced = await tx.voucher.findFirst({
                    where: {
                        voucherType: payload.voucherType,
                        sourceId
                    },
                    include: { entries: true }
                });

                if (raced) {
                    return raced;
                }

                throw new ApiError("Unable to create accounting voucher", 500);
            }

            const ledgerIds = [...new Set(lines.map((entry) => entry.ledgerId))];
            for (const ledgerId of ledgerIds) {
                await this.syncCachedBalance(tx, ledgerId);
            }

            return voucher;
        };

        return txClient ? execute(txClient) : prisma.$transaction(execute);
    }

    /**
     * Reverse-charge invoices of an agency, by id. The agency ledger is charged only
     * the value without GST; this tells the reader how that value was reached.
     */
    private static async getRcmInvoices(ledger: { category: LedgerType; agencyId: string | null }) {
        const result = new Map<string, {
            type: "SALE" | "PURCHASE";
            invoiceTotal: number;
            cgst: number;
            sgst: number;
            igst: number;
            reverseGst: number;
            netAmount: number;
        }>();
        if (!ledger.agencyId) return result;

        const select = {
            id: true,
            grandTotal: true,
            totalGSTAmount: true,
            totalCGSTAmount: true,
            totalSGSTAmount: true,
            totalIGSTAmount: true
        };
        const [sales, purchases] = await Promise.all([
            ledger.category === LedgerType.CUSTOMER
                ? prisma.sale.findMany({ where: { agencyId: ledger.agencyId, isRcm: true }, select })
                : [],
            ledger.category === LedgerType.VENDOR
                ? prisma.purchase.findMany({ where: { agencyId: ledger.agencyId, isRcm: true }, select })
                : []
        ]);

        const add = (type: "SALE" | "PURCHASE", row: (typeof sales)[number]) => result.set(row.id, {
            type,
            invoiceTotal: money(row.grandTotal),
            cgst: money(row.totalCGSTAmount),
            sgst: money(row.totalSGSTAmount),
            igst: money(row.totalIGSTAmount),
            reverseGst: money(row.totalGSTAmount),
            netAmount: money(Number(row.grandTotal) - Number(row.totalGSTAmount))
        });
        sales.forEach(row => add("SALE", row));
        purchases.forEach(row => add("PURCHASE", row));
        return result;
    }

    static async getLedgerStatement(
        actor: any,
        ledgerId: string,
        query?: {
            startDate?: string;
            endDate?: string;
            page?: number;
            limit?: number;
        }
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const page = query?.page || 1;
        const limit = query?.limit || 1000;
        const skip = (page - 1) * limit;

        const startDate = query?.startDate
            ? parseDate(query.startDate, "startDate")
            : undefined;

        const endDate = query?.endDate
            ? parseDate(query.endDate, "endDate")
            : new Date();

        endDate.setHours(23, 59, 59, 999);

        // The statement endpoint is normally called with a Ledger id. Journal
        // screens may also pass a JournalHead/Journal id, so resolve those
        // ids to the Ledger before building the statement scope.
        let ledger: any = await prisma.ledger.findUnique({
            where: { id: ledgerId },
            include: {
                group: true,
                branch: true,
                agency: true
            }
        });

        if (!ledger) {
            const journalHead = await prisma.journalHead.findUnique({
                where: { id: ledgerId },
                include: {
                    ledger: {
                        include: { group: true, branch: true, agency: true }
                    }
                }
            });

            ledger = journalHead?.ledger;
        }

        if (!ledger) {
            const journal = await prisma.journal.findUnique({
                where: { id: ledgerId },
                include: {
                    journalHead: {
                        include: {
                            ledger: {
                                include: { group: true, branch: true, agency: true }
                            }
                        }
                    }
                }
            });

            ledger = journal?.journalHead.ledger;
        }

        if (!ledger) {
            throw new ApiError("Ledger not found", 404);
        }

        const selectedLedgerId = ledger.id;

        if (ledger.branchId && !canAccessBranch(actor, ledger.branchId)) {
            throw new ApiError(
                "You do not have access to this ledger",
                403
            );
        }

        // Imported journal registers create a ledger-backed JournalHead for
        // every level of the hierarchy. Vouchers are posted to the leaf
        // ledger, while a statement opened from a parent/subheader must show
        // the entries from all of its descendant heads as well.
        const statementLedgerIds = new Set<string>([selectedLedgerId]);
        // Legacy imports may have created same-name ledger records under
        // different paths. A statement opened from either record should show
        // the combined postings for that logical account.
        const sameNameLedgers = await prisma.ledger.findMany({
            where: {
                name: { equals: ledger.name, mode: "insensitive" },
                isActive: true,
                ...(ledger.branchId ? { branchId: ledger.branchId } : { branchId: null })
            },
            select: { id: true }
        });
        for (const sameNameLedger of sameNameLedgers) statementLedgerIds.add(sameNameLedger.id);
        const statementJournalHeadIds = new Set<string>();
        let journalHeadIds = (
            await prisma.journalHead.findMany({
                where: { ledgerId: selectedLedgerId },
                select: { id: true, ledgerId: true }
            })
        ).map((head) => {
            statementJournalHeadIds.add(head.id);
            statementLedgerIds.add(head.ledgerId);
            return head.id;
        });

        while (journalHeadIds.length > 0) {
            const childHeads = await prisma.journalHead.findMany({
                where: { parentId: { in: journalHeadIds } },
                select: { id: true, ledgerId: true }
            });
            journalHeadIds = childHeads
                .filter((head) => !statementJournalHeadIds.has(head.id))
                .map((head) => {
                    statementJournalHeadIds.add(head.id);
                    statementLedgerIds.add(head.ledgerId);
                    return head.id;
                });
        }

        // Trial Balance can combine several ledger rows that belong to the
        // same imported category path. Discover that path from journals
        // already attached to this ledger/head, then expand the statement
        // ledger scope to every journal head using the same path. This is
        // what brings the debit-side Journal vouchers into a statement that
        // otherwise contains only the debit-note ledger entries.
        const statementCategoryPaths = [
            ...new Set(
                (
                    await prisma.journal.findMany({
                        where: {
                            OR: [
                                { journalHeadId: { in: [...statementJournalHeadIds] } },
                                {
                                    voucher: {
                                        entries: {
                                            some: { ledgerId: { in: [...statementLedgerIds] } }
                                        }
                                    }
                                }
                            ],
                            categoryPath: { not: null },
                            ...(ledger.branchId ? { branchId: ledger.branchId } : {})
                        },
                        select: { categoryPath: true }
                    })
                )
                    .map((journal) => journal.categoryPath)
                    .filter((path): path is string => Boolean(path))
            )
        ];

        if (statementCategoryPaths.length > 0) {
            const pathJournals = await prisma.journal.findMany({
                where: {
                    categoryPath: { in: statementCategoryPaths },
                    status: "APPROVED",
                    ...(ledger.branchId ? { branchId: ledger.branchId } : {})
                },
                select: {
                    journalHeadId: true,
                    journalHead: { select: { ledgerId: true } }
                }
            });
            for (const journal of pathJournals) {
                statementJournalHeadIds.add(journal.journalHeadId);
                statementLedgerIds.add(journal.journalHead.ledgerId);
            }
        }

        const statementLedgerIdList = [...statementLedgerIds];
        const statementJournalHeadIdList = [...statementJournalHeadIds];

        // Opening voucher rows whose narration explicitly names another
        // ledger are duplicated/misassigned opening balances from legacy
        // imports. Keep them out of this logical account's statement; the
        // correctly linked opening voucher remains on the named ledger.
        const openingEntries = await prisma.ledgerEntry.findMany({
            where: {
                ledgerId: { in: statementLedgerIdList },
                voucher: { voucherType: VoucherType.OPENING_BALANCE }
            },
            select: { id: true, voucherId: true, narration: true }
        });
        const normalizeOpeningAccount = (value: string) => value
            .replace(/^opening balance\s*:\s*/i, "")
            .replace(/\s+/g, " ")
            .trim()
            .toLocaleLowerCase();
        const misassignedOpeningEntryIds = openingEntries
            .filter(entry => Boolean(entry.narration?.match(/^opening balance\s*:/i)) &&
                normalizeOpeningAccount(entry.narration || "") !== ledger.name.replace(/\s+/g, " ").trim().toLocaleLowerCase())
            .map(entry => entry.id);
        const misassignedOpeningVoucherIds = [...new Set(
            openingEntries
                .filter(entry => misassignedOpeningEntryIds.includes(entry.id))
                .map(entry => entry.voucherId)
        )];

        const periodWhere: Prisma.LedgerEntryWhereInput = {
            ledgerId: { in: statementLedgerIdList },
            ...(misassignedOpeningEntryIds.length ? { id: { notIn: misassignedOpeningEntryIds } } : {}),
            ...(startDate || endDate
                ? {
                    voucher: {
                        voucherDate: {
                            ...(startDate && { gte: startDate }),
                            ...(endDate && { lte: endDate })
                        }
                    }
                }
                : {})
        };

        const priorWhere: Prisma.LedgerEntryWhereInput = {
            ledgerId: { in: statementLedgerIdList },
            ...(misassignedOpeningEntryIds.length ? { id: { notIn: misassignedOpeningEntryIds } } : {}),
            ...(startDate
                ? {
                    voucher: {
                        voucherDate: {
                            lt: startDate
                        }
                    }
                }
                : {
                    id: "__never__"
                })
        };

        const [
            entries,
            total,
            periodAggregates,
            priorAggregates,
            outstanding
        ] = await Promise.all([
            prisma.ledgerEntry.findMany({
                where: periodWhere,

                include: {
                    branch: true,
                    product: true,

                    voucher: {
                        include: {
                            entries: {
                                include: {
                                    ledger: true
                                }
                            }
                        }
                    }
                },

                orderBy: [
                    {
                        voucher: {
                            voucherDate: "asc"
                        }
                    },
                    {
                        createdAt: "asc"
                    }
                ],

                skip,
                take: limit
            }),

            prisma.ledgerEntry.count({
                where: periodWhere
            }),

            prisma.ledgerEntry.groupBy({
                by: ["entryType"],
                where: periodWhere,
                _sum: {
                    amount: true
                }
            }),

            startDate
                ? prisma.ledgerEntry.groupBy({
                    by: ["entryType"],
                    where: priorWhere,
                    _sum: {
                        amount: true
                    }
                })
                : Promise.resolve([]),

            ledger.agency?.id && ledger.branch?.id
                ? prisma.agencyOutstanding.findUnique({
                    where: {
                        agencyId_branchId: {
                            agencyId: ledger.agency.id,
                            branchId: ledger.branch.id
                        }
                    }
                })
                : Promise.resolve(null)
        ]);

        const journalScope = [
            { journalHeadId: { in: statementJournalHeadIdList } },
            ...(statementCategoryPaths.length > 0
                ? [{ categoryPath: { in: statementCategoryPaths } }]
                : [])
        ];

        const journalCommonWhere = {
            OR: journalScope,
            status: "APPROVED" as const,
            ...(ledger.branchId ? { branchId: ledger.branchId } : {})
        };

        const ledgerJournals = (await prisma.journal.findMany({
            where: {
                ...journalCommonWhere,
                ...(startDate || endDate ? { journalDate: {
                    ...(startDate && { gte: startDate }),
                    ...(endDate && { lte: endDate })
                } } : {})
            },
            include: { branch: true, journalHead: true },
            orderBy: { journalDate: "asc" }
        })).filter(journal => !misassignedOpeningVoucherIds.includes(journal.voucherId || ""));

        const priorJournals = startDate
            ? (await prisma.journal.findMany({
                where: { ...journalCommonWhere, journalDate: { lt: startDate } },
                include: { journalHead: true }
            })).filter(journal => !misassignedOpeningVoucherIds.includes(journal.voucherId || ""))
            : [];

        const periodVoucherIds = new Set(
            (
                await prisma.ledgerEntry.findMany({
                    where: periodWhere,
                    select: { voucherId: true }
                })
            ).map((entry) => entry.voucherId)
        );
        const priorVoucherIds = startDate
            ? new Set(
                (
                    await prisma.ledgerEntry.findMany({
                        where: priorWhere,
                        select: { voucherId: true }
                    })
                ).map((entry) => entry.voucherId)
            )
            : new Set<string>();

        // Imported inward notes can be classified to this ledger by their
        // categoryPath while their accounting voucher remains on suspense
        // and adjustment ledgers. Surface the classified note as a virtual
        // statement row without moving or duplicating its actual postings.
        const categorizedInwardNotes = await prisma.debitCreditNote.findMany({
            where: {
                ...(ledger.branchId ? { branchId: ledger.branchId } : {}),
                sourceType: DebitCreditNoteSourceType.PURCHASE,
                status: DebitCreditNoteStatus.APPROVED,
                purchaseId: null,
                categoryPath: { not: null },
                OR: [
                    { noteNo: { startsWith: "PDN/" } },
                    { noteNo: { startsWith: "PCN/" } }
                ]
            },
            include: {
                particulars: true,
                voucher: { select: { entries: { select: { ledgerId: true } } } }
            },
            orderBy: { noteDate: "asc" }
        });
        const normalizeStatementPath = (value: string) => value
            .replace(/_/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .toLocaleLowerCase();
        const statementNotes = categorizedInwardNotes.filter(note => {
            const pathParts = String(note.categoryPath || "")
                .replace(/\\/g, "/")
                .split(/[/>]/)
                .map(normalizeStatementPath)
                .filter(Boolean);
            if (pathParts[pathParts.length - 1] !== normalizeStatementPath(ledger.name)) return false;
            if (note.voucherId && (periodVoucherIds.has(note.voucherId) || priorVoucherIds.has(note.voucherId))) return false;
            return !note.voucher?.entries.some(entry => statementLedgerIds.has(entry.ledgerId));
        });
        const siblingNotes = statementNotes.length
            ? await prisma.debitCreditNote.findMany({
                where: {
                    ...(ledger.branchId ? { branchId: ledger.branchId } : {}),
                    noteNo: { in: statementNotes.map(note => note.noteNo) },
                    status: DebitCreditNoteStatus.APPROVED,
                    categoryPath: { not: null }
                },
                select: { noteNo: true, categoryPath: true }
            })
            : [];
        const statementNoteSide = (note: typeof statementNotes[number]) =>
            note.accountingEntryType ||
            note.particulars.find(particular => particular.entryType)?.entryType ||
            (note.type === DebitCreditNoteType.CREDIT_NOTE ? EntryType.DEBIT : EntryType.CREDIT);
        const statementNoteParticulars = (note: typeof statementNotes[number]) => {
            const notePath = normalizeStatementPath(note.categoryPath || "");
            const sibling = siblingNotes.find(item =>
                item.noteNo === note.noteNo && normalizeStatementPath(item.categoryPath || "") !== notePath
            );
            const parts = String(sibling?.categoryPath || "")
                .replace(/\\/g, "/")
                .split(/[/>]/)
                .map(part => part.trim())
                .filter(Boolean);
            return parts[parts.length - 1] || note.narration || note.particulars[0]?.description || "Inward debit note";
        };

        // Journals linked to a voucher are normally represented by its
        // LedgerEntry. Keep only journals that are not already represented,
        // while still including matching categoryPath rows posted elsewhere
        // in the same imported path.
        const statementJournals = ledgerJournals.filter(
            (journal) => !periodVoucherIds.has(journal.voucherId || "")
        );
        const openingJournals = priorJournals.filter(
            (journal) => !priorVoucherIds.has(journal.voucherId || "")
        );

        const sourceIds = [
            ...new Set(
                entries
                    .filter(
                        x =>
                            x.voucher.voucherType === VoucherType.PAYMENT ||
                            x.voucher.voucherType === VoucherType.CASH_PAYMENT ||
                            x.voucher.voucherType === VoucherType.BANK_PAYMENT ||
                            x.voucher.voucherType === VoucherType.RECEIPT ||
                            x.voucher.voucherType === VoucherType.CASH_RECEIPT ||
                            x.voucher.voucherType === VoucherType.BANK_RECEIPT ||
                            x.voucher.voucherType === VoucherType.CONTRA
                    )
                    .map(x => x.voucher.sourceId)
                    .filter(Boolean)
            )
        ];

        const transactions =
            await prisma.transaction.findMany({

                where: {
                    id: {
                        in: sourceIds as string[]
                    }
                },

                select: {
                    id: true,
                    paymentMode: true,
                    paymentType: true,
                    paymentThrough: true,
                    transactionNo: true
                }
            });

        const transactionMap =
            new Map(
                transactions.map(txn => [
                    txn.id,
                    txn
                ])
            );



        let priorDebit =
            money(
                priorAggregates.find(
                    x => x.entryType === EntryType.DEBIT
                )?._sum?.amount || 0
            );

        let priorCredit =
            money(
                priorAggregates.find(
                    x => x.entryType === EntryType.CREDIT
                )?._sum?.amount || 0
            );

        let periodDebit =
            money(
                periodAggregates.find(
                    x => x.entryType === EntryType.DEBIT
                )?._sum?.amount || 0
            );

        let periodCredit =
            money(
                periodAggregates.find(
                    x => x.entryType === EntryType.CREDIT
                )?._sum?.amount || 0
            );

        for (const note of statementNotes) {
            const amount = money(note.totalAmount);
            const side = statementNoteSide(note);
            if (startDate && note.noteDate < startDate) {
                if (side === EntryType.DEBIT) priorDebit += amount;
                else priorCredit += amount;
            } else if (note.noteDate <= endDate) {
                if (side === EntryType.DEBIT) periodDebit += amount;
                else periodCredit += amount;
            }
        }

        for (const journal of openingJournals) {
            if (getJournalDirection(journal) === JournalDirection.INWARD) priorDebit += money(journal.amount);
            else priorCredit += money(journal.amount);
        }
        for (const journal of statementJournals) {
            if (getJournalDirection(journal) === JournalDirection.INWARD) periodDebit += money(journal.amount);
            else periodCredit += money(journal.amount);
        }

        // Passbook running opening = ledger opening + all prior vouchers
        // (any type). Summary openingDebit/Credit = OPENING_BALANCE only.
        const baseOpening =
            money(ledger.openingBalance);

        let priorOnlyDebit = priorDebit;
        let priorOnlyCredit = priorCredit;
        if (baseOpening !== 0) {
            if (ledger.nature === LedgerNature.DEBIT) {
                if (baseOpening > 0) priorOnlyDebit = money(priorOnlyDebit + baseOpening);
                else priorOnlyCredit = money(priorOnlyCredit + Math.abs(baseOpening));
            } else if (baseOpening > 0) {
                priorOnlyCredit = money(priorOnlyCredit + baseOpening);
            } else {
                priorOnlyDebit = money(priorOnlyDebit + Math.abs(baseOpening));
            }
        }

        const priorOnlyOpening =
            ledger.nature === LedgerNature.CREDIT
                ? money(priorOnlyCredit - priorOnlyDebit)
                : money(priorOnlyDebit - priorOnlyCredit);

        // Period OPENING_BALANCE amounts (still listed as voucher rows).
        let periodOpnDebit = 0;
        let periodOpnCredit = 0;
        for (const entry of entries) {
            if (entry.voucher.voucherType !== VoucherType.OPENING_BALANCE) continue;
            const amount = money(entry.amount);
            if (entry.entryType === EntryType.DEBIT) {
                periodOpnDebit = money(periodOpnDebit + amount);
            } else {
                periodOpnCredit = money(periodOpnCredit + amount);
            }
        }

        // Summary openingDebit / openingCredit: OPENING_BALANCE vouchers only
        // (prior to startDate + any OPN inside the selected window).
        const openingBalanceVoucherEntries = await prisma.ledgerEntry.findMany({
            where: {
                ledgerId: { in: statementLedgerIdList },
                ...(misassignedOpeningEntryIds.length
                    ? { id: { notIn: misassignedOpeningEntryIds } }
                    : {}),
                voucher: {
                    voucherType: VoucherType.OPENING_BALANCE,
                    ...(endDate ? { voucherDate: { lte: endDate } } : {})
                }
            },
            select: {
                entryType: true,
                amount: true,
                voucher: { select: { voucherDate: true } }
            }
        });

        // A synthetic Opening Balance row may only represent a real
        // OPENING_BALANCE voucher posted before the selected period. Prior
        // activity alone (e.g. last FY's payments) must not be presented as
        // an Opening Balance voucher in a date-filtered statement.
        const hasPriorOpeningBalanceVoucher = Boolean(
            startDate &&
            openingBalanceVoucherEntries.some(
                entry => entry.voucher.voucherDate < startDate
            )
        );

        let openingDebit = 0;
        let openingCredit = 0;
        for (const entry of openingBalanceVoucherEntries) {
            const amount = money(entry.amount);
            if (entry.entryType === EntryType.DEBIT) {
                openingDebit = money(openingDebit + amount);
            } else {
                openingCredit = money(openingCredit + amount);
            }
        }

        const summaryOpeningSigned =
            ledger.nature === LedgerNature.CREDIT
                ? money(openingCredit - openingDebit)
                : money(openingDebit - openingCredit);

        // Running balance includes prior activity + period OPN (OPN rows are
        // skipped later so they are not applied twice).
        const periodOpening =
            ledger.nature === LedgerNature.CREDIT
                ? money(
                    priorOnlyOpening +
                    periodOpnCredit -
                    periodOpnDebit
                )
                : money(
                    priorOnlyOpening +
                    periodOpnDebit -
                    periodOpnCredit
                );

        let runningBalance = periodOpening;

        const statementRows: any[] = [];

        const seenOpeningVoucherKeys = new Set<string>();
        const visibleEntries = entries.filter(entry => {
            if (entry.voucher.voucherType !== VoucherType.OPENING_BALANCE) return true;

            const indiaDate = new Intl.DateTimeFormat("en-CA", {
                timeZone: "Asia/Kolkata",
                year: "numeric",
                month: "2-digit",
                day: "2-digit"
            }).format(entry.voucher.voucherDate);
            const key = [
                entry.ledgerId,
                indiaDate,
                entry.entryType,
                money(entry.amount).toFixed(2)
            ].join("|");

            if (seenOpeningVoucherKeys.has(key)) return false;
            seenOpeningVoucherKeys.add(key);
            return true;
        });

        // Synthetic row for a real prior Opening Balance voucher only.
        // Without one, a date-filtered statement starts directly with the
        // period's vouchers; prior activity is not shown as an Opening
        // Balance row. Period OPN vouchers stay as normal rows.
        if (startDate && hasPriorOpeningBalanceVoucher && (priorOnlyDebit !== 0 || priorOnlyCredit !== 0)) {
            statementRows.push({
                type: "OPENING",
                date: startDate,
                voucherNo: null,
                voucherType: null,
                narration: "Opening Balance",

                debit: priorOnlyDebit,
                credit: priorOnlyCredit,

                runningBalance:
                    Math.abs(priorOnlyOpening),

                balanceType:
                    resolveBalanceType(
                        priorOnlyOpening,
                        ledger.nature
                    )
            });
        }

        // Imported journal rows can be attached to different JournalHeads
        // while still representing the same account. Include every head whose
        // Ledger name matches the selected Ledger, so the statement contains
        // all related journal vouchers when opened with either a Ledger,
        // JournalHead, or Journal id.
        const sameNameJournalHeads = await prisma.journalHead.findMany({
            where: {
                ledger: {
                    name: { equals: ledger.name, mode: "insensitive" },
                    ...(ledger.branchId ? { branchId: ledger.branchId } : {})
                }
            },
            select: { id: true, ledgerId: true }
        });

        for (const head of sameNameJournalHeads) {
            statementJournalHeadIds.add(head.id);
            statementLedgerIds.add(head.ledgerId);
        }
                
        const rcmInvoices = await this.getRcmInvoices(ledger);

        statementRows.push(...visibleEntries.map(entry => {

            const transaction =
                transactionMap.get(
                    String(
                        entry.voucher.sourceId || ""
                    )
                );

            const debit =
                entry.entryType === EntryType.DEBIT
                    ? money(entry.amount)
                    : 0;

            const credit =
                entry.entryType === EntryType.CREDIT
                    ? money(entry.amount)
                    : 0;

            runningBalance =
                ledger.nature === LedgerNature.DEBIT
                    ? money(
                        runningBalance +
                        debit -
                        credit
                    )
                    : money(
                        runningBalance +
                        credit -
                        debit
                    );

            const counterLedgers =
                entry.voucher.entries
                    .filter(x => !statementLedgerIds.has(x.ledgerId))
                    .map(x => ({
                        id: x.ledger.id,
                        code: x.ledger.code,
                        name: x.ledger.name
                    }));

            const invoiceNo =
                entry.narration
                    ?.match(/Invoice:([^ ]+)/)?.[1]
                || null;

            return {
                id: entry.id,

                date:
                    entry.voucher.voucherDate,

                voucherId:
                    entry.voucher.id,

                voucherNo:
                    entry.voucher.voucherNo,

                voucherType:
                    entry.voucher.voucherType,

                paymentMode:
                    transaction?.paymentMode ?? null,

                paymentType:
                    transaction?.paymentType ?? null,

                paymentThrough:
                    transaction?.paymentThrough ?? null,

                transactionNo:
                    transaction?.transactionNo ?? null,

                invoiceNo,

                sourceId:
                    entry.voucher.sourceId,

                rcm:
                    rcmInvoices.get(String(entry.voucher.sourceId || "")) ?? null,

                branch: entry.branch
                    ? {
                        id: entry.branch.id,
                        name: entry.branch.name,
                        code: entry.branch.code
                    }
                    : null,

                counterLedgers,

                debit,
                credit,

                runningBalance:
                    Math.abs(runningBalance),

                balanceType:
                    resolveBalanceType(
                        runningBalance,
                        ledger.nature
                    ),

                narration:
                    entry.narration ||
                    entry.voucher.narration,

                sourceDocument: {
                    sourceId:
                        entry.voucher.sourceId,

                    voucherType:
                        entry.voucher.voucherType,

                    voucherNo:
                        entry.voucher.voucherNo
                }
            };
            })
        );

        statementRows.push(...statementJournals.map(journal => {
            const amount = money(journal.amount);
            const debit = getJournalDirection(journal) === JournalDirection.INWARD ? amount : 0;
            const credit = getJournalDirection(journal) === JournalDirection.OUTWARD ? amount : 0;
            runningBalance = ledger.nature === LedgerNature.DEBIT
                ? money(runningBalance + debit - credit)
                : money(runningBalance + credit - debit);
            return {
                id: journal.id,
                date: journal.journalDate,
                voucherId: journal.voucherId,
                voucherNo: journal.voucherId || journal.id,
                voucherType: VoucherType.JOURNAL,
                narration: `Journal - ${journal.journalHead.name}`,
                debit,
                credit,
                runningBalance: Math.abs(runningBalance),
                balanceType: resolveBalanceType(runningBalance, ledger.nature),
                branch: journal.branch ? { id: journal.branch.id, name: journal.branch.name, code: journal.branch.code } : null
            };
        }));

        const periodStatementNotes = statementNotes.filter(note =>
            (!startDate || note.noteDate >= startDate) && note.noteDate <= endDate
        );
        statementRows.push(...periodStatementNotes.map(note => {
            const amount = money(note.totalAmount);
            const side = statementNoteSide(note);
            return {
                id: note.id,
                date: note.noteDate,
                voucherId: note.voucherId,
                voucherNo: note.noteNo,
                voucherType: VoucherType.DEBIT_NOTE,
                narration: statementNoteParticulars(note),
                debit: side === EntryType.DEBIT ? amount : 0,
                credit: side === EntryType.CREDIT ? amount : 0,
                runningBalance: 0,
                balanceType: "DR",
                branch: ledger.branch ? { id: ledger.branch.id, name: ledger.branch.name, code: ledger.branch.code } : null,
                sourceDocument: {
                    sourceId: note.id,
                    voucherType: VoucherType.DEBIT_NOTE,
                    voucherNo: note.noteNo
                }
            };
        }));

        // Ledger entries, journal rows, and category-path notes come from
        // separate stores. Keep the statement chronologically correct and
        // recalculate balances after combining them.
        statementRows.sort((a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime());
        runningBalance = periodOpening;
        for (const row of statementRows) {
            if (row.type === "OPENING") {
                row.runningBalance = Math.abs(priorOnlyOpening);
                row.balanceType = resolveBalanceType(priorOnlyOpening, ledger.nature);
                continue;
            }
            // Already counted in summary openingDebit/Credit — keep visible,
            // do not apply again to running balance.
            if (row.voucherType === VoucherType.OPENING_BALANCE) {
                row.runningBalance = Math.abs(runningBalance);
                row.balanceType = resolveBalanceType(runningBalance, ledger.nature);
                continue;
            }
            const debit = money(row.debit || 0);
            const credit = money(row.credit || 0);
            runningBalance = ledger.nature === LedgerNature.DEBIT
                ? money(runningBalance + debit - credit)
                : money(runningBalance + credit - debit);
            row.runningBalance = Math.abs(runningBalance);
            row.balanceType = resolveBalanceType(runningBalance, ledger.nature);
        }

        // Period turnover excludes synthetic opening + OPENING_BALANCE
        // (those amounts are in summary.openingDebit / openingCredit).
        periodDebit = money(
            statementRows.reduce(
                (sum, row) => (
                    row.type === "OPENING" || row.voucherType === VoucherType.OPENING_BALANCE
                        ? sum
                        : sum + money(row.debit || 0)
                ),
                0
            )
        );
        periodCredit = money(
            statementRows.reduce(
                (sum, row) => (
                    row.type === "OPENING" || row.voucherType === VoucherType.OPENING_BALANCE
                        ? sum
                        : sum + money(row.credit || 0)
                ),
                0
            )
        );

        const periodClosing =
            runningBalance;

        return {
            ledger: {
                id: ledger.id,
                code: ledger.code,
                name: ledger.name,

                category: ledger.category,

                nature: ledger.nature,

                group: {
                    id: ledger.group.id,
                    code: ledger.group.code,
                    name: ledger.group.name
                },

                branch: ledger.branch,
                agency: ledger.agency
            },

            summary: {
                openingBalance:
                    Math.abs(summaryOpeningSigned),

                openingBalanceType:
                    summaryOpeningSigned >= 0
                        ? (
                            ledger.nature === LedgerNature.DEBIT
                                ? "DR"
                                : "CR"
                        )
                        : (
                            ledger.nature === LedgerNature.DEBIT
                                ? "CR"
                                : "DR"
                        ),

                openingDebit,
                openingCredit,

                totalDebit:
                    periodDebit,

                totalCredit:
                    periodCredit,

                closingBalance:
                    Math.abs(periodClosing),

                closingBalanceType:
                    periodClosing >= 0
                        ? (
                            ledger.nature === LedgerNature.DEBIT
                                ? "DR"
                                : "CR"
                        )
                        : (
                            ledger.nature === LedgerNature.DEBIT
                                ? "CR"
                                : "DR"
                        ),
            },
            outstanding:
                outstanding
                    ? {
                        receivable: money(outstanding.amountReceivable),
                        payable: money(outstanding.amountPayable)
                    }
                    : null,

            entries: statementRows,

            meta: {
                total: total + periodStatementNotes.length,
                page,
                limit,

                totalPages:
                    Math.ceil(total / limit),

                hasNextPage:
                    page * limit < total,

                hasPreviousPage:
                    page > 1
            }
        };
    }

    private static async getGroupCodesWithChildren(code: string): Promise<string[]> {
        const group = await prisma.ledgerGroup.findUnique({
            where: { code },
            include: { children: true }
        });

        if (!group) {
            throw new ApiError("Ledger group not found", 404);
        }

        const codes = [group.code];
        for (const child of group.children) {
            codes.push(...await this.getGroupCodesWithChildren(child.code));
        }

        return [...new Set(codes)];
    }

    static async getTrialBalance(
        actor: any,
        query?: {
            branchId?: string;
            groupCode?: string;
            includeZero?: boolean;
        }
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const branchId = resolveRequestedBranchId(actor, query?.branchId);
        const groupCodes = query?.groupCode ? await this.getGroupCodesWithChildren(query.groupCode) : undefined;

        const ledgers = await prisma.ledger.findMany({
            where: {
                isActive: true,
                ...(branchId && { OR: [{ branchId }, { branchId: null }] }),
                ...(groupCodes && { group: { is: { code: { in: groupCodes } } } })
            },
            include: { group: { include: { parent: true } }, branch: true, agency: true },
            orderBy: [{ group: { code: "asc" } }, { name: "asc" }]
        });

        const rows = [];
        for (const ledger of ledgers) {
            const balance = await this.calculateLedgerBalance(ledger.id);

            if (!query?.includeZero && balance.closingBalance === 0) {
                continue;
            }

            rows.push({
                ledgerId: ledger.id,
                code: ledger.code,
                name: ledger.name,
                category: ledger.category,
                group: ledger.group,
                nature: ledger.nature,
                branch: ledger.branch,
                agency: ledger.agency,
                openingBalance: balance.openingBalance,
                debit: balance.totalDebit,
                credit: balance.totalCredit,
                closingBalance: balance.closingBalance,
                debitBalance: balance.debitBalance,
                creditBalance: balance.creditBalance,
                cachedCurrentBalance: money(ledger.currentBalance)
            });
        }

        const totalDebit = money(rows.reduce((sum, row) => sum + row.debitBalance, 0));
        const totalCredit = money(rows.reduce((sum, row) => sum + row.creditBalance, 0));
        const allGroups = await prisma.ledgerGroup.findMany({
            select: { id: true, code: true, name: true, nature: true, parentId: true }
        });
        const groupRegistry = new Map(allGroups.map(group => [group.id, group]));

        type TrialBalanceTreeNode = {
            kind: "GROUP" | "LEDGER";
            id: string;
            code: string;
            name: string;
            nature: LedgerNature;
            openingBalance: number;
            debit: number;
            credit: number;
            closingBalance: number;
            debitBalance: number;
            creditBalance: number;
            balanceType: string;
            children: TrialBalanceTreeNode[];
        };

        const groupNodes = new Map<string, TrialBalanceTreeNode>();
        const groupParents = new Map<string, string | null>();

        const ensureGroupNode = (group: any): TrialBalanceTreeNode => {
            const existing = groupNodes.get(group.code);
            if (existing) return existing;

            const node: TrialBalanceTreeNode = {
                kind: "GROUP",
                id: group.id,
                code: group.code,
                name: group.name,
                nature: group.nature,
                openingBalance: 0,
                debit: 0,
                credit: 0,
                closingBalance: 0,
                debitBalance: 0,
                creditBalance: 0,
                balanceType: resolveBalanceType(0, group.nature),
                children: []
            };
            groupNodes.set(group.code, node);
            const parentGroup = group.parentId
                ? groupRegistry.get(group.parentId) ?? group.parent
                : null;
            groupParents.set(group.code, parentGroup?.code ?? null);

            if (parentGroup) {
                const parent = ensureGroupNode(parentGroup);
                if (!parent.children.some(child => child.kind === "GROUP" && child.code === group.code)) {
                    parent.children.push(node);
                }
            }

            return node;
        };

        for (const row of rows) {
            const groupNode = ensureGroupNode(row.group);
            groupNode.children.push({
                kind: "LEDGER",
                id: row.ledgerId,
                code: row.code,
                name: row.name,
                nature: row.nature,
                openingBalance: row.openingBalance,
                debit: row.debit,
                credit: row.credit,
                closingBalance: row.closingBalance,
                debitBalance: row.debitBalance,
                creditBalance: row.creditBalance,
                balanceType: resolveBalanceType(row.closingBalance, row.nature),
                children: []
            });
        }

        const rollup = (node: TrialBalanceTreeNode) => {
            for (const child of node.children) {
                if (child.kind === "GROUP") rollup(child);
            }

            node.openingBalance = money(node.children.reduce((sum, child) => sum + child.openingBalance, 0));
            node.debit = money(node.children.reduce((sum, child) => sum + child.debit, 0));
            node.credit = money(node.children.reduce((sum, child) => sum + child.credit, 0));
            node.debitBalance = money(node.children.reduce((sum, child) => sum + child.debitBalance, 0));
            node.creditBalance = money(node.children.reduce((sum, child) => sum + child.creditBalance, 0));
            node.closingBalance = money(node.debitBalance - node.creditBalance);
            node.balanceType = resolveBalanceType(node.closingBalance, node.nature);
            node.children.sort((a, b) => a.name.localeCompare(b.name));
        };

        const tree = [...groupNodes.values()]
            .filter(node => !groupParents.get(node.code))
            .sort((a, b) => a.name.localeCompare(b.name));
        tree.forEach(rollup);

        return {
            branchId: branchId || null,
            totals: {
                debit: totalDebit,
                credit: totalCredit,
                difference: money(totalDebit - totalCredit)
            },
            rows,
            tree
        };
    }

    static async setOpeningBalance(
        actor: any,
        ledgerId: string,
        openingBalance: number,
        openingBalanceDate?: Date | string
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        if (openingBalance < 0) {
            throw new ApiError("Opening balance cannot be negative", 400);
        }

        const ledger = await prisma.ledger.findUnique({
            where: { id: ledgerId }
        });

        if (!ledger) {
            throw new ApiError("Ledger not found", 404);
        }

        if (ledger.branchId && !canAccessBranch(actor, ledger.branchId)) {
            throw new ApiError("You do not have access to this ledger", 403);
        }

        const effectiveOpeningDate = openingBalanceDate
            ? new Date(openingBalanceDate)
            : new Date();

        if (Number.isNaN(effectiveOpeningDate.getTime())) {
            throw new ApiError("openingBalanceDate must be a valid date", 400);
        }

        const amount = money(openingBalance);
        const isDebitNature = ledger.nature === LedgerNature.DEBIT;

        return prisma.$transaction(async (tx) => {
            await tx.ledger.update({
                where: { id: ledgerId },
                data: {
                    openingBalance: amount,
                    openingDebit: isDebitNature ? amount : 0,
                    openingCredit: isDebitNature ? 0 : amount,
                    openingBalanceDate: effectiveOpeningDate
                }
            });

            await this.syncCachedBalance(tx, ledgerId);

            return tx.ledger.findUnique({
                where: { id: ledgerId },
                include: { group: true, branch: true, agency: true }
            });
        });
    }

    private static gstSplit(
        totalGST: number,
        branchStateCode?: string | null,
        agencyStateCode?: string | null
    ): Array<{ taxKind: TaxKind; amount: number }> {
        const amount = money(totalGST);
        if (amount <= 0) {
            return [];
        }

        const sameState = branchStateCode && agencyStateCode && branchStateCode === agencyStateCode;
        if (!sameState) {
            return [{ taxKind: "IGST", amount }];
        }

        const cgst = money(amount / 2);
        return [
            { taxKind: "CGST", amount: cgst },
            { taxKind: "SGST", amount: money(amount - cgst) }
        ];
    }

    private static async getCashLedger(client: DbClient, branchId: string) {
        const branchCode = await this.getBranchCode(client, branchId);

        return this.getOrCreateLedger(client, {
            code: `CASH-${branchCode}`,
            name: `Cash-in-Hand - ${branchCode}`,
            category: LedgerType.CASH,
            groupCode: "CASH_IN_HAND",
            nature: LedgerNature.DEBIT,
            branchId
        });
    }

    private static async getBankLedger(client: DbClient, branchId: string) {
        const branchCode = await this.getBranchCode(client, branchId);

        return this.getOrCreateLedger(client, {
            code: `BANK-${branchCode}`,
            name: `Bank Accounts - ${branchCode}`,
            category: LedgerType.BANK,
            groupCode: "BANK_ACCOUNTS",
            nature: LedgerNature.DEBIT,
            branchId
        });
    }

    private static async resolveVisibleBankAccountsGroupId(client: DbClient) {
        const groups = await client.ledgerGroup.findMany({
            select: { id: true, code: true, name: true, parentId: true }
        });
        const currentAssetIds = new Set(
            groups
                .filter((group: { name: string }) => headingKey(group.name) === "currentassets")
                .map((group: { id: string }) => group.id)
        );
        const candidates = groups.filter((group: {
            name: string;
            code: string;
            parentId: string | null;
        }) =>
            Boolean(group.parentId) &&
            currentAssetIds.has(group.parentId) &&
            (headingKey(group.name) === "bankaccounts" || group.code === "BANK_ACCOUNTS")
        );
        const preferred = candidates.find((group: { code: string }) =>
            group.code === "BANK_ACCOUNTS"
        ) || candidates[0];
        return preferred?.id as string | undefined;
    }

    /**
     * Post a receipt or payment onto the bank the user selected.
     * When that account number is already a Bank Accounts ledger, the
     * movement is added there. Otherwise a ledger is created under the
     * visible Bank Accounts group.
     */
    private static async getBankAccountLedger(
        client: DbClient,
        branchId: string,
        bankAccount?: {
            id: string;
            bankName: string;
            accountNumber: string;
        } | null
    ) {
        if (!bankAccount) {
            return this.getBankLedger(client, branchId);
        }

        const groups = await client.ledgerGroup.findMany({
            select: { id: true, code: true, name: true }
        });
        const bankGroupIds = groups
            .filter((group: { name: string; code: string }) =>
                headingKey(group.name) === "bankaccounts" || group.code === "BANK_ACCOUNTS"
            )
            .map((group: { id: string }) => group.id);
        if (bankGroupIds.length > 0) {
            const ledgers = await client.ledger.findMany({
                where: {
                    branchId,
                    isActive: true,
                    groupId: { in: bankGroupIds }
                }
            });
            const matches = ledgers.filter((ledger: { name: string }) =>
                ledgerNameMatchesBankAccount(ledger.name, bankAccount.accountNumber)
            );
            const existing = matches.find((ledger: { code: string }) =>
                !isOperationalBankLedgerCode(ledger.code)
            ) || matches[0];
            if (existing) return existing;
        }

        const branchCode = await this.getBranchCode(client, branchId);
        const bankName = String(bankAccount.bankName || "Bank Account")
            .replace(/\s+/g, " ")
            .trim();
        const accountNumber = String(bankAccount.accountNumber || "")
            .replace(/\s+/g, " ")
            .trim();
        const visibleGroupId = await this.resolveVisibleBankAccountsGroupId(client);
        const name = accountNumber ? `${bankName} - ${accountNumber}` : bankName;
        const ledger = await this.getOrCreateLedger(client, {
            code: `BANK-ACCOUNT-${branchCode}-${bankAccount.id.substring(0, 8).toUpperCase()}`,
            name,
            category: LedgerType.BANK,
            groupCode: "BANK_ACCOUNTS",
            groupId: visibleGroupId,
            nature: LedgerNature.DEBIT,
            branchId
        });

        const placedOnVisibleGroup = !visibleGroupId || ledger.groupId === visibleGroupId;
        const nameHasAccount = !accountNumber || String(ledger.name).includes(accountNumber);
        if (placedOnVisibleGroup && nameHasAccount) return ledger;

        return client.ledger.update({
            where: { id: ledger.id },
            data: {
                ...(visibleGroupId ? { groupId: visibleGroupId } : {}),
                name
            }
        });
    }

    private static async getBankOdCcLedger(client: DbClient, branchId: string) {
        const branchCode = await this.getBranchCode(client, branchId);
        return this.getOrCreateLedger(client, {
            code: `BANK-OD-CC-${branchCode}`,
            name: `Bank OD & CC Account - ${branchCode}`,
            category: LedgerType.JOURNAL,
            groupCode: "LOANS",
            nature: LedgerNature.CREDIT,
            branchId
        });
    }

    static async getPaymentLedger(
        client: DbClient,
        branchId: string,
        paymentThrough?: PaymentType | null,
        bankAccount?: {
            id: string;
            bankName: string;
            accountNumber: string;
        } | null
    ) {
        return paymentThrough === PaymentType.CASH
            ? this.getCashLedger(client, branchId)
            : this.getBankAccountLedger(client, branchId, bankAccount);
    }

    static async getOrCreateCustomerLedger(client: DbClient, branchId: string, agencyId: string) {
        const [branchCode, agency] = await Promise.all([
            this.getBranchCode(client, branchId),
            this.getAgency(client, agencyId)
        ]);

        return this.getOrCreateLedger(client, {
            code: `DEBTOR-${branchCode}-${agencyId.substring(0, 8).toUpperCase()}`,
            name: `${agency.name} - Sundry Debtor`,
            category: LedgerType.CUSTOMER,
            groupCode: "SUNDRY_DEBTORS",
            nature: LedgerNature.DEBIT,
            branchId,
            agencyId,
            gstApplicable: Boolean(agency.gstin),
            gstin: agency.gstin
        });
    }

    static async getOrCreateVendorLedger(client: DbClient, branchId: string, agencyId: string) {
        const [branchCode, agency] = await Promise.all([
            this.getBranchCode(client, branchId),
            this.getAgency(client, agencyId)
        ]);

        return this.getOrCreateLedger(client, {
            code: `CREDITOR-${branchCode}-${agencyId.substring(0, 8).toUpperCase()}`,
            name: `${agency.name} - Sundry Creditor`,
            category: LedgerType.VENDOR,
            groupCode: "SUNDRY_CREDITORS",
            nature: LedgerNature.CREDIT,
            branchId,
            agencyId,
            gstApplicable: Boolean(agency.gstin),
            gstin: agency.gstin
        });
    }

    private static async getSalesLedger(client: DbClient, branchId: string) {
        const branchCode = await this.getBranchCode(client, branchId);

        return this.getOrCreateLedger(client, {
            code: `SALES-${branchCode}`,
            name: `Sales - ${branchCode}`,
            category: LedgerType.SALES,
            groupCode: "SALES",
            nature: LedgerNature.CREDIT,
            branchId
        });
    }

    private static async getPurchaseLedger(
        client: DbClient,
        branchId: string,
        voucherType: VoucherType = VoucherType.PURCHASE
    ) {
        const branchCode = await this.getBranchCode(client, branchId);
        const labels: Partial<Record<VoucherType, string>> = {
            [VoucherType.IGST_PURCHASE]: "IGST PURCHASE",
            [VoucherType.GST_PURCHASE]: "GST PURCHASE",
            [VoucherType.CST_PURCHASE]: "CST PURCHASE",
            [VoucherType.DISCOUNT_PURCHASE]: "DISCOUNT",
            [VoucherType.HIGH_SEAS_PURCHASE]: "HIGH SEAS PURCHASE",
            [VoucherType.IMPORT_PURCHASE]: "IMPORT PURCHASE",
            [VoucherType.VAT_PURCHASE]: "VAT PURCHASE",
            [VoucherType.INTEREST_SAUNDRY_CREDITORS]: "INTEREST PAID TO S.CREDITORS"
        };
        const label = labels[voucherType] || "Purchase";

        return this.getOrCreateLedger(client, {
            code: label === "Purchase"
                ? `PURCHASE-${branchCode}`
                : `${this.normalizeCode(label)}-${branchCode}`,
            name: `${label} - ${branchCode}`,
            category: LedgerType.PURCHASE,
            groupCode: "PURCHASE",
            nature: LedgerNature.DEBIT,
            branchId
        });
    }

    static async getOrCreateImportedPurchaseTypeLedger(
        client: DbClient,
        branchId: string,
        importedType: string,
        importedPath?: string
    ) {
        const normalizedType = String(importedType || "")
            .replace(/_/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .toUpperCase();

        if (!normalizedType) {
            throw new ApiError("Transaction Type is required", 400);
        }

        const branchCode = await this.getBranchCode(client, branchId);
        const pathParts = normalizeImportedTransactionPath(importedPath).split(" / ").filter(Boolean);
        let groupId: string | undefined;
        if (pathParts.length > 0) {
            const rootCode = /^PURCHASE ACCOUNTS?$/i.test(pathParts[0]) ? "PURCHASE_ACCOUNTS" : null;
            let group = rootCode
                ? await this.getOrCreateGroup(client, rootCode)
                : await this.getOrCreateImportedJournalGroup(client, pathParts[0], null, LedgerNature.DEBIT);
            for (const segment of pathParts.slice(1)) {
                group = await this.getOrCreateImportedJournalGroup(client, segment, group.id, LedgerNature.DEBIT);
            }
            groupId = group.id;
        }

        const ledger = await this.getOrCreateLedger(client, {
            code: `PURCHASE-TYPE-${this.normalizeCode(normalizedType)}-${branchCode}`,
            name: normalizedType,
            category: LedgerType.PURCHASE,
            ...(groupId ? { groupId } : { groupCode: "PURCHASE" }),
            nature: LedgerNature.DEBIT,
            branchId
        });
        if (groupId && ledger.groupId !== groupId) {
            return client.ledger.update({ where: { id: ledger.id }, data: { groupId } });
        }
        return ledger;
    }

    static async getOrCreateImportedSalesTypeLedger(
        client: DbClient,
        branchId: string,
        importedType: string
    ) {
        const normalizedType = normalizeImportedTransactionType(importedType);

        if (!normalizedType) {
            throw new ApiError("Sales Transaction Type is required", 400);
        }

        const branchCode = await this.getBranchCode(client, branchId);

        return this.getOrCreateLedger(client, {
            code: `SALES-TYPE-${this.normalizeCode(normalizedType)}-${branchCode}`,
            name: normalizedType,
            category: LedgerType.SALES,
            groupCode: "SALES",
            nature: LedgerNature.CREDIT,
            branchId
        });
    }

    static async assignSaleToImportedType(
        tx: Prisma.TransactionClient,
        saleId: string,
        importedType: string
    ) {
        const normalizedType = normalizeImportedTransactionType(importedType);
        if (!normalizedType) {
            throw new ApiError("Sales Transaction Type is required", 400);
        }

        const sale = await tx.sale.findUnique({
            where: { id: saleId },
            select: { id: true, branchId: true }
        });

        if (!sale) {
            throw new ApiError("Sale not found", 404);
        }

        const targetLedger = await this.getOrCreateImportedSalesTypeLedger(
            tx,
            sale.branchId,
            normalizedType
        );
        const revenueEntries = await tx.ledgerEntry.findMany({
            where: {
                voucher: { sourceId: sale.id, voucherType: VoucherType.SALE },
                ledger: { category: LedgerType.SALES }
            },
            select: {
                id: true,
                ledgerId: true,
                ledger: { select: { code: true, name: true } }
            }
        });

        const conflictingEntry = revenueEntries.find(entry =>
            entry.ledgerId !== targetLedger.id &&
            String(entry.ledger.code || "").startsWith("SALES-TYPE-")
        );
        if (conflictingEntry) {
            throw new ApiError(
                `Sale is already classified as ${conflictingEntry.ledger.name}, not ${normalizedType}`,
                400
            );
        }

        const previousLedgerIds = [...new Set(
            revenueEntries.map(entry => entry.ledgerId)
        )];

        if (revenueEntries.length > 0) {
            await tx.ledgerEntry.updateMany({
                where: { id: { in: revenueEntries.map(entry => entry.id) } },
                data: { ledgerId: targetLedger.id }
            });
        }

        for (const ledgerId of [...previousLedgerIds, targetLedger.id]) {
            await this.syncCachedBalance(tx, ledgerId);
        }

        return targetLedger;
    }

    static async assignOutwardNoteToImportedSalesType(
        tx: Prisma.TransactionClient,
        noteId: string,
        importedType: string
    ) {
        const normalizedType = normalizeImportedTransactionType(importedType);
        if (!normalizedType) {
            throw new ApiError("Sales Transaction Type is required", 400);
        }

        const note = await tx.debitCreditNote.findUnique({
            where: { id: noteId },
            select: {
                id: true,
                branchId: true,
                sourceType: true,
                voucherId: true
            }
        });

        if (!note) {
            throw new ApiError("Debit/credit note not found", 404);
        }
        if (note.sourceType !== DebitCreditNoteSourceType.SALE) {
            throw new ApiError("Only sale debit/credit notes can be classified as GST SALES", 400);
        }
        if (!note.voucherId) {
            throw new ApiError("Debit/credit note has no accounting voucher", 400);
        }

        const targetLedger = await this.getOrCreateImportedSalesTypeLedger(
            tx,
            note.branchId,
            normalizedType
        );
        const adjustmentEntries = await tx.ledgerEntry.findMany({
            where: {
                voucherId: note.voucherId,
                ledger: {
                    category: LedgerType.JOURNAL,
                    OR: [
                        { code: { startsWith: "SALE-DEBIT_NOTE-" } },
                        { code: { startsWith: "SALE-CREDIT_NOTE-" } },
                        { name: { equals: "Sales Debit Note Adjustments", mode: "insensitive" } },
                        { name: { equals: "Sales Credit Note Adjustments", mode: "insensitive" } }
                    ]
                }
            },
            select: {
                id: true,
                ledgerId: true,
                ledger: { select: { code: true, name: true } }
            }
        });

        const previousLedgerIds = [...new Set(
            adjustmentEntries.map(entry => entry.ledgerId)
        )];

        if (adjustmentEntries.length > 0) {
            await tx.ledgerEntry.updateMany({
                where: { id: { in: adjustmentEntries.map(entry => entry.id) } },
                data: { ledgerId: targetLedger.id }
            });
        }

        for (const ledgerId of [...previousLedgerIds, targetLedger.id]) {
            await this.syncCachedBalance(tx, ledgerId);
        }

        return targetLedger;
    }

    static async assignPurchaseToImportedType(
        purchaseId: string,
        importedType: string,
        importedPath?: string
    ) {
        return prisma.$transaction(async tx => {
            const purchase = await tx.purchase.findUnique({
                where: { id: purchaseId },
                select: { id: true, branchId: true }
            });

            if (!purchase) {
                throw new ApiError("Purchase not found", 404);
            }

            const targetLedger = await this.getOrCreateImportedPurchaseTypeLedger(
                tx,
                purchase.branchId,
                importedType,
                importedPath
            );
            const purchaseEntries = await tx.ledgerEntry.findMany({
                where: {
                    voucher: { sourceId: purchase.id },
                    ledger: { category: LedgerType.PURCHASE }
                },
                select: { id: true, ledgerId: true }
            });
            const previousLedgerIds = [...new Set(
                purchaseEntries.map(entry => entry.ledgerId)
            )];

            if (purchaseEntries.length > 0) {
                await tx.ledgerEntry.updateMany({
                    where: { id: { in: purchaseEntries.map(entry => entry.id) } },
                    data: { ledgerId: targetLedger.id }
                });

                for (const ledgerId of [...previousLedgerIds, targetLedger.id]) {
                    await this.syncCachedBalance(tx, ledgerId);
                }
            }

            return targetLedger;
        });
    }

    /**
     * Move existing Purchase voucher postings under a Tally-style hierarchy.
     *
     * This changes only LedgerEntry rows whose voucher sourceId is a Purchase
     * and whose current ledger is a PURCHASE ledger. The Purchase, Voucher,
     * vendor, GST, transaction and debit/credit-note records are not changed.
     */
    static async bulkClassifyPurchaseVouchers(
        actor: any,
        payload: {
            path?: string;
            headName?: string;
            branchId?: string;
            purchaseIds?: string[];
            voucherIds?: string[];
            voucherNos?: string[];
            all?: boolean;
        }
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const rawPath = payload.path || payload.headName;
        let path = normalizeImportedTransactionPath(rawPath);
        if (!path) {
            throw new ApiError("Purchase hierarchy path is required", 400);
        }

        const pathParts = path.split(" / ").filter(Boolean);
        if (!/^PURCHASE ACCOUNTS?$/i.test(pathParts[0])) {
            path = normalizeImportedTransactionPath(`Purchase Accounts / ${path}`);
        }

        const importedType = importedTransactionTypeFromPath(path);
        if (!importedType) {
            throw new ApiError("Purchase hierarchy path must contain a leaf name", 400);
        }

        const requestedPurchaseIds = [...new Set(
            (payload.purchaseIds || []).map(String).map(x => x.trim()).filter(Boolean)
        )];
        const requestedVoucherIds = [...new Set(
            (payload.voucherIds || []).map(String).map(x => x.trim()).filter(Boolean)
        )];
        const requestedVoucherNos = [...new Set(
            (payload.voucherNos || []).map(String).map(x => x.trim()).filter(Boolean)
        )];

        if (
            !payload.all &&
            requestedPurchaseIds.length === 0 &&
            requestedVoucherIds.length === 0 &&
            requestedVoucherNos.length === 0
        ) {
            throw new ApiError(
                "Provide purchaseIds, voucherIds, voucherNos, or all:true",
                400
            );
        }

        const effectiveBranchId = resolveRequestedBranchId(actor, payload.branchId);
        const branchWhere = branchIdFilter(actor, payload.branchId);

        if (payload.all && actor.branchAccessType !== "ALL" && !actor.branchIds?.length && !actor.branchId) {
            throw new ApiError("Your user is not assigned to a branch", 400);
        }

        const purchaseVoucherTypes: VoucherType[] = [
            VoucherType.PURCHASE,
            VoucherType.RCM_PURCHASE,
            VoucherType.IGST_PURCHASE,
            VoucherType.GST_PURCHASE,
            VoucherType.CST_PURCHASE,
            VoucherType.DISCOUNT_PURCHASE,
            VoucherType.HIGH_SEAS_PURCHASE,
            VoucherType.IMPORT_PURCHASE,
            VoucherType.VAT_PURCHASE,
            VoucherType.INTEREST_SAUNDRY_CREDITORS
        ];

        return prisma.$transaction(async tx => {
            const selectedIds = new Set<string>(requestedPurchaseIds);

            if (requestedVoucherIds.length > 0) {
                const vouchers = await tx.voucher.findMany({
                    where: {
                        id: { in: requestedVoucherIds },
                        voucherType: { in: purchaseVoucherTypes },
                        ...branchWhere
                    },
                    select: { sourceId: true }
                });
                for (const voucher of vouchers) selectedIds.add(voucher.sourceId);
            }

            if (requestedVoucherNos.length > 0) {
                const [vouchers, purchases] = await Promise.all([
                    tx.voucher.findMany({
                        where: {
                            voucherNo: { in: requestedVoucherNos },
                            voucherType: { in: purchaseVoucherTypes },
                            ...branchWhere
                        },
                        select: { sourceId: true }
                    }),
                    tx.purchase.findMany({
                        where: {
                            invoiceNo: { in: requestedVoucherNos },
                            ...branchWhere
                        },
                        select: { id: true }
                    })
                ]);
                for (const voucher of vouchers) selectedIds.add(voucher.sourceId);
                for (const purchase of purchases) selectedIds.add(purchase.id);
            }

            const purchases = await tx.purchase.findMany({
                where: {
                    status: PurchaseStatus.APPROVED,
                    ...branchWhere,
                    ...(payload.all
                        ? {}
                        : { id: { in: [...selectedIds] } })
                },
                select: {
                    id: true,
                    invoiceNo: true,
                    branchId: true
                }
            });

            if (purchases.length === 0) {
                throw new ApiError("No approved Purchase vouchers matched the selection", 404);
            }

            const targetLedgers = new Map<string, any>();
            const affectedLedgerIds = new Set<string>();
            const moved: Array<{
                purchaseId: string;
                invoiceNo: string;
                ledgerId: string;
                ledgerName: string;
                movedEntries: number;
            }> = [];
            const skipped: Array<{
                purchaseId: string;
                invoiceNo: string;
                reason: string;
            }> = [];

            for (const purchase of purchases) {
                let target = targetLedgers.get(purchase.branchId);
                if (!target) {
                    target = await this.getOrCreateImportedPurchaseTypeLedger(
                        tx,
                        purchase.branchId,
                        importedType,
                        path
                    );
                    targetLedgers.set(purchase.branchId, target);
                }

                const entries = await tx.ledgerEntry.findMany({
                    where: {
                        voucher: { sourceId: purchase.id },
                        ledger: { category: LedgerType.PURCHASE }
                    },
                    select: { id: true, ledgerId: true }
                });

                if (entries.length === 0) {
                    skipped.push({
                        purchaseId: purchase.id,
                        invoiceNo: purchase.invoiceNo,
                        reason: "No posted Purchase ledger entry found"
                    });
                    continue;
                }

                for (const entry of entries) affectedLedgerIds.add(entry.ledgerId);
                affectedLedgerIds.add(target.id);
                await tx.ledgerEntry.updateMany({
                    where: { id: { in: entries.map(entry => entry.id) } },
                    data: { ledgerId: target.id }
                });

                moved.push({
                    purchaseId: purchase.id,
                    invoiceNo: purchase.invoiceNo,
                    ledgerId: target.id,
                    ledgerName: target.name,
                    movedEntries: entries.length
                });
            }

            for (const ledgerId of affectedLedgerIds) {
                await this.syncCachedBalance(tx, ledgerId);
            }

            return {
                path,
                importedType,
                matchedPurchases: purchases.length,
                movedPurchases: moved.length,
                movedEntries: moved.reduce((sum, row) => sum + row.movedEntries, 0),
                skipped,
                ledgers: [...targetLedgers.values()].map(ledger => ({
                    id: ledger.id,
                    name: ledger.name,
                    code: ledger.code,
                    groupId: ledger.groupId
                })),
                vouchers: moved
            };
        });
    }

    /**
     * Repair Purchase Accounts after an overly broad classification. Each
     * posted Purchase voucher is restored to the ledger represented by its
     * Voucher.voucherType. Only LedgerType.PURCHASE entries are moved.
     */
    static async restorePurchaseVoucherClassifications(
        actor: any,
        payload: { branchId?: string }
    ) {
        if (!actor?.id) throw new ApiError("Unauthorized", 401);

        const effectiveBranchId = resolveRequestedBranchId(actor, payload.branchId);
        const branchWhere = branchIdFilter(actor, payload.branchId);

        const purchaseTypes = new Set<VoucherType>([
            VoucherType.PURCHASE,
            VoucherType.RCM_PURCHASE,
            VoucherType.IGST_PURCHASE,
            VoucherType.GST_PURCHASE,
            VoucherType.CST_PURCHASE,
            VoucherType.DISCOUNT_PURCHASE,
            VoucherType.HIGH_SEAS_PURCHASE,
            VoucherType.IMPORT_PURCHASE,
            VoucherType.VAT_PURCHASE,
            VoucherType.INTEREST_SAUNDRY_CREDITORS
        ]);

        return prisma.$transaction(async tx => {
            // The posted Voucher is the source of truth. Purchase.voucherType
            // can be null or generic even when the accounting voucher was
            // created as GST/IGST/CST/etc.
            const vouchers = await tx.voucher.findMany({
                where: {
                    voucherType: { in: [...purchaseTypes] },
                    ...branchWhere
                },
                select: {
                    id: true,
                    sourceId: true,
                    branchId: true,
                    voucherNo: true,
                    voucherType: true
                }
            });

            const affectedLedgerIds = new Set<string>();
            const movedByType = new Map<string, {
                voucherType: string;
                ledgerId: string;
                ledgerName: string;
                purchases: number;
                entries: number;
            }>();
            const skipped: Array<{ purchaseId: string; invoiceNo: string; reason: string }> = [];

            for (const voucher of vouchers) {
                const voucherType = voucher.voucherType;
                const branchId = voucher.branchId || effectiveBranchId || actor.branchId;
                if (!branchId) {
                    skipped.push({
                        purchaseId: voucher.sourceId,
                        invoiceNo: voucher.voucherNo,
                        reason: "Purchase voucher has no branch"
                    });
                    continue;
                }
                const target = await this.getPurchaseLedger(
                    tx,
                    branchId,
                    voucherType
                );
                const entries = await tx.ledgerEntry.findMany({
                    where: {
                        voucherId: voucher.id,
                        ledger: { category: LedgerType.PURCHASE }
                    },
                    select: { id: true, ledgerId: true }
                });

                if (entries.length === 0) {
                    skipped.push({
                        purchaseId: voucher.sourceId,
                        invoiceNo: voucher.voucherNo,
                        reason: "No Purchase ledger posting found"
                    });
                    continue;
                }

                for (const entry of entries) affectedLedgerIds.add(entry.ledgerId);
                affectedLedgerIds.add(target.id);
                await tx.ledgerEntry.updateMany({
                    where: { id: { in: entries.map(entry => entry.id) } },
                    data: { ledgerId: target.id }
                });

                const key = String(voucherType);
                const summary = movedByType.get(key) || {
                    voucherType: key,
                    ledgerId: target.id,
                    ledgerName: target.name,
                    purchases: 0,
                    entries: 0
                };
                summary.purchases += 1;
                summary.entries += entries.length;
                movedByType.set(key, summary);
            }

            for (const ledgerId of affectedLedgerIds) {
                await this.syncCachedBalance(tx, ledgerId);
            }

            return {
                branchId: effectiveBranchId || null,
                purchaseVouchers: vouchers.length,
                movedPurchases: [...movedByType.values()]
                    .reduce((sum, row) => sum + row.purchases, 0),
                movedEntries: [...movedByType.values()]
                    .reduce((sum, row) => sum + row.entries, 0),
                byVoucherType: [...movedByType.values()],
                skipped
            };
        });
    }

    /**
     * Read-only audit of the vouchers currently contributing to a Purchase
     * Account category. This deliberately does not create a group or ledger.
     */
    static async previewPurchaseVoucherClassification(
        actor: any,
        payload: {
            path?: string;
            headName?: string;
            branchId?: string;
            voucherNos?: string[];
        }
    ) {
        if (!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        let path = normalizeImportedTransactionPath(payload.path || payload.headName);
        if (!path) {
            throw new ApiError("Purchase hierarchy path is required", 400);
        }
        if (!/^PURCHASE ACCOUNTS?\s*\//i.test(path)) {
            path = normalizeImportedTransactionPath(`Purchase Accounts / ${path}`);
        }

        const importedType = importedTransactionTypeFromPath(path);
        const requestedVoucherNos = [...new Set(
            (payload.voucherNos || []).map(String).map(value => value.trim()).filter(Boolean)
        )];
        const effectiveBranchId = resolveRequestedBranchId(actor, payload.branchId);
        const branchWhere = branchIdFilter(actor, payload.branchId);

        const groups = await prisma.ledgerGroup.findMany({
            select: { id: true, name: true, parentId: true, code: true }
        });
        const groupById = new Map(groups.map(group => [group.id, group]));
        const groupPathCache = new Map<string, string>();
        const getGroupPath = (groupId: string): string => {
            const cached = groupPathCache.get(groupId);
            if (cached) return cached;
            const names: string[] = [];
            const visited = new Set<string>();
            let current = groupById.get(groupId);
            while (current && !visited.has(current.id)) {
                visited.add(current.id);
                names.unshift(current.name);
                current = current.parentId ? groupById.get(current.parentId) : undefined;
            }
            const result = normalizeImportedTransactionPath(names.join(" / "));
            groupPathCache.set(groupId, result);
            return result;
        };

        const targetPath = path.toUpperCase();
        const targetCodePrefix = `PURCHASE-TYPE-${this.normalizeCode(importedType)}-`;
        const candidateLedgers = await prisma.ledger.findMany({
            where: {
                isActive: true,
                category: LedgerType.PURCHASE,
                ...branchWhere
            },
            include: {
                group: true,
                branch: { select: { id: true, code: true, name: true } }
            }
        });
        const targetLedgers = candidateLedgers.filter(
            ledger => {
                const normalizedName = normalizeImportedTransactionType(ledger.name)
                    .replace(/\s+-\s+[^-]+$/, "")
                    .trim();
                const nameMatches = normalizedName === importedType;
                const pathMatches = getGroupPath(ledger.groupId).toUpperCase() === targetPath;
                const codeMatches = ledger.code.startsWith(targetCodePrefix);
                // The report also supports older ledgers whose name was the
                // imported category but whose code predates PURCHASE-TYPE.
                return pathMatches || codeMatches || nameMatches;
            }
        );
        const targetLedgerIds = targetLedgers.map(ledger => ledger.id);

        const entries = targetLedgerIds.length > 0
            ? await prisma.ledgerEntry.findMany({
                where: {
                    ledgerId: { in: targetLedgerIds },
                    voucher: { voucherType: VoucherType.PURCHASE }
                },
                select: {
                    ledgerId: true,
                    entryType: true,
                    amount: true,
                    voucher: {
                        select: {
                            id: true,
                            voucherNo: true,
                            sourceId: true,
                            voucherDate: true,
                            voucherType: true,
                            narration: true,
                            totalDebit: true,
                            totalCredit: true
                        }
                    }
                }
            })
            : [];

        const purchaseIds = [...new Set(entries.map(entry => entry.voucher.sourceId))];
        const purchases = purchaseIds.length > 0
            ? await prisma.purchase.findMany({
                where: { id: { in: purchaseIds } },
                select: {
                    id: true,
                    invoiceNo: true,
                    branchId: true,
                    status: true,
                    voucherType: true,
                    invoiceDate: true,
                    grandTotal: true,
                    agency: { select: { id: true, name: true } }
                }
            })
            : [];
        const purchaseById = new Map(purchases.map(purchase => [purchase.id, purchase]));
        const ledgerById = new Map(targetLedgers.map(ledger => [ledger.id, ledger]));
        const voucherRows = new Map<string, any>();

        for (const entry of entries) {
            const purchase = purchaseById.get(entry.voucher.sourceId);
            const key = purchase?.id || entry.voucher.sourceId;
            const current = voucherRows.get(key) || {
                purchaseId: purchase?.id || null,
                invoiceNo: purchase?.invoiceNo || null,
                voucherNo: entry.voucher.voucherNo,
                voucherId: entry.voucher.id,
                voucherDate: entry.voucher.voucherDate,
                status: purchase?.status || null,
                sourceType: "PURCHASE",
                voucherType: entry.voucher.voucherType,
                purchaseVoucherType: purchase?.voucherType || null,
                invoiceDate: purchase?.invoiceDate || null,
                purchaseGrandTotal: purchase ? Number(purchase.grandTotal || 0) : null,
                agency: purchase?.agency || null,
                narration: entry.voucher.narration,
                voucherTotalDebit: Number(entry.voucher.totalDebit || 0),
                voucherTotalCredit: Number(entry.voucher.totalCredit || 0),
                countedUnderPath: true,
                ledger: ledgerById.get(entry.ledgerId)?.name || null,
                debit: 0,
                credit: 0
            };
            if (entry.entryType === EntryType.DEBIT) current.debit += Number(entry.amount);
            else current.credit += Number(entry.amount);
            voucherRows.set(key, current);
        }

        // Legacy reporting-only Purchase mappings are included by the Trial
        // Balance report and therefore exposed as a separate audit source.
        const pathPurchases = await prisma.purchase.findMany({
            where: {
                ...branchWhere,
                status: PurchaseStatus.APPROVED,
                AND: [
                    { path: { not: null } },
                    { path: { not: "" } }
                ]
            },
            select: {
                id: true,
                invoiceNo: true,
                path: true,
                invoiceDate: true,
                grandTotal: true,
                voucherType: true,
                agency: { select: { id: true, name: true } }
            }
        });
        const normalizePurchaseHead = (value: string | null | undefined) => {
            const head = importedTransactionTypeFromPath(value);
            return head === "DISCOUNT PURCHASE" ? "DISCOUNT" : head;
        };
        const pathMatchedPurchases = pathPurchases.filter(purchase =>
            normalizePurchaseHead(purchase.path) === importedType
        );

        const legacyPurchases = await prisma.purchase.findMany({
            where: {
                ...branchWhere,
                status: PurchaseStatus.APPROVED,
                remarks: { contains: "[[TB_PURCHASE_SUBGROUPS:" }
            },
            select: { id: true, invoiceNo: true, remarks: true }
        });
        const legacyRows: any[] = [];
        for (const purchase of legacyPurchases) {
            const match = purchase.remarks?.match(/\[\[TB_PURCHASE_SUBGROUPS:(.*?)\]\]/s);
            if (!match) continue;
            try {
                const mappings = JSON.parse(match[1]);
                for (const mapping of Array.isArray(mappings) ? mappings : []) {
                    if (String(mapping?.name || "").trim().toUpperCase() !== importedType) continue;
                    legacyRows.push({
                        purchaseId: purchase.id,
                        invoiceNo: purchase.invoiceNo,
                        source: "LEGACY_REPORTING_MAPPING",
                        type: "PURCHASE",
                        entryType: mapping.entryType,
                        amount: Number(mapping.amount || 0),
                        countedUnderPath: true
                    });
                }
            } catch {
                // Ignore malformed legacy markers; the normal ledger data is unaffected.
            }
        }

        const notes = await prisma.debitCreditNote.findMany({
            where: {
                ...branchWhere,
                sourceType: DebitCreditNoteSourceType.PURCHASE,
                status: DebitCreditNoteStatus.APPROVED,
                categoryPath: { equals: path, mode: "insensitive" }
            },
            select: {
                id: true,
                noteNo: true,
                type: true,
                totalAmount: true,
                noteDate: true,
                categoryPath: true,
                purchase: { select: { id: true, invoiceNo: true, voucherType: true } },
                agency: { select: { id: true, name: true } },
                voucher: {
                    select: {
                        id: true,
                        voucherNo: true,
                        voucherType: true,
                        totalDebit: true,
                        totalCredit: true
                    }
                }
            },
            orderBy: { noteDate: "asc" }
        });

        // Requested numbers must be checked against the complete Purchase
        // register, not only against vouchers already classified to this path.
        // This is what distinguishes "missing" from "exists but not mapped".
        const requestedPurchases = requestedVoucherNos.length > 0
            ? await prisma.purchase.findMany({
                where: {
                    invoiceNo: { in: requestedVoucherNos },
                    ...branchWhere
                },
                select: { id: true, invoiceNo: true, status: true, branchId: true }
            })
            : [];
        const requestedSystemVouchers = requestedVoucherNos.length > 0
            ? await prisma.voucher.findMany({
                where: {
                    voucherNo: { in: requestedVoucherNos },
                    voucherType: { in: [VoucherType.PURCHASE, VoucherType.IGST_PURCHASE, VoucherType.GST_PURCHASE, VoucherType.CST_PURCHASE, VoucherType.DISCOUNT_PURCHASE, VoucherType.HIGH_SEAS_PURCHASE, VoucherType.IMPORT_PURCHASE, VoucherType.VAT_PURCHASE, VoucherType.INTEREST_SAUNDRY_CREDITORS] },
                    ...branchWhere
                },
                select: { id: true, voucherNo: true, sourceId: true, voucherType: true }
            })
            : [];

        const voucherList = [...voucherRows.values()];
        const voucherPurchaseIds = new Set(
            voucherList.map(row => row.purchaseId).filter(Boolean)
        );
        for (const purchase of pathMatchedPurchases) {
            if (voucherPurchaseIds.has(purchase.id)) continue;
            voucherList.push({
                purchaseId: purchase.id,
                invoiceNo: purchase.invoiceNo,
                voucherNo: purchase.invoiceNo,
                voucherId: null,
                voucherDate: purchase.invoiceDate,
                status: PurchaseStatus.APPROVED,
                sourceType: "PURCHASE_PATH",
                voucherType: purchase.voucherType,
                purchaseVoucherType: purchase.voucherType,
                invoiceDate: purchase.invoiceDate,
                purchaseGrandTotal: Number(purchase.grandTotal || 0),
                agency: purchase.agency,
                narration: purchase.path,
                countedUnderPath: true,
                ledger: importedType,
                debit: Number(purchase.grandTotal || 0),
                credit: 0
            });
            voucherPurchaseIds.add(purchase.id);
        }
        const pathPurchaseIds = new Set(pathMatchedPurchases.map(purchase => purchase.id));
        const legacyPurchaseIds = new Set(legacyRows.map(row => row.purchaseId));
        const requested = requestedVoucherNos.map(requested => {
            const key = requested.toUpperCase();
            const matchingVoucher = voucherList.filter(row =>
                String(row.voucherNo || "").toUpperCase() === key ||
                String(row.invoiceNo || "").toUpperCase() === key
            );
            const matchingPurchase = requestedPurchases.find(purchase =>
                String(purchase.invoiceNo || "").toUpperCase() === key
            );
            const matchingSystemVoucher = requestedSystemVouchers.find(voucher =>
                String(voucher.voucherNo || "").toUpperCase() === key
            );
            const legacy = legacyRows.filter(row =>
                String(row.invoiceNo || "").toUpperCase() === key
            );
            const note = notes.filter(row => String(row.noteNo || "").toUpperCase() === key);
            const exists = Boolean(
                matchingVoucher.length ||
                matchingPurchase ||
                matchingSystemVoucher ||
                legacy.length ||
                note.length
            );
            return {
                requestedVoucherNo: requested,
                exists,
                countedUnderPath: Boolean(
                    matchingVoucher.length ||
                    legacy.length ||
                    note.length ||
                    (matchingPurchase && pathPurchaseIds.has(matchingPurchase.id))
                ),
                purchase: matchingVoucher[0] || matchingPurchase || null,
                systemVoucher: matchingSystemVoucher || null,
                legacyMappings: legacy,
                notes: note
            };
        });

        const duplicateRisk = voucherList
            .filter(row => row.purchaseId && legacyPurchaseIds.has(row.purchaseId))
            .map(row => ({ purchaseId: row.purchaseId, invoiceNo: row.invoiceNo }));

        return {
            path,
            importedType,
            branchId: effectiveBranchId || null,
            targetLedgers: targetLedgers.map(ledger => ({
                id: ledger.id,
                code: ledger.code,
                name: ledger.name,
                groupPath: getGroupPath(ledger.groupId),
                branch: ledger.branch
            })),
            summary: {
                purchaseVouchersCounted: voucherList.length,
                legacyPurchaseMappings: legacyRows.length,
                inwardNotesCounted: notes.length,
                requested: requestedVoucherNos.length,
                requestedMissing: requested.filter(row => !row.exists).length,
                requestedNotCounted: requested.filter(row => row.exists && !row.countedUnderPath).length,
                duplicateRisk: duplicateRisk.length > 0
            },
            vouchers: voucherList,
            legacyMappings: legacyRows,
            inwardNotes: notes.map(note => ({
                ...note,
                sourceType: "INWARD_PURCHASE_NOTE",
                trialBalanceSide: note.type === DebitCreditNoteType.CREDIT_NOTE
                    ? "DEBIT"
                    : "CREDIT"
            })),
            requested,
            duplicateRisk
        };
    }

    /**
     * Older inward-note imports incorrectly moved the linked Purchase
     * invoice's own entry into the debit/credit note Path. Restore only an
     * entry that is currently on that same note-path ledger; the note voucher
     * itself has a different sourceId and is deliberately left untouched.
     */
    static async restorePurchaseVoucherLedgerFromInwardNotePath(
        client: DbClient,
        purchaseId: string,
        notePathLedgerId: string
    ) {
        const purchase = await client.purchase.findUnique({
            where: { id: purchaseId },
            select: { id: true, branchId: true, voucherType: true }
        });
        if (!purchase) return;

        const restoredLedger = await this.getPurchaseLedger(
            client,
            purchase.branchId,
            purchase.voucherType || VoucherType.PURCHASE
        );
        const entries = await client.ledgerEntry.findMany({
            where: {
                ledgerId: notePathLedgerId,
                ledger: { category: LedgerType.PURCHASE },
                voucher: { sourceId: purchase.id }
            },
            select: { id: true }
        });
        if (entries.length === 0 || restoredLedger.id === notePathLedgerId) return;

        await client.ledgerEntry.updateMany({
            where: { id: { in: entries.map(entry => entry.id) } },
            data: { ledgerId: restoredLedger.id }
        });
        await Promise.all([
            this.syncCachedBalance(client, notePathLedgerId),
            this.syncCachedBalance(client, restoredLedger.id)
        ]);
    }

    static async getInputGstLedger(client: DbClient, branchId: string, taxKind: TaxKind) {
        const branchCode = await this.getBranchCode(client, branchId);

        return this.getOrCreateLedger(client, {
            code: `INPUT-GST-${taxKind}-${branchCode}`,
            name: `Input GST ${taxKind} - ${branchCode}`,
            category: LedgerType.GST,
            groupCode: `INPUT_GST_${taxKind}`,
            nature: LedgerNature.DEBIT,
            branchId,
            gstApplicable: true
        });
    }

    static async getOutputGstLedger(client: DbClient, branchId: string, taxKind: TaxKind) {
        const branchCode = await this.getBranchCode(client, branchId);

        return this.getOrCreateLedger(client, {
            code: `OUTPUT-GST-${taxKind}-${branchCode}`,
            name: `Output GST ${taxKind} - ${branchCode}`,
            category: LedgerType.GST,
            groupCode: `OUTPUT_GST_${taxKind}`,
            nature: LedgerNature.CREDIT,
            branchId,
            gstApplicable: true
        });
    }

    static async getOrCreateTcsLedger(client: DbClient, branchId: string) {
        const branchCode = await this.getBranchCode(client, branchId);

        return this.getOrCreateLedger(client, {
            code: `TCS-${branchCode}`,
            name: `TCS Payable - ${branchCode}`,
            category: LedgerType.GST,
            groupCode: "TCS_PAYABLE",
            nature: LedgerNature.CREDIT,
            branchId,
            gstApplicable: false
        });
    }

    private static async getSuspenseLedger(client: DbClient, branchId: string) {
        const branchCode = await this.getBranchCode(client, branchId);

        return this.getOrCreateLedger(client, {
            code: `SUSPENSE-${branchCode}`,
            name: `Suspense Account - ${branchCode}`,
            category: LedgerType.SUSPENSE,
            groupCode: "SUSPENSE_ACCOUNT",
            nature: LedgerNature.CREDIT,
            branchId
        });
    }

    static async getOrCreateRoundOffLedger(
        tx: Prisma.TransactionClient,
        branchId: string
    ) {

        const branchCode =
            await this.getBranchCode(
                tx,
                branchId
            );

        return this.getOrCreateLedger(tx, {

            code: `ROUND_OFF_${branchCode}`,

            name: "Round Off",

            category: LedgerType.ROUND_OFF,

            groupCode: "INDIRECT_EXPENSE",

            nature: LedgerNature.DEBIT,

            branchId
        });

    }

    static async ensureAgencyLedgers(
        tx: Prisma.TransactionClient,
        agencyId: string,
        branchIds: string[],
        agencyType: AgencyType
    ) {
        const uniqueBranchIds = [...new Set(branchIds.filter(Boolean))];

        for (const branchId of uniqueBranchIds) {
            if (agencyType === AgencyType.CLIENT || agencyType === AgencyType.BOTH) {
                await this.getOrCreateCustomerLedger(tx, branchId, agencyId);
            }

            if (agencyType === AgencyType.VENDOR || agencyType === AgencyType.BOTH) {
                await this.getOrCreateVendorLedger(tx, branchId, agencyId);
            }
        }
    }

    /** Post Purchase, Sale, Transaction entries */

    static async postPurchaseApproval(
        tx: Prisma.TransactionClient,
        purchaseId: string
    ) {
        const purchase = await tx.purchase.findUnique({
            where: { id: purchaseId },
            include: {
                agency: true,
                branch: true,
                allocations: true
            }
        });

        if (!purchase) {
            throw new ApiError("Purchase not found", 404);
        }

        const [
            purchaseLedger,
            vendorLedger,
            roundOffLedger
        ] = await Promise.all([
            this.getPurchaseLedger(tx, purchase.branchId, purchase.voucherType ?? VoucherType.PURCHASE),

            this.getOrCreateVendorLedger(
                tx,
                purchase.branchId,
                purchase.agencyId
            ),

            this.getOrCreateRoundOffLedger(
                tx,
                purchase.branchId
            )
        ]);

        const roundOff =
            Number(purchase.roundOffAmount);

        const assetOrder = purchase.purchaseOrderId
            ? await tx.purchaseOrder.findUnique({
                where: { id: purchase.purchaseOrderId },
                select: { orderType: true }
            })
            : null;

        const assetPurchase = assetOrder?.orderType === "ASSET";
        const isRcm =
            Boolean(purchase.isRcm) ||
            purchase.voucherType === VoucherType.RCM_PURCHASE;
        const gstTotal = Number(purchase.totalGSTAmount);
        const vendorAmount = isRcm
            ? money(Number(purchase.grandTotal) - gstTotal)
            : Number(purchase.grandTotal);
        const assetDebits: VoucherEntryPayload[] = [];
        if (assetPurchase) {
            const assetItems = await tx.purchaseItem.findMany({
                where: { purchaseId: purchase.id }
            });
            const byLedger = new Map<string, { amount: number; name: string }>();
            for (const item of assetItems) {
                if (!item.ledgerId) {
                    throw new ApiError("Asset purchase line has no ledger", 400);
                }
                const current = byLedger.get(item.ledgerId) || {
                    amount: 0,
                    name: item.assetName || "Asset"
                };
                current.amount = money(current.amount + Number(item.taxableAmount));
                byLedger.set(item.ledgerId, current);
            }
            for (const [ledgerId, row] of byLedger) {
                if (row.amount <= 0) continue;
                assetDebits.push({
                    ledgerId,
                    entryType: EntryType.DEBIT,
                    amount: row.amount,
                    branchId: purchase.branchId,
                    narration: `Invoice:${purchase.invoiceNo} ${row.name}`
                });
            }
        }

        const gstEntries: VoucherEntryPayload[] = [];

        const taxes = [
            {
                taxKind: "CGST" as TaxKind,
                amount: Number(purchase.totalCGSTAmount)
            },
            {
                taxKind: "SGST" as TaxKind,
                amount: Number(purchase.totalSGSTAmount)
            },
            {
                taxKind: "IGST" as TaxKind,
                amount: Number(purchase.totalIGSTAmount)
            }
        ];

        for (const tax of taxes) {

            if (isRcm || money(tax.amount) <= 0) continue;

            const gstLedger =
                await this.getInputGstLedger(
                    tx,
                    purchase.branchId,
                    tax.taxKind
                );

            gstEntries.push({
                ledgerId: gstLedger.id,
                entryType: EntryType.DEBIT,
                amount: money(tax.amount),
                branchId: purchase.branchId,
                narration:
                    `Invoice:${purchase.invoiceNo} GST:${tax.taxKind}`
            });
        }
        

        const debit =
            money(
                Number(purchase.subtotalAmount) +
                gstEntries.reduce(
                    (s, x) => s + Number(x.amount),
                    0
                ) +
                (roundOff > 0 ? roundOff : 0)
            );

        const credit =
            money(
                Number(purchase.grandTotal) +
                (roundOff < 0 ? Math.abs(roundOff) : 0)
            );

        // console.table({
        //     subtotal: Number(purchase.subtotalAmount),
        //     cgst: Number(purchase.totalCGSTAmount),
        //     sgst: Number(purchase.totalSGSTAmount),
        //     igst: Number(purchase.totalIGSTAmount),
        //     roundOff,
        //     grandTotal: Number(purchase.grandTotal),
        //     debit,
        //     credit,
        //     diff: money(debit - credit)
        // });

        return this.createVoucher({
            voucherType:
                purchase.voucherType ?? VoucherType.PURCHASE,
            sourceId: purchase.id,
            branchId: purchase.branchId,
            // Financial reports follow the supplier document date. Approval
            // controls when posting occurs, not the accounting period.
            voucherDate:
                purchase.invoiceDate ??
                purchase.approvedAt ??
                purchase.createdAt,

            narration:
                `${purchase.voucherType ?? VoucherType.PURCHASE}|${purchase.invoiceNo}|${purchase.agency.name}`,

            entries: [

                ...(assetPurchase
                    ? assetDebits
                    : [{
                        ledgerId: purchaseLedger.id,
                        entryType: EntryType.DEBIT,
                        amount: Number(purchase.subtotalAmount),
                        branchId: purchase.branchId,
                        narration:
                            `Invoice:${purchase.invoiceNo} Purchase Value`
                    }]),

                ...gstEntries,

                ...(roundOff !== 0
                    ? [{
                        ledgerId: roundOffLedger.id,

                        entryType:
                            roundOff > 0
                                ? EntryType.DEBIT
                                : EntryType.CREDIT,

                        amount: Math.abs(roundOff),

                        branchId: purchase.branchId,

                        narration:
                            `Invoice:${purchase.invoiceNo} Round Off`
                    }]
                    : []),

                ...(money(vendorAmount) === 0
                    ? []
                    : [{
                        ledgerId: vendorLedger.id,
                        entryType: vendorAmount > 0
                            ? EntryType.CREDIT
                            : EntryType.DEBIT,
                        amount: Math.abs(vendorAmount),
                        branchId: purchase.branchId,
                        narration:
                            `Invoice:${purchase.invoiceNo} Vendor Payable`
                    }])

            ]
        }, tx);
    }

    static async postSaleApproval(
        tx: Prisma.TransactionClient,
        saleId: string
    ) {
        const sale = await tx.sale.findUnique({
            where: { id: saleId },
            include: {
                agency: true,
                branch: true,
                allocations: true
            }
        });

        if (!sale) {
            throw new ApiError("Sale not found", 404);
        }

        const [
            customerLedger,
            salesLedger,
            roundOffLedger,
            tcsLedger
        ] = await Promise.all([
            this.getOrCreateCustomerLedger(
                tx,
                sale.branchId,
                sale.agencyId
            ),

            this.getSalesLedger(
                tx,
                sale.branchId
            ),

            this.getOrCreateRoundOffLedger(
                tx,
                sale.branchId
            ),

            this.getOrCreateTcsLedger(
                tx,
                sale.branchId
            )
        ]);

        const roundOff =
            Number(sale.roundOffAmount);

        const assetOrder = sale.salesOrderId
            ? await tx.salesOrder.findUnique({
                where: { id: sale.salesOrderId },
                select: { orderType: true }
            })
            : null;
        const assetSale = assetOrder?.orderType === "ASSET";

        // The database schema contains tcsAmount, but older generated Prisma
        // clients may not expose it on the inferred Sale type yet.
        const saleWithTcs = sale as typeof sale & { tcsAmount?: unknown };
        const tcsAmount =
            Number(saleWithTcs.tcsAmount || 0);

        const gstLines: VoucherEntryPayload[] = [];

        const taxes = [
            { taxKind: "CGST" as TaxKind, amount: Number(sale.totalCGSTAmount) },
            { taxKind: "SGST" as TaxKind, amount: Number(sale.totalSGSTAmount) },
            { taxKind: "IGST" as TaxKind, amount: Number(sale.totalIGSTAmount) }
        ];

        // Reverse charge: the customer owes only the value without GST. The GST is
        // posted separately to the RCM ledgers (RcmService).
        for (const tax of taxes) {

            if (sale.isRcm || tax.amount <= 0) continue;

            const gstLedger =
                await this.getOutputGstLedger(
                    tx,
                    sale.branchId,
                    tax.taxKind
                );

            gstLines.push({
                ledgerId: gstLedger.id,
                entryType: EntryType.CREDIT,
                amount: tax.amount,
                branchId: sale.branchId,
                narration:
                    `Invoice:${sale.invoiceNo} GST:${tax.taxKind}`
            });
        }

        const customerAmount = sale.isRcm
            ? money(Number(sale.grandTotal) - Number(sale.totalGSTAmount))
            : Number(sale.grandTotal);
        const assetCredits: VoucherEntryPayload[] = [];
        if (assetSale) {
            const assetItems = await tx.salesItem.findMany({
                where: { saleId: sale.id }
            });
            const byLedger = new Map<string, { amount: number; name: string }>();
            for (const item of assetItems) {
                if (!item.ledgerId) {
                    throw new ApiError("Asset sale line has no ledger", 400);
                }
                const current = byLedger.get(item.ledgerId) || {
                    amount: 0,
                    name: item.assetName || "Asset"
                };
                current.amount = money(current.amount + Number(item.taxableAmount));
                byLedger.set(item.ledgerId, current);
            }
            for (const [ledgerId, row] of byLedger) {
                if (row.amount <= 0) continue;
                assetCredits.push({
                    ledgerId,
                    entryType: EntryType.CREDIT,
                    amount: row.amount,
                    branchId: sale.branchId,
                    narration: `Invoice:${sale.invoiceNo} ${row.name}`
                });
            }
        }

        return this.createVoucher({
            voucherType: VoucherType.SALE,
            sourceId: sale.id,
            branchId: sale.branchId,
            voucherDate: sale.invoiceDate,

            narration:
                `SALE|${sale.invoiceNo}|${sale.agency.name}`,

            entries: [

                ...(money(customerAmount) === 0
                    ? []
                    : [{
                        ledgerId: customerLedger.id,
                        entryType: customerAmount > 0
                            ? EntryType.DEBIT
                            : EntryType.CREDIT,
                        amount: Math.abs(customerAmount),
                        branchId: sale.branchId,
                        narration:
                            `Invoice:${sale.invoiceNo} Customer Receivable`
                    }]),

                ...(assetSale
                    ? assetCredits
                    : [{
                        ledgerId: salesLedger.id,
                        entryType: EntryType.CREDIT,
                        amount: Number(sale.subTotalAmount),
                        branchId: sale.branchId,
                        narration:
                            `Invoice:${sale.invoiceNo} Sales`
                    }]),

                ...gstLines,

                ...(tcsAmount > 0
                    ? [{
                        ledgerId: tcsLedger.id,
                        entryType: EntryType.CREDIT,
                        amount: tcsAmount,
                        branchId: sale.branchId,
                        narration: `Invoice:${sale.invoiceNo} TCS`
                    }]
                    : []),

                ...(roundOff !== 0
                    ? [{
                        ledgerId: roundOffLedger.id,

                        entryType:
                            roundOff > 0
                                ? EntryType.CREDIT
                                : EntryType.DEBIT,

                        amount: Math.abs(roundOff),

                        branchId: sale.branchId,

                        narration:
                            `Invoice:${sale.invoiceNo} Round Off`
                    }]
                    : [])

            ]
        }, tx);
    }

    static async postDebitCreditNoteApproval(
        tx: Prisma.TransactionClient,
        noteId: string
    ) {
        const note = 
            await tx.debitCreditNote.findUnique({
                where: { id: noteId },
                include: {
                    agency: true,
                    sale: {
                        select: {
                            id: true,
                            invoiceNo: true
                        }
                    },
                    purchase: {
                        select: {
                            id: true,
                            invoiceNo: true
                        }
                    },
                    
                    particulars: true
                }
            });

        if (!note) {
            throw new ApiError(
                "Debit/Credit note not found for accounting posting", 
                404
            );
        }

        const amount = money(note.totalAmount);
        if (amount <= 0) {
            throw new ApiError("Debit/Credit note amount must be greater than zero", 400);
        }

        /** Resolving the source invoice */
        const isSale = note.sourceType ===
            DebitCreditNoteSourceType.SALE;
        const isPurchase = note.sourceType ===
            DebitCreditNoteSourceType.PURCHASE;

        const invoiceNo = isSale ?
            note.sale?.invoiceNo || note.noteNo :
            note.purchase?.invoiceNo || note.noteNo;

        /**
         * PARTY LEDGER
         * SALE -> CUSTOMER/SAUNDRY DEBTOR
         * PURCHASE -> VENDOR/SAUNDRY CREDITOR
         */

        // Notes without an agency still need a balanced voucher so they are
        // visible in Trial Balance. Use the branch suspense ledger for the
        // unidentified party side; no agency outstanding is updated.
        const partyLedger = !note.agencyId
            ? await this.getSuspenseLedger(tx, note.branchId)
            : isSale
                ? await this.getOrCreateCustomerLedger(
                    tx,
                    note.branchId,
                    note.agencyId
                )
                : await this.getOrCreateVendorLedger(
                    tx,
                    note.branchId,
                    note.agencyId
                );
                
                
        /** NOTE ADJUSTMENT LEDGER */
        const notePurchaseTypes: VoucherType[] = [
            VoucherType.IGST_PURCHASE,
            VoucherType.GST_PURCHASE,
            VoucherType.CST_PURCHASE,
            VoucherType.DISCOUNT_PURCHASE,
            VoucherType.HIGH_SEAS_PURCHASE,
            VoucherType.IMPORT_PURCHASE,
            VoucherType.VAT_PURCHASE,
            VoucherType.INTEREST_SAUNDRY_CREDITORS
        ];
        const noteLedger = isPurchase && note.purchaseVoucherType &&
            notePurchaseTypes.includes(note.purchaseVoucherType)
            ? await this.getPurchaseLedger(tx, note.branchId, note.purchaseVoucherType)
            : await this.getOrCreateLedger(
                    tx,
                    {
                        code: `${note.sourceType}-${note.type}-${note.branchId}`,

                        name: 
                            `${
                                isSale
                                    ? "Sales"
                                    : "Purchase"
                            } ${
                                note.type === 
                                DebitCreditNoteType.DEBIT_NOTE
                                    ? "Debit Note Adjustments"
                                    : "Credit Note Adjustments"
                            }`,

                        category: LedgerType.JOURNAL,

                        groupCode: 
                            note.type === DebitCreditNoteType.DEBIT_NOTE
                                ? "INDIRECT_INCOME"
                                : "INDIRECT_EXPENSE",

                        nature: 
                            note.type === DebitCreditNoteType.DEBIT_NOTE 
                            ? LedgerNature.CREDIT 
                            : LedgerNature.DEBIT,

                        branchId: note.branchId
                    }
                );

        /** VOUCHER TYPE */
        const voucherType = 
                note.type ===
                DebitCreditNoteType.DEBIT_NOTE
                    ? VoucherType.DEBIT_NOTE
                    : VoucherType.CREDIT_NOTE;

        const narration = 
            [
                note.sourceType,
                note.type,
                note.noteNo,
                `Invoice:${invoiceNo}`,
                note.agency?.name || "PARTY NOT RECORDED",
                note.narration
            ]
            .filter(Boolean)
            .join(" | ");

        
        /** ACCOUNTING DIRECTION 
            _____________________ 
            * SALE DEBIT NOTE
            * Dr Customer
            * Cr Adjustment
            *
            * SALE CREDIT NOTE
            * Dr Adjustment
            * Cr Customer
            *
            * PURCHASE DEBIT NOTE
            * Dr Vendor
            * Cr Adjustment
            *
            * PURCHASE CREDIT NOTE
            * Dr Adjustment
            * Cr Vendor
        */

        const defaultParticularEntryType = note.accountingEntryType || (
            note.type === DebitCreditNoteType.DEBIT_NOTE
                ? EntryType.CREDIT
                : EntryType.DEBIT
        );

        /**
         * Each user particular becomes its own
         * ledger entry against the adjustment ledger.
         */
        const particularEntries =
            note.particulars.map(
                particular => ({
                    ledgerId: noteLedger.id,
                    
                    entryType: particular.entryType || defaultParticularEntryType,

                    amount: Number(particular.amount),

                    branchId: note.branchId,

                    narration: 
                        `Invoice:${invoiceNo} | ${particular.description}`
                })
            );

        const debitTotal = particularEntries
            .filter(entry => entry.entryType === EntryType.DEBIT)
            .reduce((sum, entry) => sum + entry.amount, 0);
        const creditTotal = particularEntries
            .filter(entry => entry.entryType === EntryType.CREDIT)
            .reduce((sum, entry) => sum + entry.amount, 0);
        const partyAmount = Math.abs(debitTotal - creditTotal);
        const partyEntryType = debitTotal > creditTotal
            ? EntryType.CREDIT
            : EntryType.DEBIT;


        return this.createVoucher({
            voucherType,
            sourceId: note.id,
            branchId: note.branchId,
            voucherDate: note.noteDate,
            narration,
            entries: 
                [
                    ...(partyAmount > 0 ? [{
                        ledgerId: partyLedger.id,
                        entryType: partyEntryType,
                        amount: partyAmount,
                        branchId: note.branchId,
                        narration: 
                            `${note.type} ${note.noteNo} | Invoice:${invoiceNo}`
                    }] : []),
                    ...particularEntries
                ]
        }, tx);
    }

    static async postTransactionApproval(tx: Prisma.TransactionClient, transactionId: string) {
        const transaction = await tx.transaction.findUnique({
            where: {
                id: transactionId
            },
            include: {
                agency: true,
                thirdPartyAgency: true,
                branch: true,
                bankAccount: true,
                debitCreditNote: {
                    include: {
                        purchase: true,
                        particulars: true
                    }
                },

                allocations: {
                    include: {
                        sale: {
                            select: {
                                id: true,
                                invoiceNo: true,
                                grandTotal: true
                            }
                        },

                        purchase: {
                            select: {
                                id: true,
                                invoiceNo: true,
                                grandTotal: true
                            }
                        }
                    }
                }
            }
        });

        if (!transaction) {
            throw new ApiError("Transaction not found for accounting posting", 404);
        }

        const allocationNarration =
        transaction.allocations
            .map(a => {

                if (a.sale) {
                    return `SALE-INVOICE:#${a.sale.invoiceNo}`;
                }

                if (a.purchase) {
                    return `PURCHASE-INVOICE:#${a.purchase.invoiceNo}`;
                }

                return "";
            })
            .filter(Boolean)
            .join(",");

        const amount = Number(transaction.amount);
        const paymentLedger = await this.getPaymentLedger(
            tx,
            transaction.branchId,
            transaction.paymentThrough,
            transaction.bankAccount
        );
        
        const narration =
        [
            `TXN:${transaction.transactionNo}`,
            transaction.agency?.name,
            allocationNarration
        ]
        .filter(Boolean)
        .join(" | ");

        if (transaction.debitCreditNote) {
            const note = transaction.debitCreditNote;
            const importedPath = normalizeImportedTransactionPath(transaction.type);
            const importedType = normalizeImportedTransactionType(
                importedPath.split(" / ").pop() || transaction.type
            );

            if (!importedType) {
                throw new ApiError("Imported purchase-note Transaction Type is required", 400);
            }

            if (
                note.sourceType !== DebitCreditNoteSourceType.PURCHASE ||
                !note.purchase ||
                note.purchaseId !== transaction.purchaseId ||
                note.agencyId !== transaction.agencyId
            ) {
                throw new ApiError("Invalid imported purchase-note transaction", 400);
            }

            const [vendorLedger, purchaseTypeLedger] = await Promise.all([
                this.getOrCreateVendorLedger(
                    tx,
                    transaction.branchId,
                    transaction.agencyId!
                ),
                this.getOrCreateImportedPurchaseTypeLedger(
                    tx,
                    transaction.branchId,
                    importedType,
                    importedPath
                )
            ]);
            const isDebitNote = note.type === DebitCreditNoteType.DEBIT_NOTE;
            const posting = importedPurchaseNotePosting(note.type);

            if (transaction.direction !== posting.direction) {
                throw new ApiError("Imported purchase-note direction is invalid", 400);
            }

            const noteLabel = isDebitNote
                ? "INWARD DEBIT NOTE"
                : "INWARD CREDIT NOTE";

            return this.createVoucher({
                voucherType: isDebitNote
                    ? VoucherType.DEBIT_NOTE
                    : VoucherType.CREDIT_NOTE,
                sourceId: transaction.id,
                branchId: transaction.branchId,
                voucherDate: note.noteDate || transaction.transactionDate,
                narration: [
                    noteLabel,
                    note.noteNo,
                    `TYPE:${importedType}`,
                    `PURCHASE-INVOICE:#${note.purchase.invoiceNo}`,
                    transaction.agency?.name,
                    `TXN:${transaction.transactionNo}`
                ].filter(Boolean).join(" | "),
                entries: isDebitNote
                    ? [
                        {
                            ledgerId: vendorLedger.id,
                            entryType: posting.noteVendorEntryType,
                            amount,
                            branchId: transaction.branchId,
                            narration: `${noteLabel} ${note.noteNo}`
                        },
                        {
                            ledgerId: purchaseTypeLedger.id,
                            entryType: posting.purchaseEntryType,
                            amount,
                            branchId: transaction.branchId,
                            narration: `${noteLabel} value`
                        },
                        {
                            ledgerId: paymentLedger.id,
                            entryType: posting.bankEntryType,
                            amount,
                            branchId: transaction.branchId,
                            narration: `Vendor refund ${transaction.transactionNo}`
                        },
                        {
                            ledgerId: vendorLedger.id,
                            entryType: posting.settlementVendorEntryType,
                            amount,
                            branchId: transaction.branchId,
                            narration: `Refund settlement ${transaction.transactionNo}`
                        }
                    ]
                    : [
                        {
                            ledgerId: purchaseTypeLedger.id,
                            entryType: posting.purchaseEntryType,
                            amount,
                            branchId: transaction.branchId,
                            narration: `${noteLabel} value`
                        },
                        {
                            ledgerId: vendorLedger.id,
                            entryType: posting.noteVendorEntryType,
                            amount,
                            branchId: transaction.branchId,
                            narration: `${noteLabel} ${note.noteNo}`
                        },
                        {
                            ledgerId: vendorLedger.id,
                            entryType: posting.settlementVendorEntryType,
                            amount,
                            branchId: transaction.branchId,
                            narration: `Credit-note settlement ${transaction.transactionNo}`
                        },
                        {
                            ledgerId: paymentLedger.id,
                            entryType: posting.bankEntryType,
                            amount,
                            branchId: transaction.branchId,
                            narration: `Payment ${transaction.transactionNo}`
                        }
                    ]
            }, tx);
        }
        
        
        
        if (
            transaction.settlementType === SettlementType.LUMPSUM &&
            transaction.thirdPartyAgencyId
        ) {

            if (transaction.direction === TransactionDirection.OUTWARD) {

                const vendorLedger =
                    await this.getOrCreateVendorLedger(
                        tx,
                        transaction.branchId,
                        transaction.agencyId!
                    );

                const thirdPartyCustomerLedger =
                    await this.getOrCreateCustomerLedger(
                        tx,
                        transaction.branchId,
                        transaction.thirdPartyAgencyId
                    );

                return this.createVoucher({
                    voucherType: VoucherType.CONTRA,
                    sourceId: transaction.id,
                    branchId: transaction.branchId,
                    voucherDate: transaction.transactionDate || transaction.updatedAt || new Date(),

                    narration:
                        `CONTRA | ${narration} | Third Party Vendor Settlement`,

                    entries: [

                        {
                            ledgerId: vendorLedger.id,
                            entryType: EntryType.DEBIT,
                            amount,
                            branchId: transaction.branchId,
                            narration:
                                allocationNarration ||
                                "Vendor Settlement"
                        },

                        {
                            ledgerId: thirdPartyCustomerLedger.id,
                            entryType: EntryType.CREDIT,
                            amount,
                            branchId: transaction.branchId,
                            narration:
                                "Third Party Customer"
                        }

                    ]
                }, tx);
            }

            // INWARD

            const customerLedger =
                await this.getOrCreateCustomerLedger(
                    tx,
                    transaction.branchId,
                    transaction.agencyId!
                );

            const thirdPartyVendorLedger =
                await this.getOrCreateVendorLedger(
                    tx,
                    transaction.branchId,
                    transaction.thirdPartyAgencyId
                );

            return this.createVoucher({

                voucherType: VoucherType.CONTRA,

                sourceId: transaction.id,

                branchId: transaction.branchId,

                voucherDate: transaction.transactionDate || transaction.updatedAt || new Date(),

                narration:
                    `CONTRA | ${narration} | Third Party Customer Settlement`,

                entries: [

                    {
                        ledgerId: thirdPartyVendorLedger.id,
                        entryType: EntryType.DEBIT,
                        amount,
                        branchId: transaction.branchId,
                        narration:
                            "Third Party Vendor"
                    },

                    {
                        ledgerId: customerLedger.id,
                        entryType: EntryType.CREDIT,
                        amount,
                        branchId: transaction.branchId,
                        narration:
                            allocationNarration ||
                            "Customer Settlement"
                    }

                ]
            }, tx);
        }

        if (transaction.suspenseAccount || !transaction.agencyId) {
            const suspenseLedger = await this.getSuspenseLedger(tx, transaction.branchId);

            return this.createVoucher({
                voucherType: transaction.direction === TransactionDirection.INWARD
                    ? VoucherType.RECEIPT
                    : transaction.paymentThrough === PaymentType.CASH
                        ? VoucherType.CASH_PAYMENT
                        : VoucherType.BANK_PAYMENT,
                sourceId: transaction.id,
                branchId: transaction.branchId,
                voucherDate: transaction.transactionDate || transaction.updatedAt || new Date(),
                narration:
                `${
                    transaction.direction === TransactionDirection.INWARD
                        ? "RECEIPT"
                        : "PAYMENT"
                } | ${narration}`,
                entries: transaction.direction === TransactionDirection.INWARD
                    ? [
                        { ledgerId: paymentLedger.id, entryType: EntryType.DEBIT, amount, branchId: transaction.branchId, narration: `Receipt ${transaction.transactionNo}` },
                        { ledgerId: suspenseLedger.id, entryType: EntryType.CREDIT, amount, branchId: transaction.branchId, narration: `Suspense adjustment` }
                    ]
                    : [
                        { ledgerId: suspenseLedger.id, entryType: EntryType.DEBIT, amount, branchId: transaction.branchId, narration: `Suspense adjustment` },
                        { ledgerId: paymentLedger.id, entryType: EntryType.CREDIT, amount, branchId: transaction.branchId, narration: `Payment ${transaction.transactionNo}` }
                    ]
            }, tx);
        }

        if (transaction.paymentType === TransactionPaymentType.THIRD_PARTY && transaction.thirdPartyAgencyId) {
            if (transaction.direction === TransactionDirection.INWARD) {
                const [thirdPartyVendorLedger, customerLedger] = await Promise.all([
                    this.getOrCreateVendorLedger(tx, transaction.branchId, transaction.thirdPartyAgencyId),
                    this.getOrCreateCustomerLedger(tx, transaction.branchId, transaction.agencyId)
                ]);

                return this.createVoucher({
                    voucherType: VoucherType.CONTRA,
                    sourceId: transaction.id,
                    branchId: transaction.branchId,
                    voucherDate: transaction.transactionDate || transaction.updatedAt || new Date(),
                    narration: `CONTRA | ${narration} | THIRD PARTY INWARD`,
                    entries: [
                        { ledgerId: thirdPartyVendorLedger.id, entryType: EntryType.DEBIT, amount, branchId: transaction.branchId, narration: `Third party Vendor adjustment` },
                        { ledgerId: customerLedger.id, entryType: EntryType.CREDIT, amount, branchId: transaction.branchId, narration: allocationNarration || `Third party Customer adjustment` }
                    ]
                }, tx);
            }

            const [vendorLedger, thirdPartyCustomerLedger] = await Promise.all([
                this.getOrCreateVendorLedger(tx, transaction.branchId, transaction.agencyId),
                this.getOrCreateCustomerLedger(tx, transaction.branchId, transaction.thirdPartyAgencyId)
            ]);

            return this.createVoucher({
                voucherType: VoucherType.CONTRA,
                sourceId: transaction.id,
                branchId: transaction.branchId,
                voucherDate: transaction.transactionDate || transaction.updatedAt || new Date(),
                narration: `CONTRA | ${narration} | THIRD PARTY OUTWARD`,
                entries: [
                    { ledgerId: vendorLedger.id, entryType: EntryType.DEBIT, amount, branchId: transaction.branchId, narration: allocationNarration || `Vendor Settlement` },
                    { ledgerId: thirdPartyCustomerLedger.id, entryType: EntryType.CREDIT, amount, branchId: transaction.branchId, narration: `Third party Customer adjustment` }
                ]
            }, tx);
        }

        if (transaction.direction === TransactionDirection.INWARD) {
            const customerLedger = await this.getOrCreateCustomerLedger(tx, transaction.branchId, transaction.agencyId);

            return this.createVoucher({
                voucherType: VoucherType.RECEIPT,
                sourceId: transaction.id,
                branchId: transaction.branchId,
                voucherDate: transaction.transactionDate || transaction.updatedAt || new Date(),
                narration: `RECEIPT | ${narration}`,
                entries: [
                    { ledgerId: paymentLedger.id, entryType: EntryType.DEBIT, amount, branchId: transaction.branchId, narration: `Receipt ${transaction.transactionNo}` },
                    { ledgerId: customerLedger.id, entryType: EntryType.CREDIT, amount, branchId: transaction.branchId, narration: allocationNarration || `Settlement against Customer` }
                ]
            }, tx);
        }

        const vendorLedger = await this.getOrCreateVendorLedger(tx, transaction.branchId, transaction.agencyId);

        return this.createVoucher({
            voucherType: transaction.paymentThrough === PaymentType.CASH
                ? VoucherType.CASH_PAYMENT
                : VoucherType.BANK_PAYMENT,
            sourceId: transaction.id,
            branchId: transaction.branchId,
            voucherDate: transaction.transactionDate || transaction.updatedAt || new Date(),
            narration: `PAYMENT | ${narration}`,
            entries: [
                { ledgerId: vendorLedger.id, entryType: EntryType.DEBIT, amount, branchId: transaction.branchId, narration: allocationNarration || `Settlement against Vendor` },
                { ledgerId: paymentLedger.id, entryType: EntryType.CREDIT, amount, branchId: transaction.branchId, narration: `Payment ${transaction.transactionNo}` }
            ]
        }, tx);
    }


    static async getGSTLedger(
        actor: any,
        query?: {
            branchId?: string;
            startDate?: string;
            endDate?: string;
            export?: boolean;
        }
    ) {

        if (!actor?.id) {
            throw new ApiError(
                "Unauthorized",
                401
            );
        }

        const branchId = resolveRequestedBranchId(actor, query?.branchId);

        const startDate =
            query?.startDate
                ? parseDate(
                    query.startDate,
                    "startDate"
                )
                : undefined;

        const endDate =
            query?.endDate
                ? parseDate(
                    query.endDate,
                    "endDate"
                )
                : new Date();

        if (startDate) {
            startDate.setHours(
                0,
                0,
                0,
                0
            );
        }

        if (endDate) {
            endDate.setHours(
                23,
                59,
                59,
                999
            );
        }

        const purchases =
            await prisma.purchase.findMany({

                where: {

                    status: "APPROVED",

                    ...(branchId && {
                        branchId
                    }),

                    ...(startDate || endDate
                        ? {
                            createdAt: {
                                ...(startDate && {
                                    gte: startDate
                                }),
                                ...(endDate && {
                                    lte: endDate
                                })
                            }
                        }
                        : {})
                },

                include: {
                    agency: true
                },

                orderBy: {
                    createdAt: "asc"
                }
            });

        const sales =
            await prisma.sale.findMany({

                where: {

                    status: "APPROVED",

                    ...(branchId && {
                        branchId
                    }),

                    ...(startDate || endDate
                        ? {
                            createdAt: {
                                ...(startDate && {
                                    gte: startDate
                                }),
                                ...(endDate && {
                                    lte: endDate
                                })
                            }
                        }
                        : {})
                },

                include: {
                    agency: true
                },

                orderBy: {
                    createdAt: "asc"
                }
            });

        const inputGSTEntries =
            purchases.map(p => {

                const taxable =
                    Number(p.subtotalAmount);

                const gst =
                    Number(p.totalGSTAmount);

                const isInterState =
                    false;

                return {

                    date:
                        formatISTDate(
                            p.createdAt
                        ),

                    particulars:
                        `Purchase from ${p.agency.name}`,

                    voucherNo:
                        p.invoiceNo,

                    taxableValue:
                        taxable,

                    cgst:
                        isInterState
                            ? 0
                            : gst / 2,

                    sgst:
                        isInterState
                            ? 0
                            : gst / 2,

                    igst:
                        isInterState
                            ? gst
                            : 0,

                    totalGST:
                        gst
                };
            });

        const outputGSTEntries =
            sales.map(s => {

                const taxable =
                    Number(s.subTotalAmount);

                const cgst =
                    Number(
                        s.totalCGSTAmount
                    );

                const sgst =
                    Number(
                        s.totalSGSTAmount
                    );

                const igst =
                    Number(
                        s.totalIGSTAmount
                    );

                return {

                    date:
                        formatISTDate(
                            s.createdAt
                        ),

                    particulars:
                        `Sales to ${s.agency.name}`,

                    voucherNo:
                        s.invoiceNo,

                    taxableValue:
                        taxable,

                    cgst,

                    sgst,

                    igst,

                    totalGST:
                        cgst +
                        sgst +
                        igst
                };
            });

        const totalInputGST = {

            taxableValue:
                inputGSTEntries.reduce(
                    (s, x) =>
                        s + x.taxableValue,
                    0
                ),

            cgst:
                inputGSTEntries.reduce(
                    (s, x) =>
                        s + x.cgst,
                    0
                ),

            sgst:
                inputGSTEntries.reduce(
                    (s, x) =>
                        s + x.sgst,
                    0
                ),

            igst:
                inputGSTEntries.reduce(
                    (s, x) =>
                        s + x.igst,
                    0
                ),

            totalGST:
                inputGSTEntries.reduce(
                    (s, x) =>
                        s + x.totalGST,
                    0
                )
        };

        const totalOutputGST = {

            taxableValue:
                outputGSTEntries.reduce(
                    (s, x) =>
                        s + x.taxableValue,
                    0
                ),

            cgst:
                outputGSTEntries.reduce(
                    (s, x) =>
                        s + x.cgst,
                    0
                ),

            sgst:
                outputGSTEntries.reduce(
                    (s, x) =>
                        s + x.sgst,
                    0
                ),

            igst:
                outputGSTEntries.reduce(
                    (s, x) =>
                        s + x.igst,
                    0
                ),

            totalGST:
                outputGSTEntries.reduce(
                    (s, x) =>
                        s + x.totalGST,
                    0
                )
        };

        return {

            company: {
                name:
                    "ASHTAVINAYAKA"
            },

            period: {
                startDate,
                endDate
            },

            inputGSTLedger: {
                entries:
                    inputGSTEntries,

                totals:
                    totalInputGST
            },

            outputGSTLedger: {
                entries:
                    outputGSTEntries,

                totals:
                    totalOutputGST
            },

            liabilitySummary: {

                cgst: {
                    output:
                        totalOutputGST.cgst,

                    input:
                        totalInputGST.cgst,

                    payable:
                        totalOutputGST.cgst -
                        totalInputGST.cgst
                },

                sgst: {
                    output:
                        totalOutputGST.sgst,

                    input:
                        totalInputGST.sgst,

                    payable:
                        totalOutputGST.sgst -
                        totalInputGST.sgst
                },

                igst: {
                    output:
                        totalOutputGST.igst,

                    input:
                        totalInputGST.igst,

                    payable:
                        totalOutputGST.igst -
                        totalInputGST.igst
                },

                total: {

                    output:
                        totalOutputGST.totalGST,

                    input:
                        totalInputGST.totalGST,

                    payable:
                        totalOutputGST.totalGST -
                        totalInputGST.totalGST
                }
            }
        };
    }
}
