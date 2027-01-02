import { AsyncLocalStorage } from "async_hooks";

/**
 * Branch restriction for users who have access to selected branches.
 *
 * The auth middleware opens a scope for the request. While it is open, every
 * top-level Prisma read is limited to those branches (see config/db.ts), so a
 * service that forgets a branch filter still cannot return another branch's
 * rows. Not covered: raw SQL and nested includes, which must filter themselves.
 *
 * Writes keep unscoped reads: voucher numbering, duplicate checks and cached
 * balances have to see every row. Writes are checked in middleware/branchAccess.
 */
type Scope = { branchIds: string[]; limitReads: boolean };

const storage = new AsyncLocalStorage<Scope | null>();

export const runInBranchScope = <T>(scope: Scope, fn: () => T): T => storage.run(scope, fn);

export const runWithoutBranchScope = <T>(fn: () => T): T => storage.run(null, fn);

/** Assigned branch ids for the current restricted user, or an empty list for all-branch users. */
export const restrictedBranchIds = () => storage.getStore()?.branchIds ?? [];

/** Single restricted branch, or undefined when the user can see more than one branch. */
export const restrictedBranchId = () => {
    const ids = restrictedBranchIds();
    return ids.length === 1 ? ids[0] : undefined;
};

export const restrictedBranchWhere = () => {
    const ids = restrictedBranchIds();
    if (!ids.length) return {};
    return ids.length === 1 ? { id: ids[0] } : { id: { in: ids } };
};

type Where = Record<string, unknown>;

const idIn = (branchIds: string[]) =>
    branchIds.length === 1 ? branchIds[0] : { in: branchIds };

const own = (branchIds: string[]): Where => ({ branchId: idIn(branchIds) });
const assigned = (branchIds: string[]): Where => ({
    branches: { some: { branchId: idIn(branchIds), isActive: true } },
});
const through = (relation: string) => (branchIds: string[]): Where => ({
    [relation]: { branchId: idIn(branchIds) },
});

/** Ledgers without a branch are shared accounts, unless they belong to another branch's agency. */
export const visibleLedgerWhere = (branchIds: string | string[]) => {
    const ids = Array.isArray(branchIds) ? branchIds : [branchIds];
    return {
        OR: [
            { branchId: idIn(ids) },
            { branchId: null, agencyId: null },
            { branchId: null, agency: { branches: { some: { branchId: idIn(ids), isActive: true } } } },
        ],
    };
};

export const branchRules: Record<string, (branchIds: string[]) => Where> = {
    Branch: (branchIds) => ({ id: idIn(branchIds) }),
    User: (branchIds) => ({
        OR: [
            { branchId: idIn(branchIds) },
            { assignedBranches: { some: { branchId: idIn(branchIds) } } },
        ],
    }),
    UserBranch: own,
    Product: assigned,
    Agency: assigned,
    ProductBranch: own,
    AgencyBranch: own,
    AgencyAddress: (branchIds) => ({ agency: assigned(branchIds) }),
    AgencyOutstanding: own,
    BankAccount: own,
    Inventory: own,
    InventoryBatch: own,
    ProductLedger: (branchIds) => ({ product: assigned(branchIds) }),
    ProductLedgerEntry: own,
    ProductRecipe: (branchIds) => ({ outputProduct: assigned(branchIds) }),
    ProductManufacture: own,
    ProductManufactureConsumption: through("manufacture"),
    Distillation: own,
    DistillationInput: through("distillation"),
    DistillationWastage: through("distillation"),
    DistillationOverhead: through("distillation"),
    Purchase: own,
    PurchaseItem: through("purchase"),
    PurchaseTransport: through("purchase"),
    PurchaseOrder: own,
    PurchaseOrderItem: through("purchaseOrder"),
    Sale: own,
    SalesItem: through("sale"),
    SaleTransport: through("sale"),
    SalesOrder: own,
    SalesOrderItem: through("salesOrder"),
    Transaction: own,
    TransactionAllocation: through("transaction"),
    DebitCreditNote: own,
    DebitCreditNoteParticular: through("note"),
    Journal: own,
    Voucher: own,
    Ledger: visibleLedgerWhere,
    LedgerEntry: own,
    AccessLog: own,
};

const READS = new Set([
    "findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow",
    "findMany", "count", "aggregate", "groupBy",
]);

/** Adds the branch condition to a read. Leaves the query untouched outside a scope. */
export function scopeReadArgs(model: string, operation: string, args: any) {
    const scope = storage.getStore();
    if (!scope?.limitReads || !READS.has(operation) || !scope.branchIds.length) return args;
    const rule = branchRules[model];
    if (!rule) return args;

    const where = args?.where ?? {};
    const and = where.AND === undefined ? [] : Array.isArray(where.AND) ? where.AND : [where.AND];
    // Keep the caller's keys at the top level: findUnique needs its unique field there.
    return { ...args, where: { ...where, AND: [...and, rule(scope.branchIds)] } };
}
