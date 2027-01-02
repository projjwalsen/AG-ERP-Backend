import { Router } from "express"
import * as KPIController from "./kpi.controller"
import { authMiddleware, checkPermission } from "../../core/middleware/auth";

const router = Router();
router.use(authMiddleware);


/**
 * @openapi
 * /api/dashboard/kpi:
 *   get:
 *     summary: Get Dashboard KPIs
 *     description: >
 *       Returns the dashboard overview including KPI summary,
 *       branch-wise revenue graph, stock distribution and
 *       recent approved transactions.
 *       Purchase and Sale KPIs sum stored grandTotal for APPROVED invoices by
 *       invoiceDate, using inclusive IST date boundaries and the same aggregation
 *       as the registers. Omitted date bounds are open. data.registerSummaries
 *       provides invoice counts and tax breakdowns; data.registerFilters provides
 *       the matching fromDate, toDate, branchId and APPROVED status for drill-down.
 *       Revenue, recent activity and monthly earnings use transactionDate.
 *       Inventory, outstanding balances, stock distribution and active users
 *       are current branch snapshots, identified by data.metricScopes.
 *       data.filters reports the resolved period and dates; data.filterOptions
 *       contains period choices, accessible active branches and allowAllBranches.
 *       With section, only that part is queried and returned, in the same shape
 *       and always with filters, registerFilters and metricScopes, so clients
 *       can show each card as soon as its own query finishes.
 *
 *     tags:
 *       - Dashboard
 *
 *     security:
 *       - bearerAuth: []
 *
 *     parameters:
 *       - in: query
 *         name: section
 *         required: false
 *         schema:
 *           type: string
 *           enum: [filterOptions, revenue, purchases, sales, users, inventoryValues, outstanding, stockDistribution, recentTransactions]
 *         description: Return a single Dashboard section. Omit for the complete Dashboard.
 *       - in: query
 *         name: period
 *         required: false
 *         schema:
 *           type: string
 *           enum: [ALL, LAST_FINANCIAL_YEAR, LAST_QUARTER, LAST_MONTH, TODAY, CUSTOM]
 *         description: All history, previous completed Apr-Mar financial year, previous completed calendar quarter, previous calendar month, today in IST, or custom dates. Defaults to ALL. Explicit CUSTOM requires both dates. Other explicit presets reject supplied dates.
 *       - in: query
 *         name: branchId
 *         required: false
 *         schema:
 *           type: string
 *         description: Branch ID (Only applicable for users with ALL branch access)
 *
 *       - in: query
 *         name: startDate
 *         required: false
 *         schema:
 *           type: string
 *           format: date
 *         description: Inclusive IST start for CUSTOM. Legacy callers may supply date bounds without period.
 *
 *       - in: query
 *         name: endDate
 *         required: false
 *         schema:
 *           type: string
 *           format: date
 *         description: Inclusive IST end for CUSTOM. Omitted legacy date bounds are open.
 *
 *     responses:
 *       200:
 *         description: Dashboard KPIs fetched successfully
 *
 *       401:
 *         description: Unauthorized
 *
 *       403:
 *         description: Forbidden
 *
 *       500:
 *         description: Internal Server Error
 */

router.get(
    "/kpi",
    checkPermission("DASHBOARD:VIEW"),
    KPIController.getDashboardKPIs
);



export default router
