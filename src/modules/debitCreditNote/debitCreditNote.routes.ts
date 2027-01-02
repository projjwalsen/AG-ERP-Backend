import { Router } from "express";
import * as controller from "./debitCreditNote.controller";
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
    checkPermission("DRCR_NOTE:VIEW"),
    ListKpis.noteKpis
);

/** "Created Debit/Credit Note PDN/..." — approve may answer with a PDF
 *  instead of JSON, in which case the default description is used. */
const noteDescription = (verb: string) => ({ responseBody }: any) => {
    const noteNo = responseBody?.data?.note?.noteNo;
    return typeof noteNo === "string" && noteNo
        ? `${verb} Debit/Credit Note ${noteNo}`
        : undefined;
};


/**
 * ============================================================
 * GET INVOICES FOR DEBIT / CREDIT NOTE
 * ============================================================
 */

/**
 * @openapi
 * /api/debit-credit-notes/invoices:
 *   get:
 *     summary: List Sale/Purchase invoices for Debit/Credit Note selection
 *     description: >
 *       Returns approved Sale or Purchase invoices for the selected agency.
 *       Invoices are returned irrespective of whether they are PAID,
 *       PARTIALLY PAID, or UNPAID.
 *     tags:
 *       - Debit Credit Notes
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: query
 *         name: agencyId
 *         required: false
 *         schema:
 *           type: string
 *         description: Agency whose invoices should be returned
 *
 *       - in: query
 *         name: branchId
 *         required: false
 *         schema:
 *           type: string
 *         description: Optional branch filter
 *
 *       - in: query
 *         name: sourceType
 *         required: true
 *         schema:
 *           type: string
 *           enum:
 *             - SALE
 *             - PURCHASE
 *         description: Determines whether Sale or Purchase invoices are returned
 *
 *       - in: query
 *         name: search
 *         required: false
 *         schema:
 *           type: string
 *         description: Search invoices by invoice number or supported invoice fields
 *
 *     responses:
 *       200:
 *         description: Invoices retrieved successfully
 *       400:
 *         description: Invalid request
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 */
router.get(
    "/invoices",
    checkPermission("DRCR_NOTE:VIEW"),
    controller.getAgencyInvoices
);


/**
 * ============================================================
 * CREATE DEBIT / CREDIT NOTE
 * ============================================================
 */

/**
 * @openapi
 * /api/debit-credit-notes:
 *   post:
 *     summary: Create Debit/Credit Note draft
 *     description: >
 *       Creates a Debit or Credit Note. Linking a Sale/Purchase invoice via
 *       saleId/purchaseId is optional — omit for accounting-only notes so
 *       existing unlinked notes remain valid. When an invoice id is provided,
 *       it must be APPROVED and match agency/branch. Creating the draft does
 *       not modify the original invoice grand total and does not post
 *       accounting effects until approval. UI creates (no importKey) compute
 *       totalAmount from taxableAmount + cgstAmount + sgstAmount + igstAmount;
 *       particulars may be description-only. Imports with importKey keep
 *       totalAmount = sum(particulars.amount).
 *     tags:
 *       - Debit Credit Notes
 *     security:
 *       - cookieAuth: []
 *
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - type
 *               - sourceType
 *               - agencyId
 *               - branchId
 *               - particulars
 *
 *             properties:
 *
 *               type:
 *                 type: string
 *                 enum:
 *                   - DEBIT_NOTE
 *                   - CREDIT_NOTE
 *                 example: DEBIT_NOTE
 *
 *               sourceType:
 *                 type: string
 *                 enum:
 *                   - SALE
 *                   - PURCHASE
 *                 example: PURCHASE
 *
 *               agencyId:
 *                 type: string
 *                 example: 550e8400-e29b-41d4-a716-446655440000
 *
 *               branchId:
 *                 type: string
 *                 example: 083b75b6-b332-4a0a-8355-3f7bccebbd64
 *
 *               saleId:
 *                 type: string
 *                 nullable: true
 *                 description: >
 *                   Optional when sourceType is SALE. Set to track this note
 *                   against a specific approved sale invoice; omit for
 *                   unlinked / accounting-only notes.
 *
 *               purchaseId:
 *                 type: string
 *                 nullable: true
 *                 description: >
 *                   Optional when sourceType is PURCHASE. Set to track this
 *                   note against a specific approved purchase invoice; omit
 *                   for unlinked / accounting-only notes.
 *
 *               noteDate:
 *                 type: string
 *                 format: date-time
 *                 example: 2026-07-30T10:00:00.000Z
 *
 *               narration:
 *                 type: string
 *                 example: Adjustment against transportation charges
 *
 *               gstPercent:
 *                 type: number
 *                 format: double
 *                 example: 18
 *                 description: >
 *                   GST rate percent. Frontend chooses IGST vs CGST/SGST split
 *                   and sends the matching tax amount fields.
 *
 *               taxableAmount:
 *                 type: number
 *                 format: double
 *                 example: 10000
 *                 description: Required for UI creates (no importKey). Used with GST fields for totalAmount.
 *
 *               cgstAmount:
 *                 type: number
 *                 format: double
 *                 example: 900
 *
 *               sgstAmount:
 *                 type: number
 *                 format: double
 *                 example: 900
 *
 *               igstAmount:
 *                 type: number
 *                 format: double
 *                 example: 0
 *                 description: Set when IGST applies; then cgstAmount/sgstAmount should be 0.
 *
 *               particulars:
 *                 type: array
 *                 minItems: 1
 *                 items:
 *                   type: object
 *                   required:
 *                     - description
 *                   properties:
 *                     description:
 *                       type: string
 *                       example: Additional Transportation Cost
 *                     amount:
 *                       type: number
 *                       format: double
 *                       minimum: 0
 *                       example: 3000
 *                       description: >
 *                         Required for imports (importKey). Optional for UI creates;
 *                         when omitted, backend fills line amount from tax total.
 *                     entryType:
 *                       type: string
 *                       enum: [DEBIT, CREDIT]
 *                       description: Optional per-line accounting side. If omitted, the note's legacy/default side is used.
 *
 *           examples:
 *
 *             purchaseDebitNoteUi:
 *               summary: UI Debit Note against Purchase (tax-based total)
 *               value:
 *                 type: DEBIT_NOTE
 *                 sourceType: PURCHASE
 *                 agencyId: 550e8400-e29b-41d4-a716-446655440000
 *                 branchId: 083b75b6-b332-4a0a-8355-3f7bccebbd64
 *                 purchaseId: 1fca2345-1234-4567-8901-123456789abc
 *                 noteDate: 2026-07-30T10:00:00.000Z
 *                 narration: Damaged goods adjustment
 *                 gstPercent: 18
 *                 taxableAmount: 10000
 *                 cgstAmount: 900
 *                 sgstAmount: 900
 *                 igstAmount: 0
 *                 particulars:
 *                   - description: Damaged Goods
 *                   - description: Quantity Shortage
 *
 *             saleCreditNoteIgst:
 *               summary: UI Credit Note against Sale (IGST)
 *               value:
 *                 type: CREDIT_NOTE
 *                 sourceType: SALE
 *                 agencyId: 550e8400-e29b-41d4-a716-446655440000
 *                 branchId: 083b75b6-b332-4a0a-8355-3f7bccebbd64
 *                 saleId: 2fca2345-1234-4567-8901-123456789abc
 *                 noteDate: 2026-07-30T10:00:00.000Z
 *                 narration: Post invoice discount
 *                 gstPercent: 18
 *                 taxableAmount: 10000
 *                 cgstAmount: 0
 *                 sgstAmount: 0
 *                 igstAmount: 1800
 *                 particulars:
 *                   - description: Discount Adjustment
 *
 *     responses:
 *       201:
 *         description: >
 *           Debit/Credit Note draft created successfully.
 *           UI creates (no importKey) set totalAmount = taxableAmount + cgstAmount + sgstAmount + igstAmount.
 *           Imports (importKey) keep totalAmount = sum(particulars.amount).
 *       400:
 *         description: Invalid payload or invoice/agency mismatch
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Invoice or agency not found
 */
router.post(
    "/",
    checkPermission("DRCR_NOTE:WRITE"),
    auditLog({ module: "DRCR_NOTE", operation: "CREATE", entityType: "DebitCreditNote", entityLabel: "Debit/Credit Note", describe: noteDescription("Created") }),
    controller.createNote
);


/**
 * ============================================================
 * LIST DEBIT / CREDIT NOTES
 * ============================================================
 */

/**
 * @openapi
 * /api/debit-credit-notes:
 *   get:
 *     summary: List Debit/Credit Notes
 *     description: >
 *       Returns paginated Debit and Credit Notes with optional filters
 *       for agency, branch, invoice, source type, note type, and status.
 *     tags:
 *       - Debit Credit Notes
 *     security:
 *       - cookieAuth: []
 *
 *     parameters:
 *
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 10
 *
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Search note number, invoice, agency, branch, narration, or particulars.
 *
 *       - in: query
 *         name: agencyId
 *         schema:
 *           type: string
 *
 *       - in: query
 *         name: branchId
 *         schema:
 *           type: string
 *
 *       - in: query
 *         name: saleId
 *         schema:
 *           type: string
 *         description: Filter notes belonging to a Sale invoice
 *
 *       - in: query
 *         name: purchaseId
 *         schema:
 *           type: string
 *         description: Filter notes belonging to a Purchase invoice
 *
 *       - in: query
 *         name: sourceType
 *         schema:
 *           type: string
 *           enum:
 *             - SALE
 *             - PURCHASE
 *
 *       - in: query
 *         name: type
 *         schema:
 *           type: string
 *           enum:
 *             - DEBIT_NOTE
 *             - CREDIT_NOTE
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
 *     responses:
 *       200:
 *         description: Debit/Credit Notes retrieved successfully
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 */
router.get(
    "/",
    checkPermission("DRCR_NOTE:VIEW"),
    controller.listNotes
);


/**
 * ============================================================
 * GET NOTE BY ID
 * ============================================================
 */

/**
 * @openapi
 * /api/debit-credit-notes/{noteId}:
 *   get:
 *     summary: Get Debit/Credit Note by ID
 *     tags:
 *       - Debit Credit Notes
 *     security:
 *       - cookieAuth: []
 *
 *     parameters:
 *       - in: path
 *         name: noteId
 *         required: true
 *         schema:
 *           type: string
 *
 *     responses:
 *       200:
 *         description: Debit/Credit Note retrieved successfully
 *       404:
 *         description: Debit/Credit Note not found
 */
router.get(
    "/:noteId",
    checkPermission("DRCR_NOTE:VIEW"),
    controller.getNoteById
);

/**
 * @openapi
 * /api/debit-credit-notes/{noteId}:
 *   patch:
 *     summary: Update pending Debit/Credit Note draft
 *     description: >
 *       Updates a PENDING Debit/Credit Note. Approved or rejected notes cannot
 *       be edited. Amount rules match create — UI notes (no importKey) use
 *       taxableAmount + cgstAmount + sgstAmount + igstAmount for totalAmount;
 *       imported notes (importKey) keep particulars-based totals.
 *     tags:
 *       - Debit Credit Notes
 *     security:
 *       - cookieAuth: []
 *
 *     parameters:
 *       - in: path
 *         name: noteId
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
 *               type:
 *                 type: string
 *                 enum: [DEBIT_NOTE, CREDIT_NOTE]
 *               sourceType:
 *                 type: string
 *                 enum: [SALE, PURCHASE]
 *               agencyId:
 *                 type: string
 *               branchId:
 *                 type: string
 *               saleId:
 *                 type: string
 *                 nullable: true
 *               purchaseId:
 *                 type: string
 *                 nullable: true
 *               noteDate:
 *                 type: string
 *                 format: date-time
 *               narration:
 *                 type: string
 *                 nullable: true
 *               gstPercent:
 *                 type: number
 *                 format: double
 *               taxableAmount:
 *                 type: number
 *                 format: double
 *               cgstAmount:
 *                 type: number
 *                 format: double
 *               sgstAmount:
 *                 type: number
 *                 format: double
 *               igstAmount:
 *                 type: number
 *                 format: double
 *               particulars:
 *                 type: array
 *                 minItems: 1
 *                 items:
 *                   type: object
 *                   required: [description]
 *                   properties:
 *                     description:
 *                       type: string
 *                     amount:
 *                       type: number
 *                       format: double
 *                     entryType:
 *                       type: string
 *                       enum: [DEBIT, CREDIT]
 *           examples:
 *             updateSaleCreditNote:
 *               summary: Update pending UI credit note tax amounts
 *               value:
 *                 gstPercent: 18
 *                 taxableAmount: 10000
 *                 cgstAmount: 900
 *                 sgstAmount: 900
 *                 igstAmount: 0
 *                 particulars:
 *                   - description: Discount Adjustment
 *
 *     responses:
 *       200:
 *         description: Debit/Credit Note updated successfully
 *       400:
 *         description: Invalid payload or note is not pending
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Debit/Credit Note not found
 */
router.patch(
    "/:noteId",
    checkPermission("DRCR_NOTE:WRITE"),
    auditLog({ module: "DRCR_NOTE", operation: "UPDATE", entityType: "DebitCreditNote", entityLabel: "Debit/Credit Note", describe: noteDescription("Updated") }),
    controller.updateNote
);

/**
 * @openapi
 * /api/debit-credit-notes/{noteId}/pdf:
 *   get:
 *     summary: View or download approved Debit/Credit Note PDF
 *     tags:
 *       - Debit Credit Notes
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: path
 *         name: noteId
 *         required: true
 *         schema:
 *           type: string
 *
 *       - in: query
 *         name: download
 *         required: false
 *         description: Set true to download the PDF. Defaults to inline view.
 *         schema:
 *           type: boolean
 *           default: false
 *
 *     responses:
 *       200:
 *         description: Debit/Credit Note PDF
 *         content:
 *           application/pdf:
 *             schema:
 *               type: string
 *               format: binary
 *
 *       400:
 *         description: Debit/Credit Note is not approved
 *
 *       404:
 *         description: Debit/Credit Note not found
 *
 *       409:
 *         description: Accounting voucher missing
 */
router.get(
    "/:noteId/pdf",
    checkPermission("DRCR_NOTE:VIEW"),
    controller.getNotePdf
);



/**
 * ============================================================
 * APPROVE NOTE
 * ============================================================
 */

/**
 * @openapi
 * /api/debit-credit-notes/{noteId}/approve:
 *   patch:
 *     summary: Approve Debit/Credit Note
 *     description: >
 *       Approves the note and posts its accounting effects.
 *       The original Sale/Purchase grandTotal remains unchanged.
 *       The approved note affects the settlement position,
 *       AgencyOutstanding and agency ledger/accounting records
 *       according to the Debit/Credit Note type and source.
 *     tags:
 *       - Debit Credit Notes
 *     security:
 *       - cookieAuth: []
 *
 *     parameters:
 *       - in: path
 *         name: noteId
 *         required: true
 *         schema:
 *           type: string
 *
 *     responses:
 *       200:
 *         description: Debit/Credit Note approved successfully
 *       400:
 *         description: Note cannot be approved
 *       404:
 *         description: Debit/Credit Note not found
 */
router.patch(
    "/:noteId/approve",
    checkPermission("DRCR_NOTE:APPROVE"),
    auditLog({ module: "DRCR_NOTE", operation: "APPROVE", entityType: "DebitCreditNote", entityLabel: "Debit/Credit Note", describe: noteDescription("Approved") }),
    controller.approveNote
);

/**
 * Approve all pending accounting-only notes without a purchase invoice.
 * Uses the normal approval workflow so vouchers, outstanding, ledgers and
 * trial-balance reports are updated consistently.
 */
router.patch(
    "/approve-pending-without-purchase",
    checkPermission("DRCR_NOTE:APPROVE"),
    controller.approvePendingWithoutPurchase
);

/**
 * @openapi
 * /api/debit-credit-notes/repair-approved-without-voucher:
 *   patch:
 *     summary: Repair approved Debit/Credit Notes without vouchers
 *     description: >
 *       Finds approved Debit/Credit Notes whose voucherId is null and posts
 *       their accounting entries through the normal ledger workflow. This
 *       makes the notes visible in ledgers, Trial Balance, and other reports.
 *       Notes without an agency are posted to the branch suspense ledger.
 *       The operation is idempotent and does not require a request body.
 *     tags:
 *       - Debit Credit Notes
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: false
 *       description: No request payload is required.
 *       content: {}
 *     responses:
 *       200:
 *         description: Repair completed. Individual failures are returned in the response.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 message:
 *                   type: string
 *                 data:
 *                   type: object
 *                   properties:
 *                     total:
 *                       type: integer
 *                       example: 3
 *                     repaired:
 *                       type: integer
 *                       example: 3
 *                     failed:
 *                       type: integer
 *                       example: 0
 *                     repairedIds:
 *                       type: array
 *                       items:
 *                         type: string
 *                         format: uuid
 *                     failures:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           id:
 *                             type: string
 *                             format: uuid
 *                           error:
 *                             type: string
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: DRCR_NOTE:APPROVE permission is required
 */
router.patch(
    "/repair-approved-without-voucher",
    checkPermission("DRCR_NOTE:APPROVE"),
    controller.repairApprovedNotesWithoutVoucher
);


/**
 * ============================================================
 * REJECT NOTE
 * ============================================================
 */

/**
 * @openapi
 * /api/debit-credit-notes/{noteId}/reject:
 *   patch:
 *     summary: Reject Debit/Credit Note
 *     description: Rejects a pending Debit/Credit Note without posting accounting effects.
 *     tags:
 *       - Debit Credit Notes
 *     security:
 *       - cookieAuth: []
 *
 *     parameters:
 *       - in: path
 *         name: noteId
 *         required: true
 *         schema:
 *           type: string
 *
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               remarks:
 *                 type: string
 *                 example: Adjustment amount requires correction
 *
 *     responses:
 *       200:
 *         description: Debit/Credit Note rejected successfully
 *       400:
 *         description: Note cannot be rejected
 *       404:
 *         description: Debit/Credit Note not found
 */
router.patch(
    "/:noteId/reject",
    checkPermission("DRCR_NOTE:APPROVE"),
    auditLog({ module: "DRCR_NOTE", operation: "REJECT", entityType: "DebitCreditNote", entityLabel: "Debit/Credit Note", describe: noteDescription("Rejected") }),
    controller.rejectNote
);

export default router;
