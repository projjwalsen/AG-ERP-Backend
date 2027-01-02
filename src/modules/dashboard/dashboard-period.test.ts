import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Prisma } from "@prisma/client";
import { prisma } from "../../config/db";
import { resolveDashboardPeriod } from "./dashboard-period";
import { DASHBOARD_SECTIONS, KPIService } from "./kpi.service";
import { getDashboardKPIs } from "./kpi.controller";
import { ReportingService } from "../reports/reporting.service";

function dates(period: string, now: string) {
    const range = resolveDashboardPeriod({ period }, new Date(now));
    return [range.startDate, range.endDate];
}

test("financial year means previous completed Apr-Mar year, including the April boundary", () => {
    assert.deepEqual(dates("LAST_FINANCIAL_YEAR", "2026-12-31T10:00:00Z"), ["2025-04-01", "2026-03-31"]);
    assert.deepEqual(dates("LAST_FINANCIAL_YEAR", "2026-03-31T18:29:59Z"), ["2024-04-01", "2025-03-31"]);
    assert.deepEqual(dates("LAST_FINANCIAL_YEAR", "2026-03-31T18:30:00Z"), ["2025-04-01", "2026-03-31"]);
});

test("last quarter uses the completed quarter and rolls across years", () => {
    assert.deepEqual(dates("LAST_QUARTER", "2026-12-31T10:00:00Z"), ["2026-07-01", "2026-09-30"]);
    assert.deepEqual(dates("LAST_QUARTER", "2026-01-15T10:00:00Z"), ["2025-10-01", "2025-12-31"]);
    assert.deepEqual(dates("LAST_QUARTER", "2026-06-30T18:30:00Z"), ["2026-04-01", "2026-06-30"]);
});

test("last 3 months is a rolling IST date range and clamps short months", () => {
    assert.deepEqual(dates("LAST_3_MONTHS", "2026-12-31T10:00:00Z"), ["2026-09-30", "2026-12-31"]);
    assert.deepEqual(dates("LAST_3_MONTHS", "2026-06-30T18:29:59Z"), ["2026-03-30", "2026-06-30"]);
    assert.deepEqual(dates("LAST_3_MONTHS", "2024-05-31T10:00:00Z"), ["2024-02-29", "2024-05-31"]);
});

test("last month handles leap years and January", () => {
    assert.deepEqual(dates("LAST_MONTH", "2024-03-10T10:00:00Z"), ["2024-02-01", "2024-02-29"]);
    assert.deepEqual(dates("LAST_MONTH", "2025-03-10T10:00:00Z"), ["2025-02-01", "2025-02-28"]);
    assert.deepEqual(dates("LAST_MONTH", "2026-01-10T10:00:00Z"), ["2025-12-01", "2025-12-31"]);
});

test("Today resolves the IST calendar day and includes the entire day", () => {
    const period = resolveDashboardPeriod({ period: "TODAY" }, new Date("2026-12-31T18:30:00Z"));
    assert.equal(period.startDate, "2027-01-01");
    assert.equal(period.endDate, "2027-01-01");
    assert.equal(period.fromDate?.toISOString(), "2026-12-31T18:30:00.000Z");
    assert.equal(period.toDate?.toISOString(), "2027-01-01T18:29:59.999Z");
});

test("All is unbounded and explicit Custom requires two valid calendar dates", () => {
    assert.equal(resolveDashboardPeriod().period, "ALL");
    assert.equal(resolveDashboardPeriod({ period: "ALL" }).fromDate, undefined);
    const custom = resolveDashboardPeriod({ period: "CUSTOM", startDate: "2024-02-29", endDate: "2024-03-01" });
    assert.equal(custom.fromDate?.toISOString(), "2024-02-28T18:30:00.000Z");
    for (const query of [
        { period: "CUSTOM" }, { period: "CUSTOM", startDate: "2025-01-01" },
        { period: "CUSTOM", startDate: "2025-04-31", endDate: "2025-05-01" },
        { period: "CUSTOM", startDate: "2025-05-01", endDate: "2025-04-30" },
        { period: "CUSTOM", startDate: "2025-04-30T00:00:00Z", endDate: "2025-05-01" },
        { period: "ALL", startDate: "2025-01-01" }, { period: "TODAY", endDate: "2025-01-01" },
        { period: "unknown" }, { period: [] as any }
    ]) assert.throws(() => resolveDashboardPeriod(query));
    assert.equal(resolveDashboardPeriod({ startDate: "2025-01-01" }).toDate, undefined);
});

function database(t: TestContext, trendRows?: Record<string, unknown[]>) {
    const calls: Record<string, any[]> = {};
    const stub = (name: string, target: any, method: string, result: any) => {
        const original = target[method];
        target[method] = async (...args: any[]) => { (calls[name] ??= []).push(args); return typeof result === "function" ? result(...args) : result; };
        t.after(() => { target[method] = original; });
    };
    const totals = { _count: { _all: 1 }, _sum: { subtotalAmount: 100, subTotalAmount: 100, totalGSTAmount: 18, grandTotal: 118 } };
    stub("purchases", prisma.purchase, "aggregate", totals);
    stub("sales", prisma.sale, "aggregate", totals);
    stub("revenue", prisma.transaction, "aggregate", { _sum: { amount: 50 } });
    stub("recent", prisma.transaction, "findMany", []);
    stub("users", prisma.user, "count", 3);
    stub("batches", prisma.inventoryBatch, "findMany", [{ availableQtyKG: 10, purchasePrice: 2 }]);
    const outstanding = t.mock.method(ReportingService, "getDashboardOutstandingBalances", async (_actor: any, branchId?: string, startDate?: string, endDate?: string) => {
        (calls.outstanding ??= []).push([_actor, branchId, startDate, endDate]);
        return { receivable: 8.5, payable: 3.25 };
    });
    t.after(() => outstanding.mock.restore());
    stub("inventory", prisma.inventory, "findMany", []);
    stub("chart", prisma, "$queryRaw", trendRows ? (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = Prisma.sql(strings, ...values).sql;
        return sql.includes('FROM "Purchase"') ? trendRows.purchases ?? []
            : sql.includes('FROM "Sale"') ? trendRows.sales ?? [] : trendRows.revenue ?? [];
    } : []);
    const originalBranches = prisma.branch.findMany;
    (prisma.branch as any).findMany = async (args: any) => {
        (calls.branches ??= []).push([args]);
        return [{ id: "a", name: "A", code: "A" }, { id: "b", name: "B", code: "B" }].filter(row => !args.where.id || row.id === args.where.id);
    };
    t.after(() => { (prisma.branch as any).findMany = originalBranches; });
    return calls;
}

test("Dashboard applies period and branch consistently and identifies current snapshots", async (t) => {
    const calls = database(t);
    const result = await KPIService.getDashboardKPIs({ id: "admin", branchAccessType: "ALL" }, {
        period: "CUSTOM", branchId: "a", startDate: "2025-04-01", endDate: "2025-04-30"
    });
    const date = { gte: new Date("2025-03-31T18:30:00Z"), lte: new Date("2025-04-30T18:29:59.999Z") };
    for (const name of ["purchases", "sales"]) assert.deepEqual(calls[name][0][0].where, { branchId: "a", status: "APPROVED", invoiceDate: date });
    for (const name of ["revenue", "recent"]) assert.deepEqual(calls[name][0][0].where.transactionDate, date);
    assert.equal(result.summary.revenue, 50);
    assert.equal(calls.revenue[0][0].where.direction, "INWARD");
    assert.equal(calls.revenue[0][0].where.status, "APPROVED");
    assert.equal("paymentThrough" in calls.revenue[0][0].where, false);
    for (const name of ["revenue", "recent", "users", "batches", "inventory"]) assert.equal(calls[name][0][0].where.branchId, "a");
    for (const name of ["users", "batches", "inventory"]) assert.equal(calls[name][0][0].where.transactionDate, undefined);
    assert.deepEqual(result.summary.outstanding, { receivable: 8.5, payable: 3.25 });
    assert.equal(result.metricScopes.outstanding, "PERIOD");
    assert.equal(calls.outstanding[0][1], "a");
    assert.equal(calls.outstanding[0][2], "2025-04-01");
    assert.equal(calls.outstanding[0][3], "2025-04-30");
    const [strings, ...values] = calls.chart[0];
    const sql = Prisma.sql(strings, ...values);
    assert.match(sql.sql, /transactionDate/);
    assert.match(sql.sql, /Asia\/Kolkata/);
    assert.ok(sql.values.includes("a"));
    assert.deepEqual(sql.values.filter(value => value instanceof Date), [date.gte, date.lte]);
    assert.deepEqual(result.summary.outstanding, { receivable: 8.5, payable: 3.25 });
    assert.equal(result.summary.inventoryValues, 20);
    assert.equal(result.metricScopes.outstanding, "PERIOD");
    assert.equal(result.metricScopes.purchases, "PERIOD");
    assert.equal(result.filterOptions.branches.length, 2);
    assert.equal(result.branchMonthlyRevenue.length, 1);
    assert.equal(result.registerFilters.fromDate, "2025-04-01");
    assert.equal(result.filters.period, "CUSTOM");
});

test("presets return resolved drill-down dates and restricted users cannot expand branch access", async (t) => {
    const calls = database(t);
    const result = await KPIService.getDashboardKPIs({ id: "user", branchAccessType: "SELECTED", branchId: "b" }, {
        period: "LAST_MONTH"
    });
    const expected = resolveDashboardPeriod({ period: "LAST_MONTH" });
    assert.equal(result.filters.startDate, expected.startDate);
    assert.equal(result.filters.endDate, expected.endDate);
    assert.equal(result.registerFilters.fromDate, expected.startDate);
    assert.equal(result.registerFilters.toDate, expected.endDate);
    assert.equal(result.filterOptions.allowAllBranches, false);
    assert.deepEqual(result.filterOptions.branches.map(branch => branch.id), ["b"]);
    for (const name of ["revenue", "recent", "purchases", "sales", "users", "inventory", "batches"]) assert.equal(calls[name][0][0].where.branchId, "b");
    assert.equal(calls.outstanding[0][1], "b");
    await assert.rejects(KPIService.getDashboardKPIs({ id: "user", branchAccessType: "SELECTED", branchId: "b" }, { branchId: "a" }), /do not have access/);
});

test("users with several branches see all of them and nothing else", async (t) => {
    const calls = database(t);
    const actor = { id: "user", branchAccessType: "SELECTED", branchId: "a", branchIds: ["a", "b"] };
    const result = await KPIService.getDashboardKPIs(actor, { period: "ALL" });
    assert.equal(result.filterOptions.allowAllBranches, true);
    assert.equal(result.filters.branchId, null);
    for (const name of ["revenue", "recent", "purchases", "sales", "users", "inventory", "batches"]) {
        assert.deepEqual(calls[name][0][0].where.branchId, { in: ["a", "b"] });
    }
    assert.deepEqual(calls.branches[0][0].where.id, { in: ["a", "b"] });
    assert.equal(calls.chart.length, 3);
    for (const [strings, ...values] of calls.chart) {
        const query = Prisma.sql(strings, ...values);
        assert.match(query.sql, /"branchId" IN/);
        assert.deepEqual(query.values, ["a", "b"]);
    }
});

test("controller passes the period selection through to KPI calculation", async (t) => {
    const get = t.mock.method(KPIService, "getDashboardKPIs", async (_actor: any, query: any) => ({ period: query.period }) as any);
    let response: any;
    await getDashboardKPIs({ user: { id: "admin" }, query: { period: "TODAY" } } as any, {
        status: () => ({ json: (value: any) => { response = value; } })
    } as any, (error?: unknown) => { throw error; });
    assert.equal(get.mock.calls[0].arguments[1].period, "TODAY");
    assert.equal(response.data.period, "TODAY");
});


test("short custom periods return IST day trends and preserve monthly summaries", async (t) => {
    const calls = database(t, {
        purchases: [{ bucket: "2025-04-01", amount: "100.1" }, { bucket: "2025-06-30", amount: "17.9" }],
        sales: [{ bucket: "2025-04-01", amount: "80" }, { bucket: "2025-05-02", amount: "38" }],
        revenue: [{ branchId: "a", bucket: "2025-04-01", revenue: "20" }, { branchId: "b", bucket: "2025-04-01", revenue: "30" }]
    });
    const result = await KPIService.getDashboardKPIs({ id: "admin", branchAccessType: "ALL" }, {
        period: "CUSTOM", startDate: "2025-04-01", endDate: "2025-06-30"
    });
    assert.deepEqual(result.monthlyTrends.purchases, [{ month: "2025-04", amount: 100.1 }, { month: "2025-06", amount: 17.9 }]);
    assert.deepEqual(result.monthlyTrends.sales, [{ month: "2025-04", amount: 80 }, { month: "2025-05", amount: 38 }]);
    assert.deepEqual(result.monthlyTrends.revenue, [{ month: "2025-04", amount: 50 }]);
    assert.equal(result.trendGranularity, "DAY");
    assert.equal(result.dailyTrends.purchases.length, 91);
    assert.deepEqual(result.dailyTrends.purchases[0], { date: "2025-04-01", amount: 100.1 });
    assert.deepEqual(result.dailyTrends.purchases[result.dailyTrends.purchases.length - 1], { date: "2025-06-30", amount: 17.9 });
    assert.equal(result.dailyTrends.revenue.find(point => point.date === "2025-04-01")?.amount, 50);
    assert.equal(result.dailyTrends.revenue.find(point => point.date === "2025-04-02")?.amount, 0);
    for (const key of ["purchases", "sales", "revenue"] as const) {
        assert.ok(Math.abs(result.monthlyTrends[key].reduce((sum, point) => sum + point.amount, 0) - result.summary[key]) < 0.000001);
        assert.ok(Math.abs(result.dailyTrends[key].reduce((sum, point) => sum + point.amount, 0) - result.summary[key]) < 0.000001);
    }
    for (const args of calls.chart.slice(1)) {
        const query = Prisma.sql(args[0], ...args.slice(1));
        assert.match(query.sql, /SUM\("grandTotal"\)/);
        assert.match(query.sql, /invoiceDate/);
        assert.match(query.sql, /Asia\/Kolkata/);
        assert.match(query.sql, /status = 'APPROVED'/);
        assert.doesNotMatch(query.sql, /LIMIT|OFFSET/);
        assert.deepEqual(query.values.filter(value => value instanceof Date), [new Date("2025-03-31T18:30:00Z"), new Date("2025-06-30T18:29:59.999Z")]);
    }
});

test("invoice trend queries retain assigned branch scope and explicit empty series", async (t) => {
    const calls = database(t);
    const result = await KPIService.getDashboardKPIs({ id: "user", branchAccessType: "SELECTED", branchId: "b" }, {
        period: "ALL"
    });
    assert.deepEqual(result.monthlyTrends, { purchases: [], sales: [], revenue: [] });
    for (const args of calls.chart.slice(1)) {
        const query = Prisma.sql(args[0], ...args.slice(1));
        assert.ok(query.values.includes("b"));
        assert.equal(query.values.includes("a"), false);
        assert.equal(query.values.some(value => value instanceof Date), false);
    }
});

test("each section runs only its own queries and together they match the complete Dashboard", async (t) => {
    const calls = database(t, {
        purchases: [{ bucket: "2025-04-01", amount: "118" }],
        sales: [{ bucket: "2025-04-01", amount: "118" }],
        revenue: [{ branchId: "a", bucket: "2025-04-01", revenue: "50" }]
    });
    const actor = { id: "admin", branchAccessType: "ALL" };
    const query = { period: "CUSTOM", branchId: "a", startDate: "2025-04-01", endDate: "2025-04-30" };
    const { branchMonthlyRevenue, ...complete } = await KPIService.getDashboardKPIs(actor, query);
    assert.equal(branchMonthlyRevenue.length, 1);

    const expectedCalls: Record<string, string[]> = {
        filterOptions: ["branches"], revenue: ["chart", "revenue"], purchases: ["chart", "purchases"], sales: ["chart", "sales"],
        users: ["users"], inventoryValues: ["batches"], outstanding: ["outstanding"],
        stockDistribution: ["inventory"], recentTransactions: ["recent"]
    };
    const merged: any = {};
    for (const section of DASHBOARD_SECTIONS) {
        for (const name of Object.keys(calls)) delete calls[name];
        const part: any = await KPIService.getDashboardSection(actor, query, section);
        assert.deepEqual(Object.keys(calls).sort(), expectedCalls[section], section);
        assert.deepEqual(part.filters, complete.filters);
        for (const [key, value] of Object.entries(part)) {
            merged[key] = ["summary", "monthlyTrends", "dailyTrends", "registerSummaries"].includes(key) ? { ...merged[key], ...(value as object) } : value;
        }
    }
    assert.deepEqual(merged, complete);
});

test("sections reject unknown names, anonymous users, and other branches before querying", async (t) => {
    const calls = database(t);
    const actor = { id: "user", branchAccessType: "SELECTED", branchId: "b" };
    for (const section of ["", "unknown", "constructor", ["revenue"]]) {
        await assert.rejects(KPIService.getDashboardSection(actor, {}, section), /Invalid Dashboard section/);
    }
    await assert.rejects(KPIService.getDashboardSection(undefined, {}, "revenue"), /Unauthorized/);
    await assert.rejects(KPIService.getDashboardSection(actor, { branchId: "a" }, "revenue"), /do not have access/);
    assert.deepEqual(calls, {});
});

test("controller returns a single section when one is requested", async (t) => {
    const full = t.mock.method(KPIService, "getDashboardKPIs", async () => ({}) as any);
    const get = t.mock.method(KPIService, "getDashboardSection", async (_actor: any, _query: any, section: unknown) => ({ section }) as any);
    let response: any;
    await getDashboardKPIs({ user: { id: "admin" }, query: { period: "TODAY", section: "sales" } } as any, {
        status: () => ({ json: (value: any) => { response = value; } })
    } as any, (error?: unknown) => { throw error; });
    assert.equal(full.mock.callCount(), 0);
    assert.equal(get.mock.calls[0].arguments[1]?.period, "TODAY");
    assert.equal(response.data.section, "sales");
});
