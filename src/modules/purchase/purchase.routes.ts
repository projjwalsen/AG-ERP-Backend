import { Router } from "express";
import * as PurchaseController from "./purchase.controller";
import { authMiddleware, checkPermission } from "../../core/middleware/auth";
import { auditLog } from "../accessLog";
import { purchaseAttachmentUpload } from "./purchase.attachment.multer";

const router = Router();

router.use(authMiddleware);

/**
 * @openapi
 * /api/purchases/export-columns:
 *   get:
 *     summary: List available Purchase Register export columns and their default order
 *     tags: [Purchases]
 *     security:
 *       - cookieAuth: []
 *     responses:
 *       200:
 *         description: data contains columns (id, label) and defaultColumns (ordered IDs).
 */
router.get("/export-columns", checkPermission("PURCHASE:VIEW"), PurchaseController.getPurchaseExportColumns);


/**
 * @openapi
 * /api/purchases/create:
 *   post:
 *     summary: Create Purchase
 *     tags:
 *       - Purchases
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
 *
 *             properties:
 * 
 *               purchaseOrderId:
 *                 type: string
 *                 example: clx_purchaseOrderId_002
 *
 *               agencyId:
 *                 type: string
 *                 example: clx_vendor_001
 *
 *               branchId:
 *                 type: string
 *                 example: clx_branch_001
 *
 *               invoiceNo:
 *                 type: string
 *                 example: PUR-2026-0001
 *
 *               invoiceDate:
 *                 type: string
 *                 format: date-time
 *                 example: 2026-07-06T00:00:00.000Z
 *
 *               voucherType:
 *                 type: string
 *                 enum: [PURCHASE, RCM_PURCHASE]
 *                 default: PURCHASE
 *                 description: RCM_PURCHASE creates a purchase without inventory items.
 *
 *               supplierInvoiceDate:
 *                 type: string
 *                 format: date-time
 *                 example: 2026-07-05T00:00:00.000Z
 *
 *               otherReference:
 *                 type: string
 *                 example: REF-001
 *
 *               remarks:
 *                 type: string
 *                 example: Fresh stock received from supplier.
 *
 *               path:
 *                 type: string
 *                 description: Optional Tally Group/Sub Group path used by Trial Balance (for example Purchase Accounts/GST Purchase).
 *                 example: Purchase Accounts/GST Purchase
 *
 *               roundOffAmount:
 *                 type: number
 *                 example: -0.25
 *
 *               transport:
 *                 type: object
 *
 *                 properties:
 *
 *                   purchaseOrderNo:
 *                     type: string
 *                     example: PO-2026-001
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
 *                     example: Blue Dart
 *
 *                   destination:
 *                     type: string
 *                     example: Kolkata Warehouse
 *
 *                   vehicleOrFlightNo:
 *                     type: string
 *                     example: WB12AB1234
 *
 *                   portOfLoading:
 *                     type: string
 *                     example: Mumbai
 *
 *                   portOfDischarge:
 *                     type: string
 *                     example: Kolkata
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
 *                     - batchNo
 *                     - quantity
 *                     - unit
 *                     - purchasePrice
 *
 *                   properties:
 *
 *                     productId:
 *                       type: string
 *                       example: clx_product_001
 *
 *                     batchNo:
 *                       type: string
 *                       description: Unique inventory batch number generated or provided during purchase.
 *                       example: PUR-2026-0001-1
 *
 *                     quantity:
 *                       type: number
 *                       example: 1000
 *
 *                     unit:
 *                       type: string
 *                       enum:
 *                         - KG
 *                         - LTR
 *                         - MT
 *                       example: KG
 *
 *                     purchasePrice:
 *                       type: number
 *                       example: 89.50
 *
 *     responses:
 *       201:
 *         description: Purchase created successfully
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
 *         description: Vendor, Branch or Product not found
 *
 *       409:
 *         description: Duplicate invoice number or inventory batch already exists
 */
router.post(
    "/create",
    checkPermission("PURCHASE:WRITE"),
    auditLog({ module: "PURCHASE", operation: "CREATE", entityType: "Purchase" }),
    PurchaseController.createPurchase
);


/**
 * @openapi
 * /api/purchases/get-all:
 *   get:
 *     tags:
 *       - Purchases
 *     summary: Get all purchases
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
 *         name: voucherType
 *         schema:
 *           type: string
 *           enum: [PURCHASE, RCM_PURCHASE]
 *         description: Filter normal or RCM purchases.

 *       - in: query
 *         name: path
 *         schema:
 *           type: string
 *         description: Filter by Tally Group/Sub Group path (for example Purchase Accounts/GST Purchase).
 *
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
 *         example: invoiceDate,invoiceNo,supplier,grandTotal
 *         description: Comma-separated IDs from /api/purchases/export-columns, in export order. Only applies with export=true. Omit for the full register. Empty, unknown or duplicate IDs return HTTP 400.
 *
 *     responses:
 *       200:
 *         description: Purchases fetched successfully
 */
router.get(
    "/get-all",
    checkPermission("PURCHASE:VIEW"),
    PurchaseController.getAllPurchases
)



/**
 * @openapi
 * /api/purchases/{purchaseId}:
 *   get:
 *     tags:
 *       - Purchases
 *     summary: Get purchase by ID
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: purchaseId
 *         required: true
 *         schema:
 *           type: string
 *
 *     responses:
 *       200:
 *         description: Purchase fetched successfully
 */
router.get(
    "/:purchaseId",
    checkPermission("PURCHASE:VIEW"),
    PurchaseController.getPurchaseById
);

/**
 * @openapi
 * /api/purchases/{purchaseId}/attachment:
 *   post:
 *     tags:
 *       - Purchases
 *     summary: Upload purchase invoice attachment (PDF/XLSX)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: purchaseId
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
 *       - Purchases
 *     summary: View purchase invoice attachment (inline)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: purchaseId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Attachment file stream
 *   delete:
 *     tags:
 *       - Purchases
 *     summary: Delete purchase invoice attachment
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: purchaseId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Attachment deleted
 */
router.post(
    "/:purchaseId/attachment",
    checkPermission("PURCHASE:WRITE"),
    purchaseAttachmentUpload.single("file"),
    auditLog({ module: "PURCHASE", operation: "UPDATE", entityType: "Purchase", entityLabel: "Purchase Attachment" }),
    PurchaseController.uploadPurchaseAttachment
);

router.get(
    "/:purchaseId/attachment",
    checkPermission("PURCHASE:VIEW"),
    PurchaseController.viewPurchaseAttachment
);

router.delete(
    "/:purchaseId/attachment",
    checkPermission("PURCHASE:WRITE"),
    auditLog({ module: "PURCHASE", operation: "DELETE", entityType: "Purchase", entityLabel: "Purchase Attachment" }),
    PurchaseController.deletePurchaseAttachment
);


/**
 * @openapi
 * /api/purchases/{purchaseId}/approve:
 *   patch:
 *     tags:
 *       - Purchases
 *     summary: Approve purchase
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: purchaseId
 *         required: true
 *         schema:
 *           type: string
 *
 *     responses:
 *       200:
 *         description: Purchase approved successfully
 */
router.patch(
    "/:purchaseId/approve",
    checkPermission("PURCHASE:APPROVE"),
    auditLog({ module: "PURCHASE", operation: "APPROVE", entityType: "Purchase" }),
    PurchaseController.approvePurchase
);


/**
 * @openapi
 * /api/purchases/{purchaseId}/reject:
 *   patch:
 *     tags:
 *       - Purchases
 *     summary: Reject purchase
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: purchaseId
 *         required: true
 *         schema:
 *           type: string
 *
 *     responses:
 *       200:
 *         description: Purchase rejected successfully
 */
router.patch(
    "/:purchaseId/reject",
    checkPermission("PURCHASE:APPROVE"),
    auditLog({ module: "PURCHASE", operation: "REJECT", entityType: "Purchase" }),
    PurchaseController.rejectPurchase
);


/**
 * @openapi
 * /api/purchases/update/{purchaseId}:
 *   put:
 *     tags:
 *       - Purchases
 *     summary: Update purchase
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: purchaseId
 *         required: true
 *         schema:
 *           type: string
 *
 *     responses:
 *       200:
 *         description: Purchase updated successfully
 */
router.put(
    "/update/:purchaseId",
    checkPermission("PURCHASE:WRITE"),
    auditLog({ module: "PURCHASE", operation: "UPDATE", entityType: "Purchase" }),
    PurchaseController.updatePurchase
);



export default router;
