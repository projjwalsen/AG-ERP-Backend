import { Router } from "express";

import {
    createSalesOrder,
    listSalesOrders,
    getSalesOrderById,
    approveSalesOrder,
    rejectSalesOrder,
    getSalesInvoiceEntry,
    salesOrderPdf
} from "./so.controller";

import {
    authMiddleware,
    checkPermission
} from "../../core/middleware/auth";
import { auditLog } from "../accessLog";
import * as ListKpis from "../listKpis/listKpis.controller";

const router = Router();

router.use(authMiddleware);

/** Totals for the cards above the list. */
router.get(
    "/kpis",
    checkPermission("SALES_ORDER:VIEW"),
    ListKpis.salesOrderKpis
);

/**
 * ============================================================
 * SALES ORDER
 * ============================================================
 */

/**
 * @openapi
 * /api/sales-orders/create:
 *   post:
 *     summary: Create Sales Order
 *     description: Creates a new Sales Order in PENDING state.
 *     tags:
 *       - Sales Orders
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - agencyId
 *               - branchId
 *               - items
 *             properties:
 *               agencyId:
 *                 type: string
 *                 format: uuid
 *               branchId:
 *                 type: string
 *                 format: uuid
 *               remarks:
 *                 type: string
 *               items:
 *                 type: array
 *                 minItems: 1
 *                 items:
 *                   type: object
 *                   required:
 *                     - productId
 *                     - quantity
 *                     - sellingPrice
 *                     - unit
 *                   properties:
 *                     productId:
 *                       type: string
 *                       format: uuid
 *                     quantity:
 *                       type: number
 *                     sellingPrice:
 *                       type: number
 *                     unit:
 *                       type: string
 *     responses:
 *       201:
 *         description: Sales Order created successfully
 */
router.post(
    "/create",
    checkPermission("SALES_ORDER:WRITE"),
    auditLog({ module: "SALES_ORDER", operation: "CREATE", entityType: "SalesOrder", entityLabel: "Sales Order" }),
    createSalesOrder
);

/**
 * @openapi
 * /api/sales-orders/list:
 *   get:
 *     summary: List Sales Orders
 *     description: Returns paginated Sales Orders.
 *     tags:
 *       - Sales Orders
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *       - in: query
 *         name: agencyId
 *         schema:
 *           type: string
 *       - in: query
 *         name: branchId
 *         schema:
 *           type: string
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum:
 *             - PENDING
 *             - APPROVED
 *             - REJECTED
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Sales Orders retrieved successfully
 */
router.get(
    "/list",
    checkPermission("SALES_ORDER:VIEW", "SALE:WRITE", "ADVANCE:WRITE"),
    listSalesOrders
);

/**
 * ============================================================
 * DETAILS
 * ============================================================
 */

/**
 * @openapi
 * /api/sales-orders/{salesOrderId}:
 *   get:
 *     summary: Get Sales Order by Id
 *     tags:
 *       - Sales Orders
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: path
 *         name: salesOrderId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Sales Order retrieved successfully
 */
router.get(
    "/:salesOrderId",
    checkPermission("SALES_ORDER:VIEW"),
    getSalesOrderById
);


/**
 * ============================================================
 * APPROVAL
 * ============================================================
 */

/**
 * @openapi
 * /api/sales-orders/{salesOrderId}/approve:
 *   patch:
 *     summary: Approve Sales Order
 *     tags:
 *       - Sales Orders
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: path
 *         name: salesOrderId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Sales Order approved successfully
 */
router.patch(
    "/:salesOrderId/approve",
    checkPermission("SALES_ORDER:APPROVE"),
    auditLog({ module: "SALES_ORDER", operation: "APPROVE", entityType: "SalesOrder", entityLabel: "Sales Order" }),
    approveSalesOrder
);

/**
 * @openapi
 * /api/sales-orders/{salesOrderId}/reject:
 *   patch:
 *     summary: Reject Sales Order
 *     tags:
 *       - Sales Orders
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: path
 *         name: salesOrderId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               remarks:
 *                 type: string
 *     responses:
 *       200:
 *         description: Sales Order rejected successfully
 */
router.patch(
    "/:salesOrderId/reject",
    checkPermission("SALES_ORDER:APPROVE"),
    auditLog({ module: "SALES_ORDER", operation: "REJECT", entityType: "SalesOrder", entityLabel: "Sales Order" }),
    rejectSalesOrder
);

/**
 * ============================================================
 * PDF
 * ============================================================
 */

/**
 * @openapi
 * /api/sales-orders/{salesOrderId}/pdf:
 *   get:
 *     summary: View / Download Sales Order PDF
 *     description: |
 *       Returns the Sales Order PDF.
 *
 *       By default the PDF is viewed in the browser.
 *
 *       Pass:
 *
 *       download=true
 *
 *       to download the PDF.
 *     tags:
 *       - Sales Orders
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: path
 *         name: salesOrderId
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: download
 *         schema:
 *           type: boolean
 *           default: false
 *     responses:
 *       200:
 *         description: Sales Order PDF
 */
router.get(
    "/:salesOrderId/pdf",
    checkPermission("SALES_ORDER:VIEW"),
    salesOrderPdf
);


/**
 * ============================================================
 * SALES INVOICE ENTRY
 * ============================================================
 */

/**
 * @openapi
 * /api/sales-orders/{salesOrderId}/invoice-entry:
 *   get:
 *     summary: Get Sales Invoice Entry data
 *     description: Populates Sales Invoice Entry form from an approved Sales Order.
 *     tags:
 *       - Sales Orders
 *       - Sales Invoice Entry
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: path
 *         name: salesOrderId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Sales Invoice Entry retrieved successfully
 */
router.get(
    "/:salesOrderId/invoice-entry",
    checkPermission("SALES_ORDER:VIEW", "SALE:WRITE", "ADVANCE:WRITE"),
    getSalesInvoiceEntry
);

export default router;
