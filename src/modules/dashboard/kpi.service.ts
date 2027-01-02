import { Prisma, PurchaseStatus, SalesStatus, TransactionDirection, TransactionStatus } from "@prisma/client";
import { ApiError } from "../../core/middleware/errorHandler";
import { DASHBOARD_PERIODS, resolveDashboardPeriod } from "./dashboard-period";
import { actorBranchWhere, assignedBranchIds, branchIdFilter, isAllBranchAccess, resolveRequestedBranchId } from "../../core/branchAccess.util";
import { getPurchaseRegisterSummary, getSalesRegisterSummary } from "../reports/register-summary";
import { ReportingService } from "../reports/reporting.service";
import { prisma } from "../../config/db";


type MonthlyTotalRow = { year: number; month: number; amount: unknown };

function monthlyTotals(rows: MonthlyTotalRow[]) {
    const totals = new Map<string, number>();
    for (const row of rows) {
        const month = `${row.year}-${String(row.month).padStart(2, "0")}`;
        totals.set(month, (totals.get(month) ?? 0) + Number(row.amount));
    }
    return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([month, amount]) => ({ month, amount }));
}

export class KPIService {

    static async getDashboardKPIs(
        actor: any,
        query?: {
            period?: string,
            branchId?: string,
            startDate?: string,
            endDate?: string
        }
    ) {
        if(!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        // Undefined when the actor views several branches; branchWhere and branchSql still limit those.
        const branchId = resolveRequestedBranchId(actor, query?.branchId);
        const branchWhere = branchIdFilter(actor, branchId);
        const scopedBranchIds = branchId ? [branchId] : assignedBranchIds(actor);
        const branchSql = scopedBranchIds.length
            ? Prisma.sql`AND "branchId" IN (${Prisma.join(scopedBranchIds)})`
            : Prisma.empty;
        const period = resolveDashboardPeriod(query);
        const { fromDate: startDate, toDate: endDate } = period;

        const invoiceDateFilter = startDate || endDate
            ? { invoiceDate: { ...(startDate && { gte: startDate }), ...(endDate && { lte: endDate }) } }
            : {};

        const dateFilter =
        startDate || endDate
            ? {
                transactionDate: {
                    ...(startDate && {
                        gte: startDate
                    }),
                    ...(endDate && {
                        lte: endDate
                    })
                }
            }
            : {};

            
        const [
            revenue,
            purchases,
            sales,
            users,
            inventoryBatches,
            outstandingBalances,
            branchRevenue,
            inventories,
            recentTransactions,
            monthlyPurchases,
            monthlySales
        ] = await Promise.all([
            /** ---------- REVENUE -------------- */
            // Sum every approved inward transaction. Intentionally do not filter paymentThrough:
            // Cash, Bank, and any other recorded payment type all contribute to revenue.
            prisma.transaction.aggregate({
                where: {
                    status: TransactionStatus.APPROVED,
                    direction: TransactionDirection.INWARD,
                    ...branchWhere,
                    ...dateFilter
                },
                _sum: {
                    amount: true
                }
            }),

            /** ---------- PURCHASES -------------- */
            getPurchaseRegisterSummary({
                status: PurchaseStatus.APPROVED,
                ...branchWhere,
                ...invoiceDateFilter
            }),

            /** ---------- SALES -------------- */
            getSalesRegisterSummary({
                status: SalesStatus.APPROVED,
                ...branchWhere,
                ...invoiceDateFilter
            }),

            /** ---------- USERS -------------- */
            prisma.user.count({
                where: {
                    isActive: true,
                    ...branchWhere,
                }
            }),

            /** ---------- INVENTORY BATCHES -------------- */
            prisma.inventoryBatch.findMany({
                where: {
                    isActive: true,
                    ...branchWhere
                },
                select: {
                    availableQtyKG: true,
                    purchasePrice: true,
                }
            }),

            /** ---------- LEDGER AP / AR AS OF THE SELECTED PERIOD END -------------- */
            ReportingService.getDashboardOutstandingBalances(actor, branchId, period.startDate, period.endDate),

            /** ---------- BRANCH MONTHLY REVENUE -------------- */
            prisma.$queryRaw<
                {
                    branchId: string;
                    month: number;
                    year: number;
                    revenue: number;
                }[]
            >`
            SELECT
                "branchId",
                EXTRACT(MONTH FROM ("transactionDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata'))::int AS month,
                EXTRACT(YEAR FROM ("transactionDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata'))::int AS year,
                SUM("amount")::numeric AS revenue
            FROM "Transaction"
            WHERE
                status = 'APPROVED'
                AND direction = 'INWARD'
                ${branchSql}
                ${startDate ? Prisma.sql`AND "transactionDate" >= ${startDate}` : Prisma.sql``}
                ${endDate ? Prisma.sql`AND "transactionDate" <= ${endDate}` : Prisma.sql``}
            GROUP BY
                "branchId",
                year,
                month
            ORDER BY
                year,
                month
            `,

            /** ---------- INVENTORIES -------------- */
            prisma.inventory.findMany({

                where: {
                    ...branchWhere
                },

                include: {
                    product: true
                }
            }),

            /** ---------- RECENT TRANSACTIONS -------------- */
            prisma.transaction.findMany({
                where: {

                    status:
                        TransactionStatus.APPROVED,

                    ...branchWhere,
                    ...dateFilter
                },
                include: {
                    agency: true,
                    branch: true
                },
                take: 10,
                orderBy: {
                    transactionDate: "desc"
                }
            }),
            // Use the same approved invoice totals, branch and IST date bounds as the KPI/register totals.
            prisma.$queryRaw<MonthlyTotalRow[]>`
                SELECT
                    EXTRACT(YEAR FROM ("invoiceDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata'))::int AS year,
                    EXTRACT(MONTH FROM ("invoiceDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata'))::int AS month,
                    SUM("grandTotal")::numeric AS amount
                FROM "Purchase"
                WHERE status = 'APPROVED'
                    ${branchSql}
                    ${startDate ? Prisma.sql`AND "invoiceDate" >= ${startDate}` : Prisma.sql``}
                    ${endDate ? Prisma.sql`AND "invoiceDate" <= ${endDate}` : Prisma.sql``}
                GROUP BY year, month
                ORDER BY year, month
            `,
            prisma.$queryRaw<MonthlyTotalRow[]>`
                SELECT
                    EXTRACT(YEAR FROM ("invoiceDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata'))::int AS year,
                    EXTRACT(MONTH FROM ("invoiceDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata'))::int AS month,
                    SUM("grandTotal")::numeric AS amount
                FROM "Sale"
                WHERE status = 'APPROVED'
                    ${branchSql}
                    ${startDate ? Prisma.sql`AND "invoiceDate" >= ${startDate}` : Prisma.sql``}
                    ${endDate ? Prisma.sql`AND "invoiceDate" <= ${endDate}` : Prisma.sql``}
                GROUP BY year, month
                ORDER BY year, month
            `
        ])


        const inventoryValues = inventoryBatches.reduce(
            (sum, batch) => 
                sum +
                Number(batch.availableQtyKG) * Number(batch.purchasePrice),
            0
        );

        let healthy = 0;
        let low = 0;
        let critical = 0;

        inventories.forEach(inventory => {
            const current = Number(inventory.currentStockKG);
            const min = Number(inventory.product.minimumStockKG);

            if (current <= 0) {
                critical++;
            } else if (current <= min) {
                low++;
            } else {
                healthy++;
            }
        });

        

        const branches =
            await prisma.branch.findMany({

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

            const monthNames = [
                "Jan",
                "Feb",
                "Mar",
                "Apr",
                "May",
                "Jun",
                "Jul",
                "Aug",
                "Sep",
                "Oct",
                "Nov",
                "Dec"
            ];

            const branchRevenueChart =
                branches.filter(branch => !branchId || branch.id === branchId).map(branch => {

                    const rows =
                        branchRevenue
                            .filter(
                                x =>
                                    x.branchId === branch.id
                            )
                            .map(x => ({

                                month:
                                    monthNames[
                                        x.month - 1
                                    ],

                                year:
                                    x.year,

                                revenue:
                                    Number(
                                        x.revenue
                                    )
                            }));

                    return {

                        branchId:
                            branch.id,

                        branchName:
                            branch.name,

                        monthlyRevenue:
                            rows
                    };
                });


        return {
            summary: {

            revenue:
                Number(
                    revenue._sum.amount || 0
                ),

            purchases:
                purchases.grandTotal,

            sales:
                sales.grandTotal,

            inventoryValues,

            outstanding: outstandingBalances,

            users
        },

        registerSummaries: { purchases, sales },
        monthlyTrends: {
            purchases: monthlyTotals(monthlyPurchases),
            sales: monthlyTotals(monthlySales),
            revenue: monthlyTotals(branchRevenue.map(row => ({ year: row.year, month: row.month, amount: row.revenue })))
        },
        filters: {
            period: period.period,
            branchId: branchId || null,
            startDate: period.startDate || null,
            endDate: period.endDate || null,
            timeZone: period.timeZone
        },
        filterOptions: {
            periods: DASHBOARD_PERIODS,
            branches,
            // True when no single branch has to be chosen: all branches, or several assigned ones.
            allowAllBranches: isAllBranchAccess(actor) || assignedBranchIds(actor).length > 1
        },
        metricScopes: {
            revenue: "PERIOD", purchases: "PERIOD", sales: "PERIOD",
            recentTransactions: "PERIOD", branchMonthlyRevenue: "PERIOD", monthlyTrends: "PERIOD",
            inventoryValues: "CURRENT", outstanding: "PERIOD", stockDistribution: "CURRENT", users: "CURRENT"
        },
        registerFilters: {
            branchId: branchId || null,
            fromDate: period.startDate || null,
            toDate: period.endDate || null,
            status: "APPROVED",
            dateField: "invoiceDate"
        },

        branchMonthlyRevenue:
            branchRevenueChart,

        stockDistribution: {

            healthy,

            low,

            critical
        },

        recentTransactions:
            recentTransactions.map(txn => ({

                transactionNo:
                    txn.transactionNo,

                agency:
                    txn.agency?.name,

                branch:
                    txn.branch.name,

                amount:
                    Number(txn.amount),

                direction:
                    txn.direction,

                paymentMode:
                    txn.paymentThrough,

                createdAt:
                    txn.createdAt,
                transactionDate: txn.transactionDate
            }))
        }
    }
}
