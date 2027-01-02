import assert from "node:assert/strict";
import test from "node:test";
import { resolveBranchFilter } from "./branch-filter";
import { prisma } from "../../config/db";
import { RBACService } from "../../modules/rbac/rbac.service";
import { PurchaseService } from "../../modules/purchase/purchase.service";
import { SalesService } from "../../modules/sales/sales.service";
import { PurchaseOrderService } from "../../modules/PurchOrder/po.service";
import { SalesOrderService } from "../../modules/SalesOrder/so.service";
import { DebitCreditNoteService } from "../../modules/debitCreditNote/debitCreditNote.service";
import { JournalService } from "../../modules/journal/journal.service";
import { ADVANCE_ENTRIES, TransactionService } from "../../modules/transaction/transac.service";
import { BranchService } from "../../modules/branch/branch.service";

const admin = { id: "admin", branchAccessType: "ALL" };
const branchUser = { id: "user", branchAccessType: "SELECTED", branchId: "branch-a" };
const multiUser = { id: "multi", branchAccessType: "SELECTED", branchId: "branch-a", branchIds: ["branch-a", "branch-b"] };

test("all branches is omission; individual branches use their real IDs", () => {
    assert.equal(resolveBranchFilter(admin), undefined);
    assert.equal(resolveBranchFilter(admin, ""), undefined);
    assert.equal(resolveBranchFilter(admin, " branch-b "), "branch-b");
    assert.equal(resolveBranchFilter(branchUser), "branch-a");
    assert.throws(() => resolveBranchFilter(branchUser, "branch-b"), /do not have access/);
    assert.equal(resolveBranchFilter(multiUser), undefined);
    assert.equal(resolveBranchFilter(multiUser, "branch-b"), "branch-b");
    assert.throws(() => resolveBranchFilter(multiUser, "branch-c"), /do not have access/);
    assert.throws(() => resolveBranchFilter({ id: "user", branchAccessType: "SELECTED" }), /No branch is assigned/);
    assert.throws(() => resolveBranchFilter(null), /Unauthorized/);
    assert.throws(() => resolveBranchFilter(admin, [] as any), /single branch ID/);
});

const lists = [
    { name: "Purchase", model: prisma.purchase, list: PurchaseService.getAllPurchases.bind(PurchaseService) },
    { name: "Sale", model: prisma.sale, list: SalesService.getAllSales.bind(SalesService) },
    { name: "PO", model: prisma.purchaseOrder, list: PurchaseOrderService.listPurchaseOrders.bind(PurchaseOrderService) },
    { name: "SO", model: prisma.salesOrder, list: SalesOrderService.listSalesOrders.bind(SalesOrderService) },
    { name: "DR/CR", model: prisma.debitCreditNote, list: DebitCreditNoteService.listNotes.bind(DebitCreditNoteService) },
    { name: "Journal", model: prisma.journal, list: JournalService.listJournals.bind(JournalService) },
    { name: "Transactions", model: prisma.transaction, list: TransactionService.getAllTransactions.bind(TransactionService) }
];

for (const { name, model, list } of lists) {
    test(`${name} list and export scope both records and counts to the allowed branch`, async (t) => {
        t.mock.method(RBACService, "hasPermission", async () => true);
        // Prisma delegates expose methods through a proxy, not method descriptors.
        const delegate = model as any;
        const originalFindMany = delegate.findMany;
        const originalCount = delegate.count;
        const originalAggregate = delegate.aggregate;
        const originalTransaction = prisma.$transaction;
        const findMany = t.mock.fn(async (_args: any) => []);
        const count = t.mock.fn(async (_args: any) => 0);
        const aggregate = t.mock.fn(async (_args: any) => ({ _count: { _all: 0 }, _sum: {} }));
        delegate.findMany = findMany;
        delegate.count = count;
        delegate.aggregate = aggregate;
        (prisma as any).$transaction = async (queries: Promise<unknown>[]) => Promise.all(queries);
        t.after(() => {
            delegate.findMany = originalFindMany;
            delegate.count = originalCount;
            delegate.aggregate = originalAggregate;
            (prisma as any).$transaction = originalTransaction;
        });
        const cases = [
            { actor: admin, query: {}, branchId: undefined },
            { actor: admin, query: { branchId: "branch-b" }, branchId: "branch-b" },
            { actor: branchUser, query: {}, branchId: "branch-a" },
            { actor: multiUser, query: {}, branchId: { in: ["branch-a", "branch-b"] } },
            { actor: multiUser, query: { branchId: "branch-b" }, branchId: "branch-b" }
        ];
        for (const { actor, query, branchId } of cases) {
            for (const isExport of [false, true]) {
                await list(actor, { ...query, export: isExport });
                const findArgs = findMany.mock.calls[findMany.mock.calls.length - 1].arguments[0] as any;
                const countCalls = name === "Purchase" || name === "Sale" ? aggregate.mock.calls : count.mock.calls;
                const countArgs = countCalls[countCalls.length - 1].arguments[0] as any;
                assert.deepEqual(findArgs.where.branchId, branchId);
                assert.deepEqual(countArgs.where.branchId, branchId);
                if (isExport) assert.equal(findArgs.take, undefined);
            }
        }
        await assert.rejects(async () => list(branchUser, { branchId: "branch-b" }), /do not have access/);
        await assert.rejects(async () => list(multiUser, { branchId: "branch-c" }), /do not have access/);
    });
}

test("users without TRANSACTION:VIEW only list advance entries", () => {
    const where = TransactionService.listWhere({ ...branchUser, advancesOnly: true }, {});
    assert.deepEqual(where.AND, [ADVANCE_ENTRIES]);
    assert.equal(TransactionService.listWhere(branchUser, {}).AND, undefined);
});

test("branch dropdown selection uses the same access scope", async (t) => {
    const originalFindMany = prisma.branch.findMany;
    const findMany = t.mock.fn(async (_args: any) => []);
    (prisma.branch as any).findMany = findMany;
    t.after(() => { (prisma.branch as any).findMany = originalFindMany; });
    for (const [actor, id] of [[admin, undefined], [branchUser, "branch-a"], [multiUser, { in: ["branch-a", "branch-b"] }]] as const) {
        await BranchService.getActiveBranchesForSelection(actor);
        const args = findMany.mock.calls[findMany.mock.calls.length - 1].arguments[0] as any;
        assert.deepEqual(args.where.id, id);
        assert.equal(args.where.isActive, true);
    }
});
