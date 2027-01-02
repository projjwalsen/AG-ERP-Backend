import { Router } from "express";
import * as SalesController from "./sales.controller";
import { authMiddleware, checkPermission } from "../../core/middleware/auth";
import { auditLog } from "../accessLog";
import { salesAttachmentUpload } from "./sales.attachment.multer";

const router = Router();

router.use(authMiddleware);

/**
 * @openapi
 * /api/sales/export-columns:
 *   get:
 *     summary: List available Sale Register export columns and their default order
 *     tags: [Sales]
 *     security:
 *       - cookieAuth: []
 *     responses:
 *       200:
 *         description: data contains columns (id, label) and defaultColumns (ordered IDs).
 */
router.get("/export-columns", checkPermission("SALE:VIEW"), SalesController.getSalesExportColumns);


/**
 * @openapi
 * /api/sales/create:
 *   post:
 *     summary: Create Sale
 *     tags:
 *       - Sales
 *     security:
 *       - cookieAuth: []
 *
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *
 *             required:
 *               - agencyId
 *               - branchId
 *               - invoiceNo
 *               - invoiceDate
 *               - items
 *
 *             properties:
 *
 *               agencyId:
 *                 type: string
 *                 example: clx_customer_001
 *
 *               branchId:
 *                 type: string
 *                 example: clx_branch_001
 *
 *               invoiceNo:
 *                 type: string
 *                 example: SALE-2026-0001
 *
 *               invoiceDate:
 *                 type: string
 *                 format: date-time
 *                 example: 2026-07-06T00:00:00.000Z
 *
 *               otherReference:
 *                 type: string
 *                 example: REF-001
 *
 *               remarks:
 *                 type: string
 *                 example: Regular customer order
 *
 *               roundOffAmount:
 *                 type: number
 *                 example: -0.35
 *
 *               transport:
 *                 type: object
 *
 *                 properties:
 *
 *                   purchaseOrderNo:
 *                     type: string
 *                     example: PO-001
 *
 *                   purchaseOrderDate:
 *                     type: string
 *                     format: date-time
 *
 *                   receiptNoteNo:
 *                     type: string
 *                     example: RN-001
 *
 *                   receiptNoteDate:
 *                     type: string
 *                     format: date-time
 *
 *                   lrNo:
 *                     type: string
 *                     example: LR45879
 *
 *                   dispatchThrough:
 *                     type: string
 *                     example: Road Transport
 *
 *                   destination:
 *                     type: string
 *                     example: Pune Warehouse
 *
 *                   vehicleOrFlightNo:
 *                     type: string
 *                     example: MH12AB1234
 *
 *                   portOfLoading:
 *                     type: string
 *                     example: Mumbai
 *
 *                   portOfDischarge:
 *                     type: string
 *                     example: Chennai
 *
 *                   countryTo:
 *                     type: string
 *                     example: India
 *
 *                   billOfEntryNo:
 *                     type: string
 *                     example: BOE-001
 *
 *                   billOfEntryDate:
 *                     type: string
 *                     format: date-time
 *
 *                   portCode:
 *                     type: string
 *                     example: INMUM1
 *
 *               items:
 *                 type: array
 *
 *                 items:
 *                   type: object
 *
 *                   required:
 *                     - productId
 *                     - quantity
 *                     - unit
 *                     - salePrice
 *                     - batches
 *
 *                   properties:
 *
 *                     productId:
 *                       type: string
 *                       example: clx_product_001
 *
 *                     quantity:
 *                       type: number
 *                       example: 500
 *
 *                     unit:
 *                       type: string
 *                       enum:
 *                         - KG
 *                         - LTR
 *                         - MT
 *                       example: KG
 *
 *                     salePrice:
 *                       type: number
 *                       example: 125.50
 *
 *                     taxableAmount:
 *                       type: number
 *                       example: 62750
 *
 *                     cgst:
 *                       type: number
 *                       example: 5647.5
 *
 *                     sgst:
 *                       type: number
 *                       example: 5647.5
 *
 *                     igst:
 *                       type: number
 *                       example: 0
 *
 *                     total:
 *                       type: number
 *                       example: 74045
 *
 *                     batches:
 *                       type: array
 *
 *                       description: FIFO batch allocations used for this sale item.
 *
 *                       items:
 *                         type: object
 *
 *                         required:
 *                           - batchId
 *                           - quantity
 *
 *                         properties:
 *
 *                           batchId:
 *                             type: string
 *                             example: clx_batch_001
 *
 *                           quantity:
 *                             type: number
 *                             example: 250
 *
 *     responses:
 *       201:
 *         description: Sale created successfully
 *
 *       400:
 *         description: Invalid request body
 *
 *       401:
 *         description: Unauthorized
 *
 *       403:
 *         description: Permission denied
 *
 *       404:
 *         description: Customer, Branch or Product not found
 *
 *       409:
 *         description: Insufficient inventory or duplicate invoice
 */


router.post(
    "/create",
    checkPermission("SALE:WRITE"),
    auditLog({ module: "SALE", operation: "CREATE", entityType: "Sale" }),
    SalesController.createSale
);


/**
 * @openapi
 * /api/sales/get-all:
 *   get:
 *     tags:
 *       - Sales
 *     summary: Get all sales
 *     description: >
 *       JSON data includes rows in data, pagination in meta, and a summary across
 *       every matching invoice. Summary contains totalInvoices, subtotalAmount
 *       (before GST), gstAmount, grandTotal, cgstAmount, sgstAmount, igstAmount,
 *       roundOffAmount, tdsAmount, tcsAmount and adjustmentAmount.
 *       Summary follows every active filter and is independent of pagination.
 *       For Dashboard reconciliation use status=APPROVED and the same branch/date filters.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: number
 *
 *       - in: query
 *         name: limit
 *         schema:
 *           type: number
 *
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [PENDING, APPROVED, REJECTED]
 *
 *       - in: query
 *         name: branchId
 *         schema:
 *           type: string

 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Search by invoice number or agency name.
 *       - in: query
 *         name: fromDate
 *         schema:
 *           type: string
 *           format: date
 *         description: Inclusive invoice-date start at midnight IST.
 *       - in: query
 *         name: toDate
 *         schema:
 *           type: string
 *           format: date
 *         description: Inclusive invoice-date end through the end of the IST day.
 *       - in: query
 *         name: export
 *         schema:
 *           type: boolean
 *         description: Export all matching records to XLSX without pagination.
 *       - in: query
 *         name: columns
 *         schema:
 *           type: string
 *         example: invoiceDate,invoiceNo,buyer,grandTotal
 *         description: Comma-separated IDs from /api/sales/export-columns, in export order. Only applies with export=true. Omit for the full register. Empty, unknown or duplicate IDs return HTTP 400.
 *
 *     responses:
 *       200:
 *         description: Sales fetched successfully
 */
router.get(
    "/get-all",
    checkPermission("SALE:VIEW"),
    SalesController.getAllSales
);


/**
 * @openapi
 * /api/sales/{saleId}:
 *   get:
 *     tags:
 *       - Sales
 *     summary: Get sale by ID
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: saleId
 *         required: true
 *         schema:
 *           type: string
 *
 *     responses:
 *       200:
 *         description: Sale fetched successfully
 */
router.get(
    "/:saleId",
    checkPermission("SALE:VIEW"),
    SalesController.getSaleById
);

/**
 * @openapi
 * /api/sales/{saleId}/attachment:
 *   post:
 *     tags:
 *       - Sales
 *     summary: Upload sale invoice attachment (PDF/XLSX)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: saleId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [file]
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *     responses:
 *       200:
 *         description: Attachment uploaded
 *   get:
 *     tags:
 *       - Sales
 *     summary: View sale invoice attachment (inline)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: saleId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Attachment file stream
 *   delete:
 *     tags:
 *       - Sales
 *     summary: Delete sale invoice attachment
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: saleId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Attachment deleted
 */
router.post(
    "/:saleId/attachment",
    checkPermission("SALE:WRITE"),
    salesAttachmentUpload.single("file"),
    auditLog({ module: "SALE", operation: "UPDATE", entityType: "Sale", entityLabel: "Sale Attachment" }),
    SalesController.uploadSaleAttachment
);

router.get(
    "/:saleId/attachment",
    checkPermission("SALE:VIEW"),
    SalesController.viewSaleAttachment
);

router.delete(
    "/:saleId/attachment",
    checkPermission("SALE:WRITE"),
    auditLog({ module: "SALE", operation: "DELETE", entityType: "Sale", entityLabel: "Sale Attachment" }),
    SalesController.deleteSaleAttachment
);


/**
 * @openapi
 * /api/sales/{saleId}/approve:
 *   patch:
 *     tags:
 *       - Sales
 *     summary: Approve sale
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: saleId
 *         required: true
 *         schema:
 *           type: string
 *
 *     responses:
 *       200:
 *         description: Sale approved successfully
 */
router.patch(
    "/:saleId/approve",
    checkPermission("SALE:APPROVE"),
    auditLog({ module: "SALE", operation: "APPROVE", entityType: "Sale" }),
    SalesController.approveSale
);


/**
 * @openapi
 * /api/sales/{saleId}/reject:
 *   patch:
 *     tags:
 *       - Sales
 *     summary: Reject sale
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: saleId
 *         required: true
 *         schema:
 *           type: string
 *
 *     responses:
 *       200:
 *         description: Sale rejected successfully
 */
router.patch(
    "/:saleId/reject",
    checkPermission("SALE:APPROVE"),
    auditLog({ module: "SALE", operation: "REJECT", entityType: "Sale" }),
    SalesController.rejectSale
);


/**
 * @openapi
 * /api/sales/update/{saleId}:
 *   put:
 *     tags:
 *       - Sales
 *     summary: Update sale
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: saleId
 *         required: true
 *         schema:
 *           type: string
 *
 *     responses:
 *       200:
 *         description: Sale updated successfully
 */
router.put(
    "/update/:saleId",
    checkPermission("SALE:WRITE"),
    auditLog({ module: "SALE", operation: "UPDATE", entityType: "Sale" }),
    SalesController.updateSale
);



/**
 * @openapi
 * /api/sales/invoice/download/{saleId}:
 *   get:
 *     tags:
 *       - Sales
 *     summary: Download sales invoice PDF
 *     security:
 *       - bearerAuth: []
 *
 *     parameters:
 *       - in: path
 *         name: saleId
 *         required: true
 *         schema:
 *           type: string
 *
 *     responses:
 *       200:
 *         description: Sales invoice downloaded successfully
 *         content:
 *           application/pdf:
 *             schema:
 *               type: string
 *               format: binary
 *
 *       401:
 *         description: Unauthorized
 *
 *       404:
 *         description: Sale not found
 */


router.get(
    "/invoice/download/:saleId",
    // checkPermission("SALE:VIEW"),
    SalesController.downloadSalesInvoicePdf
)



/**
 * @openapi
 * /api/sales/invoice/preview/{saleId}:
 *   get:
 *     tags:
 *       - Sales
 *     summary: Preview sales invoice PDF
 *     security:
 *       - bearerAuth: []
 *
 *     parameters:
 *       - in: path
 *         name: saleId
 *         required: true
 *         schema:
 *           type: string
 *
 *     responses:
 *       200:
 *         description: Sales invoice preview generated successfully
 *         content:
 *           application/pdf:
 *             schema:
 *               type: string
 *               format: binary
 *
 *       401:
 *         description: Unauthorized
 *
 *       404:
 *         description: Sale not found
 */
router.get(
    "/invoice/preview/:saleId",
    // checkPermission("SALE:VIEW"),
    SalesController.previewSalesInvoice
)


export default router;
