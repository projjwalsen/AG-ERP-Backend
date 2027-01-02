import { RequestHandler, Router } from "express";
import { RBACService } from "../rbac/rbac.service";
import * as TransactionController from "./transac.controller";
import { authMiddleware, checkPermission } from "../../core/middleware/auth";
import * as ListKpis from "../listKpis/listKpis.controller";

const router = Router();

router.use(authMiddleware);

/** Totals for the cards above the list. */
router.get(
    "/kpis",
    checkPermission("TRANSACTION:VIEW"),
    ListKpis.transactionKpis
);

/** A user with only the Advances module sees advance entries, not every transaction. */
const limitToAdvances: RequestHandler = async (req, _res, next) => {
    try {
        const actor = (req as any).user;
        actor.advancesOnly = !(await RBACService.hasPermission(actor.id, "TRANSACTION:VIEW"));
        next();
    } catch (error) {
        next(error);
    }
};


/**
 * @openapi
 * /api/transactions/invoices:
 *   get:
 *     summary: Get Outstanding Invoices for Invoice Settlement
 *     description: |
 *       Returns all outstanding invoices for the selected agency and branch.
 *       Used by the Invoice-to-Invoice settlement flow to populate the invoice selection dropdown.
 *
 *       - **INWARD** → Returns approved Sales invoices with pending outstanding.
 *       - **OUTWARD** → Returns approved Purchase invoices with pending outstanding.
 *
 *     tags:
 *       - Transactions
 *
 *     security:
 *       - bearerAuth: []
 *
 *     parameters:
 *       - in: query
 *         name: branchId
 *         required: false
 *         schema:
 *           type: string
 *         description: Branch ID (required only for users having ALL branch access)
 *
 *       - in: query
 *         name: agencyId
 *         required: true
 *         schema:
 *           type: string
 *         description: Agency whose invoices should be fetched
 *
 *       - in: query
 *         name: direction
 *         required: true
 *         schema:
 *           type: string
 *           enum:
 *             - INWARD
 *             - OUTWARD
 *         description: |
 *           INWARD returns Sales invoices.
 *           OUTWARD returns Purchase invoices.
 *
 *       - in: query
 *         name: search
 *         required: false
 *         schema:
 *           type: string
 *         description: Search by invoice number
 *
 *     responses:
 *       200:
 *         description: Outstanding invoices fetched successfully
 *
 *       400:
 *         description: Invalid request
 *
 *       401:
 *         description: Unauthorized
 *
 *       404:
 *         description: Agency or Branch not found
 */

router.get(
    "/invoices",
    checkPermission("TRANSACTION:VIEW"),
    TransactionController.getOutstandingInvoices
);





/**
 * @openapi
 * /api/transactions/create:
 *   post:
 *     summary: Create Transaction
 *     tags:
 *       - Transactions
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - branchId
 *               - direction
 *               - suspense
 *               - settlementType
 *               - amount
 *               - paymentMode
 *             properties:
 *               branchId:
 *                 type: string
 *               bankAccountId:
 *                 type: string
 *               direction:
 *                 type: string
 *                 enum:
 *                   - INWARD
 *                   - OUTWARD
 *               suspense:
 *                 type: boolean
 *               agencyId:
 *                 type: string
 *               settlementType:
 *                 type: string
 *                 enum:
 *                   - INVOICE_TO_INVOICE
 *                   - LUMPSUM
 *                   - THIRD_PARTY
 *               paymentThrough:
 *                 type: string
 *                 enum:
 *                   - CASH
 *                   - CHEQUE
 *                   - DD
 *                   - NEFT
 *                   - RTGS
 *                   - UPI
 *                   - BANK_DEPOSIT
 *                 example: UPI
 *      
 *               referenceNo:
 *                 type: string
 *                 description: Reference number for CHEQUE / DD transactions
 *                 example: CHQ123456
 *               thirdPartyAgencyId:
 *                 type: string
 *               amount:
 *                 type: number
 *               paymentMode:
 *                 type: string
 *                 enum:
 *                   - ONLINE
 *                   - OFFLINE
 *                 example: ONLINE
 *               transactionRefNo:
 *                 type: string
 *                 description: NEFT/RTGS/UPI/BANK_DEPOSIT reference number
 *                 example: UPI123456789
 *               remarks:
 *                 type: string
 *     responses:
 *       201:
 *         description: Transaction created successfully
 */

router.post(
    "/create",
    checkPermission("TRANSACTION:WRITE"),
    TransactionController.createTransaction
);

/**
 * @openapi
 * /api/transactions/advance:
 *   post:
 *     summary: Create Advance Payment or Advance Receipt
 *     description: |
 *       Creates a pending Advance Payment (OUTWARD) or Advance Receipt (INWARD).
 *       A Purchase Order is optional on Advance Payment. An approved Sales Order
 *       is required on Advance Receipt.
 *
 *       The server generates advanceRefNo as ADV-P-#####X for payment and
 *       ADV-R-#####X for receipt, and writes remarks from that reference.
 *       referenceNo remains the cheque or DD number.
 *
 *       Settlement type for Advance can only be:
 *       - LUMPSUM (Direct)
 *       - THIRD_PARTY
 *     tags:
 *       - Transactions
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - branchId
 *               - direction
 *               - settlementType
 *               - agencyId
 *               - amount
 *               - paymentThrough
 *             properties:
 *               branchId:
 *                 type: string
 *               bankAccountId:
 *                 type: string
 *               direction:
 *                 type: string
 *                 enum: [INWARD, OUTWARD]
 *               settlementType:
 *                 type: string
 *                 enum: [LUMPSUM, THIRD_PARTY]
 *                 description: Direct = LUMPSUM, Third Party = THIRD_PARTY
 *               agencyId:
 *                 type: string
 *               thirdPartyAgencyId:
 *                 type: string
 *               purchaseOrderId:
 *                 type: string
 *                 nullable: true
 *                 description: Optional approved Purchase Order for Advance Payment (OUTWARD)
 *               salesOrderId:
 *                 type: string
 *                 description: Required for Advance Receipt (INWARD)
 *               amount:
 *                 type: number
 *               paymentMode:
 *                 type: string
 *                 enum: [ONLINE, OFFLINE]
 *               paymentThrough:
 *                 type: string
 *                 enum: [CASH, CHEQUE, DD, NEFT, RTGS, UPI, BANK_DEPOSIT]
 *               transactionRefNo:
 *                 type: string
 *               referenceNo:
 *                 type: string
 *               remarks:
 *                 type: string
 *               transactionDate:
 *                 type: string
 *                 format: date-time
 *     responses:
 *       201:
 *         description: Advance transaction created successfully
 */
router.post(
    "/advance",
    checkPermission("ADVANCE:WRITE"),
    TransactionController.createAdvanceTransaction
);

router.get(
    "/advances/applicable",
    checkPermission("TRANSACTION:VIEW", "ADVANCE:VIEW", "PURCHASE:WRITE", "SALE:WRITE"),
    TransactionController.previewApplicableAdvances
);


/**
 * @openapi
 * /api/transactions/all:
 *   get:
 *     summary: Get All Transactions
 *     tags:
 *       - Transactions
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *
 *       - in: query
 *         name: branchId
 *         schema:
 *           type: string
 *
 *       - in: query
 *         name: agencyId
 *         schema:
 *           type: string
 *
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum:
 *             - PENDING
 *             - APPROVED
 *             - REJECTED
 *
 *       - in: query
 *         name: direction
 *         schema:
 *           type: string
 *           enum:
 *             - INWARD
 *             - OUTWARD
 *
 *       - in: query
 *         name: settlementType
 *         schema:
 *           type: string
 *           enum:
 *             - INVOICE_TO_INVOICE
 *             - LUMPSUM
 *             - THIRD_PARTY
 *
 *       - in: query
 *         name: suspenseAccount
 *         schema:
 *           type: boolean
 *
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *
 *     responses:
 *       200:
 *         description: Transactions retrieved successfully
 */
router.get(
    "/all",
    checkPermission("TRANSACTION:VIEW", "ADVANCE:VIEW"),
    limitToAdvances,
    TransactionController.getAllTransactions
);

/** Revenue KPI drilldown: approved inward receipts across all payment types. */
router.get(
    "/revenue",
    checkPermission("TRANSACTION:VIEW"),
    TransactionController.getRevenueTransactions
);

/**
 * @openapi
 * /api/transactions/outstanding:
 *   get:
 *     summary: Get Agency Outstanding
 *     tags:
 *       - Transactions
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: branchId
 *         schema:
 *           type: string
 *
 *       - in: query
 *         name: agencyId
 *         schema:
 *           type: string
 *
 *
 *     responses:
 *       200:
 *         description: Outstanding retrieved successfully
 */
router.get(
    "/outstanding",
    checkPermission("TRANSACTION:VIEW"),
    TransactionController.getAgencyOutstanding
);


/**
 * @openapi
 * /api/transactions/{transactionId}:
 *   get:
 *     summary: Get Transaction By Id
 *     tags:
 *       - Transactions
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: transactionId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Transaction retrieved successfully
 */
router.get(
    "/:transactionId",
    checkPermission("TRANSACTION:VIEW", "ADVANCE:VIEW"),
    limitToAdvances,
    TransactionController.getTransactionById
);


/**
 * @openapi
 * /api/transactions/update/{transactionId}:
 *   patch:
 *     summary: Update Transaction
 *     tags:
 *       - Transactions
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: transactionId
 *         required: true
 *         schema:
 *           type: string
 *
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               branchId:
 *                 type: string
 *               bankAccountId:
 *                 type: string
 *                 example: 1548c22a-8751-4de9-8161-df6baad75d95
 *               direction:
 *                 type: string
 *                 enum:
 *                   - INWARD
 *                   - OUTWARD
 *               suspense:
 *                 type: boolean
 *               agencyId:
 *                 type: string
 *               settlementType:
 *                 type: string
 *                 enum:
 *                   - INVOICE_TO_INVOICE
 *                   - LUMPSUM
 *                   - THIRD_PARTY
 *               paymentThrough:
 *                 type: string
 *                 enum:
 *                  - CHEQUE
 *                  - DD
 *                  - NEFT
 *                  - RTGS
 *                  - UPI
 *                  - BANK_DEPOSIT
 *                 example: UPI
 *               thirdPartyAgencyId:
 *                 type: string
 *               amount:
 *                 type: number
 *               transactionRefNo:
 *                 type: string
 *                 description: NEFT/RTGS/UPI/BANK_DEPOSIT reference number
 *                 example: UPI123456789
 *               referenceNo:
 *                 type: string
 *                 description: Reference number for CHEQUE / DD transactions
 *                 example: CHQ123456
 *               remarks:
 *                 type: string
 *
 *     responses:
 *       200:
 *         description: Transaction updated successfully
 */
router.patch(
    "/update/:transactionId",
    checkPermission("TRANSACTION:WRITE"),
    TransactionController.updateTransaction
);


/**
 * @openapi
 * /api/transactions/{transactionId}/approve:
 *   patch:
 *     summary: Approve Transaction
 *     tags:
 *       - Transactions
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: transactionId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Transaction approved successfully
 */
router.patch(
    "/:transactionId/approve",
    checkPermission("TRANSACTION:APPROVE"),
    TransactionController.approveTransaction
);


/**
 * @openapi
 * /api/transactions/{transactionId}/reject:
 *   patch:
 *     summary: Reject Transaction
 *     tags:
 *       - Transactions
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: transactionId
 *         required: true
 *         schema:
 *           type: string
 *
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               remarks:
 *                 type: string
 *
 *     responses:
 *       200:
 *         description: Transaction rejected successfully
 */
router.patch(
    "/:transactionId/reject",
    checkPermission("TRANSACTION:APPROVE"),
    TransactionController.rejectTransaction
);



/**
 * @openapi
 * /api/transactions/preview-fifo:
 *   post:
 *     summary: Preview FIFO Invoice Allocation
 *     description: |
 *       Generates a FIFO allocation preview for a Lumpsum Settlement without creating any transaction.
 *
 *       The API simulates exactly how invoices will be settled on transaction approval.
 *
 *       - Oldest invoices are settled first (FIFO)
 *       - Fully settled invoices are returned
 *       - Partially settled invoice is returned
 *       - Remaining outstanding is calculated
 *       - Preview is generated for both the Primary Agency and Third Party Agency
 *
 *       This endpoint is intended to be called whenever the user enters a lump sum amount.
 *
 *     tags:
 *       - Transactions
 *
 *     security:
 *       - bearerAuth: []
 *
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - primaryAgencyId
 *               - thirdPartyAgencyId
 *               - branchId
 *               - direction
 *               - amount
 *             properties:
 *               primaryAgencyId:
 *                 type: string
 *                 example: "agency_primary_id"
 *
 *               thirdPartyAgencyId:
 *                 type: string
 *                 example: "agency_third_party_id"
 *
 *               branchId:
 *                 type: string
 *                 example: "branch_id"
 *
 *               direction:
 *                 type: string
 *                 enum:
 *                   - INWARD
 *                   - OUTWARD
 *                 example: INWARD
 *
 *               amount:
 *                 type: number
 *                 example: 10000
 *
 *     responses:
 *       200:
 *         description: FIFO allocation preview generated successfully
 *
 *       400:
 *         description: Invalid request or insufficient outstanding
 *
 *       401:
 *         description: Unauthorized
 */

router.post(
    "/preview-fifo",
    checkPermission("TRANSACTION:VIEW"),
    TransactionController.previewFIFOAllocation
);

export default router;
