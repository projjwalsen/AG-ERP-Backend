import { Prisma, PurchaseStatus, SalesStatus, TransactionDirection, TransactionStatus } from "@prisma/client";
import { ApiError } from "../../core/middleware/errorHandler";
import { DASHBOARD_PERIODS, resolveDashboardPeriod } from "./dashboard-period";
import { actorBranchWhere, assignedBranchIds, branchIdFilter, isAllBranchAccess, resolveRequestedBranchId } from "../../core/branchAccess.util";
import { getPurchaseRegisterSummary, getSalesRegisterSummary } from "../reports/register-summary";
import { ReportingService } from "../reports/reporting.service";
import { prisma } from "../../config/db";


type DashboardQuery = {
    period?: string;
    branchId?: string;
    startDate?: string;
    endDate?: string;
};

/** Parts of the Dashboard that can be requested on their own, so each card can load independently. */
export const DASHBOARD_SECTIONS = [
    "filterOptions", "revenue", "purchases", "sales", "users",
    "inventoryValues", "outstanding", "stockDistribution", "recentTransactions"
] as const;
export type DashboardSection = typeof DASHBOARD_SECTIONS[number];

type MonthlyTotalRow = { year: number; month: number; amount: unknown };
type DailyTotalRow = { date: string; amount: unknown };
type BucketAmountRow = { bucket: string; amount: unknown };
type BranchRevenueRow = { branchId: string; bucket: string; revenue: number };

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function monthlyTotals(rows: MonthlyTotalRow[]) {
    const totals = new Map<string, number>();
    for (const row of rows) {
        const month = `${row.year}-${String(row.month).padStart(2, "0")}`;
        totals.set(month, (totals.get(month) ?? 0) + Number(row.amount));
    }
    return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([month, amount]) => ({ month, amount }));
}

function usesDailyTrends(period: DashboardScope["period"]) {
    if (["TODAY", "LAST_MONTH", "LAST_3_MONTHS", "LAST_QUARTER"].includes(period.period)) return true;
    if (!period.startDate || !period.endDate) return false;
    const days = (Date.parse(`${period.endDate}T00:00:00Z`) - Date.parse(`${period.startDate}T00:00:00Z`)) / 86_400_000 + 1;
    return days <= 93;
}

function dailyTotals(rows: DailyTotalRow[], startDate?: string, endDate?: string) {
    const totals = new Map(rows.map(row => [row.date, Number(row.amount)]));
    if (!startDate || !endDate) {
        return [...totals.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, amount]) => ({ date, amount }));
    }
    const result: Array<{ date: string; amount: number }> = [];
    for (let cursor = Date.parse(`${startDate}T00:00:00Z`), end = Date.parse(`${endDate}T00:00:00Z`); cursor <= end; cursor += 86_400_000) {
        const date = new Date(cursor).toISOString().slice(0, 10);
        result.push({ date, amount: totals.get(date) ?? 0 });
    }
    return result;
}

function monthlyFromDaily(rows: DailyTotalRow[]) {
    const totals = new Map<string, number>();
    for (const row of rows) {
        const key = row.date.slice(0, 7);
        totals.set(key, (totals.get(key) || 0) + Number(row.amount));
    }
    return [...totals.entries()].filter(([, amount]) => amount !== 0)
        .sort(([a], [b]) => a.localeCompare(b)).map(([month, amount]) => ({ month, amount }));
}

function normalizeBuckets(rows: BucketAmountRow[], daily: boolean) {
    return daily
        ? rows.map(row => ({ date: row.bucket, amount: row.amount } as DailyTotalRow))
        : rows.map(row => ({ year: Number(row.bucket.slice(0, 4)), month: Number(row.bucket.slice(5, 7)), amount: row.amount } as MonthlyTotalRow));
}

function monthYearFromDate(date: string) {
    const [year, month] = date.slice(0, 10).split("-").map(Number);
    return { year, month };
}

/** Validates the request and resolves the branch and date limits shared by every section. */
function resolveScope(actor: any, query?: DashboardQuery) {
    if (!actor?.id) {
        throw new ApiError("Unauthorized", 401);
    }

    // Undefined when the actor views several branches; branchWhere and branchSql still limit those.
    const branchId = resolveRequestedBranchId(actor, query?.branchId);
    const scopedBranchIds = branchId ? [branchId] : assignedBranchIds(actor);
    const period = resolveDashboardPeriod(query);
    const { fromDate, toDate } = period;
    const range = fromDate || toDate
        ? { ...(fromDate && { gte: fromDate }), ...(toDate && { lte: toDate }) }
        : undefined;

    return {
        actor,
        branchId,
        period,
        branchWhere: branchIdFilter(actor, branchId),
        branchSql: scopedBranchIds.length
            ? Prisma.sql`AND "branchId" IN (${Prisma.join(scopedBranchIds)})`
            : Prisma.empty,
        invoiceDateFilter: range ? { invoiceDate: range } : {},
        transactionDateFilter: range ? { transactionDate: range } : {}
    };
}

type DashboardScope = ReturnType<typeof resolveScope>;

/** Describes what was applied. Needs no queries, so every response carries it. */
function scopeMetadata({ branchId, period }: DashboardScope) {
    return {
        filters: {
            period: period.period,
            branchId: branchId || null,
            startDate: period.startDate || null,
            endDate: period.endDate || null,
            timeZone: period.timeZone
        },
        metricScopes: {
            revenue: "PERIOD", purchases: "PERIOD", sales: "PERIOD",
            recentTransactions: "PERIOD", branchMonthlyRevenue: "PERIOD", monthlyTrends: "PERIOD",
            inventoryValues: "CURRENT", outstanding: "PERIOD", stockDistribution: "CURRENT", users: "CURRENT"
        },
        trendGranularity: usesDailyTrends(period) ? "DAY" : "MONTH",
        registerFilters: {
            branchId: branchId || null,
            fromDate: period.startDate || null,
            toDate: period.endDate || null,
            status: "APPROVED",
            dateField: "invoiceDate"
        }
    };
}

async function loadRevenue({ branchWhere, branchSql, transactionDateFilter, period }: DashboardScope) {
    const { fromDate, toDate } = period;
    const daily = usesDailyTrends(period);
    const [revenue, branchRevenue] = await Promise.all([
        // Sum every approved inward transaction. Intentionally do not filter paymentThrough:
        // Cash, Bank, and any other recorded payment type all contribute to revenue.
        prisma.transaction.aggregate({
            where: {
                status: TransactionStatus.APPROVED,
                direction: TransactionDirection.INWARD,
                ...branchWhere,
                ...transactionDateFilter
            },
            _sum: {
                amount: true
            }
        }),
        prisma.$queryRaw<BranchRevenueRow[]>`
            SELECT
                "branchId",
                ${daily
                    ? Prisma.sql`TO_CHAR(("transactionDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD')`
                    : Prisma.sql`TO_CHAR(("transactionDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM')`} AS bucket,
                SUM("amount")::numeric AS revenue
            FROM "Transaction"
            WHERE
                status = 'APPROVED'
                AND direction = 'INWARD'
                ${branchSql}
                ${fromDate ? Prisma.sql`AND "transactionDate" >= ${fromDate}` : Prisma.sql``}
                ${toDate ? Prisma.sql`AND "transactionDate" <= ${toDate}` : Prisma.sql``}
            GROUP BY
                "branchId",
                bucket
            ORDER BY
                bucket
        `
    ]);
    const dailyRows = daily
        ? [...branchRevenue.reduce((map, row) => map.set(row.bucket, (map.get(row.bucket) || 0) + Number(row.revenue)), new Map<string, number>())]
            .map(([date, amount]) => ({ date, amount }))
        : [];
    const monthlyRows = daily
        ? []
        : branchRevenue.map(row => ({ year: Number(row.bucket.slice(0, 4)), month: Number(row.bucket.slice(5, 7)), amount: row.revenue }));
    const monthlyByBranch = daily
        ? branchRevenue.reduce((map, row) => {
            const { year, month } = monthYearFromDate(row.bucket);
            const key = `${row.branchId}|${year}-${String(month).padStart(2, "0")}`;
            map.set(key, (map.get(key) || 0) + Number(row.revenue));
            return map;
        }, new Map<string, number>())
        : null;
    return {
        total: Number(revenue._sum.amount || 0),
        trend: daily ? monthlyFromDaily(dailyTotals(dailyRows, period.startDate, period.endDate)) : monthlyTotals(monthlyRows),
        dailyTrend: daily ? dailyTotals(dailyRows, period.startDate, period.endDate) : [],
        daily,
        branchRevenue: daily
            ? [...(monthlyByBranch || new Map()).entries()].map(([key, amount]) => {
                const [branchId, bucket] = key.split("|");
                const { year, month } = monthYearFromDate(`${bucket}-01`);
                return { branchId, year, month, revenue: amount };
            })
            : branchRevenue.map(row => ({
                branchId: row.branchId,
                year: Number(row.bucket.slice(0, 4)),
                month: Number(row.bucket.slice(5, 7)),
                revenue: Number(row.revenue)
            }))
    };
}

// Invoice trends use the same approved invoice totals, branch and IST date bounds as the KPI/register totals.
async function loadPurchases({ branchWhere, branchSql, invoiceDateFilter, period }: DashboardScope) {
    const { fromDate, toDate } = period;
    const daily = usesDailyTrends(period);
    const [summary, monthly] = await Promise.all([
        getPurchaseRegisterSummary({
            status: PurchaseStatus.APPROVED,
            ...branchWhere,
            ...invoiceDateFilter
        }),
        prisma.$queryRaw<BucketAmountRow[]>`
            SELECT
                ${daily
                    ? Prisma.sql`TO_CHAR(("invoiceDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD')`
                    : Prisma.sql`TO_CHAR(("invoiceDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM')`} AS bucket,
                SUM("grandTotal")::numeric AS amount
            FROM "Purchase"
            WHERE status = 'APPROVED'
                ${branchSql}
                ${fromDate ? Prisma.sql`AND "invoiceDate" >= ${fromDate}` : Prisma.sql``}
                ${toDate ? Prisma.sql`AND "invoiceDate" <= ${toDate}` : Prisma.sql``}
            GROUP BY bucket
            ORDER BY bucket
        `
    ]);
    const normalized = normalizeBuckets(monthly, daily);
    const dailyTrend = daily ? dailyTotals(normalized as DailyTotalRow[], period.startDate, period.endDate) : [];
    return { summary, trend: daily ? monthlyFromDaily(dailyTrend) : monthlyTotals(normalized as MonthlyTotalRow[]), dailyTrend, daily };
}

async function loadSales({ branchWhere, branchSql, invoiceDateFilter, period }: DashboardScope) {
    const { fromDate, toDate } = period;
    const daily = usesDailyTrends(period);
    const [summary, monthly] = await Promise.all([
        getSalesRegisterSummary({
            status: SalesStatus.APPROVED,
            ...branchWhere,
            ...invoiceDateFilter
        }),
        prisma.$queryRaw<BucketAmountRow[]>`
            SELECT
                ${daily
                    ? Prisma.sql`TO_CHAR(("invoiceDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD')`
                    : Prisma.sql`TO_CHAR(("invoiceDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM')`} AS bucket,
                SUM("grandTotal")::numeric AS amount
            FROM "Sale"
            WHERE status = 'APPROVED'
                ${branchSql}
                ${fromDate ? Prisma.sql`AND "invoiceDate" >= ${fromDate}` : Prisma.sql``}
                ${toDate ? Prisma.sql`AND "invoiceDate" <= ${toDate}` : Prisma.sql``}
            GROUP BY bucket
            ORDER BY bucket
        `
    ]);
    const normalized = normalizeBuckets(monthly, daily);
    const dailyTrend = daily ? dailyTotals(normalized as DailyTotalRow[], period.startDate, period.endDate) : [];
    return { summary, trend: daily ? monthlyFromDaily(dailyTrend) : monthlyTotals(normalized as MonthlyTotalRow[]), dailyTrend, daily };
}

function loadUsers({ branchWhere }: DashboardScope) {
    return prisma.user.count({
        where: {
            isActive: true,
            ...branchWhere
        }
    });
}

async function loadInventoryValue({ branchWhere }: DashboardScope) {
    const batches = await prisma.inventoryBatch.findMany({
        where: {
            isActive: true,
            ...branchWhere
        },
        select: {
            availableQtyKG: true,
            purchasePrice: true
        }
    });
    return batches.reduce((sum, batch) => sum + Number(batch.availableQtyKG) * Number(batch.purchasePrice), 0);
}

/** Ledger AP / AR as of the selected period end. */
function loadOutstanding({ actor, branchId, period }: DashboardScope) {
    return ReportingService.getDashboardOutstandingBalances(actor, branchId, period.startDate, period.endDate);
}

async function loadStockDistribution({ branchWhere }: DashboardScope) {
    const inventories = await prisma.inventory.findMany({
        where: {
            ...branchWhere
        },
        include: {
            product: true
        }
    });
    const counts = { healthy: 0, low: 0, critical: 0 };
    for (const inventory of inventories) {
        const current = Number(inventory.currentStockKG);
        const min = Number(inventory.product.minimumStockKG);
        if (current <= 0) counts.critical++;
        else if (current <= min) counts.low++;
        else counts.healthy++;
    }
    return counts;
}

async function loadRecentTransactions({ branchWhere, transactionDateFilter }: DashboardScope) {
    const transactions = await prisma.transaction.findMany({
        where: {
            status: TransactionStatus.APPROVED,
            ...branchWhere,
            ...transactionDateFilter
        },
        include: {
            agency: true,
            branch: true
        },
        take: 10,
        orderBy: {
            transactionDate: "desc"
        }
    });
    return transactions.map(txn => ({
        transactionNo: txn.transactionNo,
        agency: txn.agency?.name,
        branch: txn.branch.name,
        amount: Number(txn.amount),
        direction: txn.direction,
        paymentMode: txn.paymentThrough,
        createdAt: txn.createdAt,
        transactionDate: txn.transactionDate
    }));
}

async function loadFilterOptions({ actor }: DashboardScope) {
    const branches = await prisma.branch.findMany({
        where: {
            isActive: true,
            ...actorBranchWhere(actor)
        },
        select: {
            id: true,
            name: true,
            code: true
        },
        orderBy: {
            name: "asc"
        }
    });
    return {
        periods: DASHBOARD_PERIODS,
        branches,
        // True when no single branch has to be chosen: all branches, or several assigned ones.
        allowAllBranches: isAllBranchAccess(actor) || assignedBranchIds(actor).length > 1
    };
}

/** Each section returns its slice of the full Dashboard response, in the same shape. */
const sectionLoaders: Record<DashboardSection, (scope: DashboardScope) => Promise<object>> = {
    filterOptions: async scope => ({ filterOptions: await loadFilterOptions(scope) }),
    revenue: async scope => {
        const { total, trend, dailyTrend } = await loadRevenue(scope);
        return { summary: { revenue: total }, monthlyTrends: { revenue: trend }, dailyTrends: { revenue: dailyTrend } };
    },
    purchases: async scope => {
        const { summary, trend, dailyTrend } = await loadPurchases(scope);
        return { summary: { purchases: summary.grandTotal }, registerSummaries: { purchases: summary }, monthlyTrends: { purchases: trend }, dailyTrends: { purchases: dailyTrend } };
    },
    sales: async scope => {
        const { summary, trend, dailyTrend } = await loadSales(scope);
        return { summary: { sales: summary.grandTotal }, registerSummaries: { sales: summary }, monthlyTrends: { sales: trend }, dailyTrends: { sales: dailyTrend } };
    },
    users: async scope => ({ summary: { users: await loadUsers(scope) } }),
    inventoryValues: async scope => ({ summary: { inventoryValues: await loadInventoryValue(scope) } }),
    outstanding: async scope => ({ summary: { outstanding: await loadOutstanding(scope) } }),
    stockDistribution: async scope => ({ stockDistribution: await loadStockDistribution(scope) }),
    recentTransactions: async scope => ({ recentTransactions: await loadRecentTransactions(scope) })
};

export class KPIService {

    /** One Dashboard section, so a slow query only delays its own card. */
    static async getDashboardSection(actor: any, query: DashboardQuery | undefined, section: unknown) {
        if (!DASHBOARD_SECTIONS.includes(section as DashboardSection)) {
            throw new ApiError(`Invalid Dashboard section. Choose ${DASHBOARD_SECTIONS.join(", ")}`, 400);
        }
        const scope = resolveScope(actor, query);
        return { ...scopeMetadata(scope), ...await sectionLoaders[section as DashboardSection](scope) };
    }

    /** The complete Dashboard; resolves once every query has finished. */
    static async getDashboardKPIs(actor: any, query?: DashboardQuery) {
        const scope = resolveScope(actor, query);
        const { branchId } = scope;

        const [
            revenue,
            purchases,
            sales,
            users,
            inventoryValues,
            outstanding,
            stockDistribution,
            recentTransactions,
            filterOptions
        ] = await Promise.all([
            loadRevenue(scope),
            loadPurchases(scope),
            loadSales(scope),
            loadUsers(scope),
            loadInventoryValue(scope),
            loadOutstanding(scope),
            loadStockDistribution(scope),
            loadRecentTransactions(scope),
            loadFilterOptions(scope)
        ]);

        return {
            ...scopeMetadata(scope),
            summary: {
                revenue: revenue.total,
                purchases: purchases.summary.grandTotal,
                sales: sales.summary.grandTotal,
                inventoryValues,
                outstanding,
                users
            },
            registerSummaries: { purchases: purchases.summary, sales: sales.summary },
            monthlyTrends: {
                purchases: purchases.trend,
                sales: sales.trend,
                revenue: revenue.trend
            },
            dailyTrends: {
                purchases: purchases.dailyTrend,
                sales: sales.dailyTrend,
                revenue: revenue.dailyTrend
            },
            filterOptions,
            branchMonthlyRevenue: filterOptions.branches
                .filter(branch => !branchId || branch.id === branchId)
                .map(branch => ({
                    branchId: branch.id,
                    branchName: branch.name,
                    monthlyRevenue: revenue.branchRevenue
                        .filter(row => row.branchId === branch.id)
                        .map(row => ({
                            month: MONTH_NAMES[row.month - 1],
                            year: row.year,
                            revenue: Number(row.revenue)
                        }))
                })),
            stockDistribution,
            recentTransactions
        };
    }
}
