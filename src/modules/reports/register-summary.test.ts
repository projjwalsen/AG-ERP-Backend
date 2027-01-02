import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Decimal } from "@prisma/client/runtime/client";
import { prisma } from "../../config/db";
import { parseISTDateRange } from "../../core/utils/loc.utils";
import { PurchaseService } from "../purchase/purchase.service";
import { SalesService } from "../sales/sales.service";
import { KPIService } from "../dashboard/kpi.service";
import { ReportingService } from "./reporting.service";

const admin = { id: "admin", branchAccessType: "ALL" };
const branchUser = { id: "user", branchAccessType: "SELECTED", branchId: "a" };
const invoice = (id: string, date: string | null, subtotal: number, gst: number, grandTotal: number, extra = {}) => ({
    id, invoiceNo: id, branchId: "a", status: "APPROVED", voucherType: "PURCHASE", path: "Purchase Accounts/GST",
    invoiceDate: date ? new Date(date) : null,
    createdAt: new Date("2026-12-31T12:00:00Z"),
    subtotalAmount: subtotal, subTotalAmount: subtotal, totalGSTAmount: gst,
    totalCGSTAmount: gst / 2, totalSGSTAmount: gst / 2, totalIGSTAmount: 0,
    grandTotal, roundOffAmount: 0, tcsAmount: 0, tdsAmount: null, items: [],
    agency: { name: "Vendor" }, ...extra
});
const fixtures = [
    invoice("FIRST", "2025-04-29T18:30:00.000Z", 100, 18, 118),
    invoice("LAST", "2025-04-30T18:29:59.999Z", 200, 36, 237, { tcsAmount: 1, voucherType: "RCM_PURCHASE", path: "Purchase Accounts/RCM" }),
    invoice("NEXT-DAY", "2025-04-30T18:30:00.000Z", 900, 162, 1062),
    invoice("PREVIOUS-DAY", "2025-04-29T18:29:59.999Z", 800, 144, 944),
    invoice("PENDING", "2025-04-30T06:00:00Z", 500, 90, 590, { status: "PENDING" }),
    invoice("REJECTED", "2025-04-30T06:00:00Z", 600, 108, 708, { status: "REJECTED" }),
    invoice("BRANCH-B", "2025-04-30T06:00:00Z", 400, 72, 472, { branchId: "b" }),
    invoice("FUTURE", "2100-04-30T06:00:00Z", 700, 126, 826)
];

function stub(t: TestContext, target: any, method: string, implementation: (...args: any[]) => any) {
    const original = target[method];
    const mock = t.mock.fn(implementation);
    target[method] = mock;
    t.after(() => { target[method] = original; });
    return mock;
}

/** Small in-memory query adapter: no live database or client data is used. */
function matches(row: any, where: any): boolean {
    if (where.branchId && row.branchId !== where.branchId) return false;
    if (where.status && row.status !== where.status) return false;
    if (where.voucherType && row.voucherType !== where.voucherType) return false;
    if (where.path && !row.path.toLowerCase().includes(where.path.contains.toLowerCase())) return false;
    if (where.invoiceDate) {
        if (!row.invoiceDate) return false;
        if (where.invoiceDate.gte && row.invoiceDate < where.invoiceDate.gte) return false;
        if (where.invoiceDate.lte && row.invoiceDate > where.invoiceDate.lte) return false;
    }
    if (where.OR && !where.OR.some((clause: any) => {
        if (clause.invoiceNo) return row.invoiceNo.toLowerCase().includes(clause.invoiceNo.contains.toLowerCase());
        if (clause.agency) return row.agency.name.toLowerCase().includes(clause.agency.name.contains.toLowerCase());
        return clause.path && row.path.toLowerCase().includes(clause.path.contains.toLowerCase());
    })) return false;
    return true;
}

function mockDatabase(t: TestContext) {
    const calls: { kind: string; where: any }[] = [];
    for (const [kind, delegate] of [["purchase", prisma.purchase], ["sale", prisma.sale]] as const) {
        stub(t, delegate, "aggregate", (args: any) => {
            calls.push({ kind, where: args.where });
            const selected = fixtures.filter(row => matches(row, args.where));
            const sums = Object.fromEntries(Object.keys(args._sum).map(field => [
                field, selected.length
                    ? selected.reduce((sum, row) => sum.plus((row as any)[field] ?? 0), new Decimal(0))
                    : null
            ]));
            return Promise.resolve({ _count: { _all: selected.length }, _sum: sums });
        });
        stub(t, delegate, "findMany", (args: any) => {
            const selected = fixtures.filter(row => matches(row, args.where));
            return Promise.resolve(selected.slice(args.skip ?? 0, args.take == null ? undefined : (args.skip ?? 0) + args.take));
        });
    }
    stub(t, prisma.transaction, "aggregate", async () => ({ _sum: { amount: 0 } }));
    stub(t, prisma.transaction, "findMany", async () => []);
    stub(t, prisma.user, "count", async () => 0);
    stub(t, prisma.inventoryBatch, "findMany", async () => []);
    stub(t, ReportingService, "getDashboardOutstandingBalances", async () => ({ receivable: 0, payable: 0 }));
    stub(t, prisma.inventory, "findMany", async () => []);
    stub(t, prisma.branch, "findMany", async () => []);
    stub(t, prisma, "$queryRaw", async () => []);
    return calls;
}

const registers = [
    { kind: "purchase", dashboardKey: "purchases", list: PurchaseService.getAllPurchases.bind(PurchaseService) },
    { kind: "sale", dashboardKey: "sales", list: SalesService.getAllSales.bind(SalesService) }
];

for (const register of registers) {
    test(`${register.kind} cards and footer total all filtered invoices across pages and export`, async (t) => {
        const calls = mockDatabase(t);
        const filters = { branchId: "a", status: "APPROVED" as const, ...parseISTDateRange("2025-04-30", "2025-04-30") };
        let expected: unknown;
        for (const page of [1, 2]) {
            const result = await register.list(admin, { ...filters, page, limit: 1 });
            assert.equal(result.data.length, 1);
            assert.equal(result.summary.totalInvoices, 2);
            assert.equal(result.meta.total, 2);
            assert.equal(result.meta.totalPages, 2);
            assert.equal(result.summary.subtotalAmount, 300);
            assert.equal(result.summary.gstAmount, 54);
            assert.equal(result.summary.grandTotal, 355);
            assert.equal(result.summary.adjustmentAmount, 1);
            assert.equal(result.summary.tcsAmount, 1);
            if (expected) assert.deepEqual(result.summary, expected);
            expected = result.summary;
        }
        const exported = await register.list(admin, { ...filters, export: true, limit: 1 });
        assert.equal(exported.data.length, 2);
        assert.deepEqual(exported.summary, expected);
        for (const call of calls) assert.deepEqual(call.where, filtersToWhere(filters));
    });

    test(`${register.kind} Dashboard drill-down matches register grand total and breakdown`, async (t) => {
        const calls = mockDatabase(t);
        for (const input of [
            { actor: admin, query: { branchId: "a", startDate: "2025-04-30", endDate: "2025-04-30" } },
            { actor: admin, query: { startDate: "2025-04-30", endDate: "2025-04-30" } },
            { actor: branchUser, query: { startDate: "2025-04-30", endDate: "2025-04-30" } },
            { actor: admin, query: {} },
            { actor: admin, query: { startDate: "2025-05-01" } },
            { actor: admin, query: { endDate: "2025-04-30" } }
        ]) {
            const dashboard = await KPIService.getDashboardKPIs(input.actor, input.query);
            const filters = dashboard.registerFilters;
            const result = await register.list(input.actor, {
                branchId: filters.branchId ?? undefined, status: "APPROVED",
                ...parseISTDateRange(filters.fromDate ?? undefined, filters.toDate ?? undefined)
            });
            assert.deepEqual(result.summary, dashboard.registerSummaries[register.dashboardKey]);
            assert.equal(result.summary.grandTotal, dashboard.summary[register.dashboardKey]);
            assert.equal(filters.status, "APPROVED");
            assert.equal(filters.dateField, "invoiceDate");
            if (input.actor === branchUser) assert.equal(result.summary.grandTotal, 355);
        }
        for (const call of calls) assert.equal(call.where.createdAt, undefined);
    });

    test(`${register.kind} summary follows status/search filters and returns numeric zeros when empty`, async (t) => {
        mockDatabase(t);
        const range = parseISTDateRange("2025-04-30", "2025-04-30");
        const allStatuses = await register.list(admin, { branchId: "a", ...range });
        assert.equal(allStatuses.summary.totalInvoices, 4);
        assert.equal(allStatuses.summary.grandTotal, 1653);
        const searched = await register.list(admin, { branchId: "a", status: "APPROVED", search: "FIRST", ...range });
        assert.equal(searched.summary.totalInvoices, 1);
        assert.equal(searched.summary.grandTotal, 118);
        const empty = await register.list(admin, { ...parseISTDateRange("2030-01-01", "2030-01-01") });
        assert.equal(empty.meta.total, 0);
        for (const value of Object.values(empty.summary)) assert.equal(value, 0);
    });
}

function filtersToWhere(filters: any) {
    return { branchId: filters.branchId, status: filters.status, invoiceDate: { gte: filters.fromDate, lte: filters.toDate } };
}

test("Purchase summary includes voucher type and path filters", async (t) => {
    mockDatabase(t);
    const result = await PurchaseService.getAllPurchases(admin, {
        status: "APPROVED", voucherType: "RCM_PURCHASE", path: "RCM",
        ...parseISTDateRange("2025-04-30", "2025-04-30")
    });
    assert.equal(result.summary.totalInvoices, 1);
    assert.equal(result.summary.grandTotal, 237);
});

test("Dashboard rejects invalid and reversed dates before querying the database", async (t) => {
    const calls = mockDatabase(t);
    await assert.rejects(KPIService.getDashboardKPIs(admin, { startDate: "2025-04-31" }), /Invalid/);
    await assert.rejects(KPIService.getDashboardKPIs(admin, { startDate: "2025-05-01", endDate: "2025-04-30" }), /cannot be after/);
    await assert.rejects(KPIService.getDashboardKPIs({ id: "user", branchAccessType: "SELECTED" }), /No branch is assigned/);
    assert.equal(calls.length, 0);
});
