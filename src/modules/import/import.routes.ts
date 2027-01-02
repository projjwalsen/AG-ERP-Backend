import { Request, RequestHandler, Router } from "express";
import { ApiError } from "../../core/middleware/errorHandler";
import { RBACService } from "../rbac/rbac.service";
import { authMiddleware, checkPermission } from "../../core/middleware/auth";
import { importExcel } from "./multer.import";
import { auditLog } from "../accessLog";
import {
    downloadImportErrorReport,
    importAgencyWorkbook,
    importJournalWorkbook,
    importOpeningBalanceJournalWorkbook,
    reconcileTdsAssetsWorkbook,
    reconcileAgencyLedgerWorkbook,
    unlinkExtraAgencyLedgerVouchers,
    importTrialBalanceLedgerVouchers,
    reconcilePaymentVoucherRegister,
    listPaymentVoucherSubgroupIssues,
    importInwardDebitCreditNoteWorkbook,
    importProductWorkbook,
    importWorkbook
} from "./import.controller";

const router = Router();

const IMPORT_MODULES = ["PRODUCT", "AGENCY", "PURCHASE", "SALE", "TRANSACTION", "DRCR_NOTE", "JOURNAL", "LEDGER"];

/** An import needs WRITE on every module it creates records in. */
const requireImportType = (modulesOf: (req: Request) => string[]): RequestHandler => async (req, res, next) => {
    try {
        for (const module of modulesOf(req)) {
            if (!(await RBACService.hasPermission((req as any).user.id, `${module}:WRITE`))) {
                throw new ApiError("Forbidden: You don't have permission to perform this action", 403);
            }
        }
        next();
    } catch (error) {
        next(error);
    }
};

/**
 * @openapi
 * /api/migration/import/trial-balance-ledger-vouchers:
 *   post:
 *     summary: Reconcile voucher rows for a trial balance ledger
 *     description: Upload a Tally ledger statement for any Trial Balance ledger. The response includes the ledger category path and per-row exists, missing, or ambiguous status, plus extra system postings absent from the workbook. Voucher numbers already present elsewhere are reported as ambiguous with their existing ledger posting. accept=true creates only missing dated PAYMENT, RECEIPT, or JOURNAL vouchers. allowUnlink=true requires a matching ledger name in the workbook header and reassigns an extra posting only when the voucher is balanced, has exactly two ledger entries, and has a unique opposite counter-ledger; opening balances and source-linked sales, purchases, and notes are never unlinked through this endpoint. Unsafe extras are returned as needs_review. Run accept and allowUnlink in separate requests. The counter-ledger is inferred from Particulars for each row when available; offsetLedgerName overrides the inferred offset for all missing rows.
 *     tags: [Import]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [file, ledgerName]
 *             properties:
 *               file: { type: string, format: binary }
 *               ledgerName: { type: string, example: "HDFC BANK 160603957 COMM. VEH. MH43CK6521" }
 *               accept: { type: boolean, default: false }
 *               allowUnlink: { type: boolean, default: false, description: Preview extras by default; true reassigns only safe extra postings to their unique counter-ledger. }
 *               offsetLedgerName: { type: string, description: Optional override for the balancing ledger; inferred from workbook Particulars when available. }
 *               branchId: { type: string }
 *     responses:
 *       200: { description: Preview or import result with per-voucher status. }
 *       400: { description: Invalid workbook, ledger, or request. }
 */
router.post(
    "/import/trial-balance-ledger-vouchers",
    authMiddleware,
    checkPermission("LEDGER:WRITE"),
    importExcel.single("file"),
    importTrialBalanceLedgerVouchers
);

/**
 * @openapi
 * /api/migration/import/payment-vouchers/reconcile:
 *   post:
 *     summary: Reconcile a Payment Voucher register
 *     description: Preview vouchers and subgroup paths from the uploaded Tally register. Set entry=true to create validated missing vouchers. repairPostingIssues=true previews balanced row-level repairs; add repairExisting=true to apply eligible remaps, missing rows, and amount corrections. For ambiguous exact-path candidates, set repairAmbiguous=true and provide ledgerMappings selecting an eligible candidate ID. Run entry separately.
 *     tags: [Import]
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [file]
 *             properties:
 *               file: { type: string, format: binary }
 *               branchId: { type: string }
 *               entry: { type: boolean, default: false }
 *               enable: { type: boolean, description: Alias for entry. }
 *               repairExisting: { type: boolean, default: false, description: Apply validated repairs to existing vouchers. Without repairPostingIssues, only ledgerId remaps are applied. }
 *               repairAmbiguous: { type: boolean, default: false, description: Requires ledgerMappings. Selects an exact-path candidate for preview or repair only when the chosen ledgerId is in that row's candidates. }
 *               ledgerMappings: { type: string, description: 'JSON object mapping full Excel paths to candidate ledger IDs. Join path names with >.' }
 *               repairPostingIssues: { type: boolean, default: false, description: Preview posting repairs; combine with repairExisting=true to apply. Adds or corrects rows only when every workbook row maps uniquely, no extra system entries or Journals remain, and projected debit and credit totals match the balanced workbook voucher. }
 *               stream: { type: boolean, default: true, description: Streams progress and non-clean voucher results; set false to use a single JSON response. }
 *               includeCorrectVouchers: { type: boolean, default: false, description: Include every already-correct voucher in the response. By default only vouchers needing attention are returned. }
 *     responses:
 *       200: { description: Per-voucher reconciliation results. }
 *       400: { description: Invalid workbook, unbalanced voucher, or request. }
 */
router.post(
    "/import/payment-vouchers/reconcile",
    authMiddleware,
    checkPermission("TRANSACTION:WRITE"),
    importExcel.single("file"),
    reconcilePaymentVoucherRegister
);

/**
 * @openapi
 * /api/migration/import/payment-vouchers/subgroup-issues:
 *   post:
 *     summary: List existing Payment vouchers with subgroup issues
 *     description: Upload the same Payment register used for reconciliation. Returns only mismatch rows; correctSubGroup rows are excluded. Optional comma-separated status filter accepts ledgerPathNotFound, postingMissing, ledgerPathAmbiguous, and wrongSubGroup. This endpoint is read-only.
 *     tags: [Import]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [file]
 *             properties:
 *               file: { type: string, format: binary }
 *               branchId: { type: string }
 *               status: { type: string, description: Optional comma-separated mismatch statuses. Defaults to all four mismatch statuses. }
 *     responses:
 *       200: { description: Existing vouchers with subgroup reconciliation issues. }
 *       400: { description: Invalid workbook or request. }
 */
router.post(
    "/import/payment-vouchers/subgroup-issues",
    authMiddleware,
    checkPermission("TRANSACTION:WRITE"),
    importExcel.single("file"),
    listPaymentVoucherSubgroupIssues
);

/**
 * @openapi
 * /api/migration/import:
 *   post:
 *     summary: Import Purchase or Sale Register
 *     description: |
 *       Upload a Purchase Register or Sale Register Excel file exported from Tally.
 *
 *       The importer automatically:
 *
 *       - Creates Agencies if not found
 *       - Creates Products if not found
 *       - Creates Branches if not found
 *       - Imports Purchase or Sale vouchers
 *       - Imports Transport details
 *       - Creates Inventory Batches for Purchases
 *       - Consumes Inventory FIFO for Sales
 *       - Ignores RCM Purchase vouchers
 *
 *     tags:
 *       - Import
 *
 *     security:
 *       - bearerAuth: []
 *
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required:
 *               - file
 *               - type
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *                 description: Purchase Register or Sale Register Excel (.xlsx/.xls)
 *
 *               type:
 *                 type: string
 *                 enum:
 *                   - PURCHASE
 *                   - SALE
 *                 description: Type of register being imported.
 * 
 *               fromDate:
 *                type: date
 *                format: date
 *                description: Start date for filtering vouchers.
 *
 *               toDate:
 *                type: date
 *                format: date
 *                description: End date for filtering vouchers.
 *
 *     responses:
 *       200:
 *         description: Import completed.
 *
 *       400:
 *         description: Invalid file or invalid import type.
 *
 *       401:
 *         description: Unauthorized.
 *
 *       500:
 *         description: Internal server error.
 */

router.post(
    "/import",
    authMiddleware,
    auditLog({ module: "IMPORT", operation: "IMPORT", entityType: "Workbook", entityLabel: "Excel data" }),
    importExcel.single("file"),
    // The type is a form field, so it is only readable once the upload is parsed.
    requireImportType((req) => [String(req.body?.type).toUpperCase() === "SALE" ? "SALE" : "PURCHASE"]),
    importWorkbook
)

/**
 * @openapi
 * /api/migration/import/error-report/{reportId}:
 *   get:
 *     summary: Download Import Error Report
 *     description: |
 *       Downloads an Excel report containing failed purchase, sale, journal,
 *       or transaction-import rows.
 *       The report preserves the original import columns and adds Import Error,
 *       Error Code, and Error Meta columns.
 *
 *       Reports are stored temporarily and expire after 24 hours.
 *     tags:
 *       - Import
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: reportId
 *         required: true
 *         description: Error report identifier returned in the completed import event.
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Sale import error report Excel file.
 *         content:
 *           application/vnd.openxmlformats-officedocument.spreadsheetml.sheet:
 *             schema:
 *               type: string
 *               format: binary
 *       401:
 *         description: Unauthorized.
 *       404:
 *         description: Report not found or expired.
 */
router.get(
    "/import/error-report/:reportId",
    authMiddleware,
    checkPermission(...IMPORT_MODULES.map((module) => `${module}:WRITE`)),
    downloadImportErrorReport
);


/**
 * @openapi
 * /api/migration/product:
 *   post:
 *     tags:
 *       - Import
 *     summary: Import Product Master Excel
 *     description: Imports Product Master opening stock from an Excel file.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required:
 *               - file
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *     responses:
 *       200:
 *         description: Product Master imported successfully.
 *       400:
 *         description: Invalid request.
 *       401:
 *         description: Unauthorized.
 *       500:
 *         description: Internal server error.
 */



router.post(

    "/product",

    authMiddleware,

    checkPermission("PRODUCT:WRITE"),
    auditLog({ module: "IMPORT", operation: "IMPORT", entityType: "Product", entityLabel: "Products" }),

    importExcel.single("file"),

    importProductWorkbook

);


/**
 * @openapi
 * /api/migration/agency:
 *   post:
 *     summary: Import Agency Master
 *     description: |
 *       Upload a Sundry Debtors or Sundry Creditors Excel exported from Tally.
 *
 *       The importer automatically:
 *
 *       - Creates Agencies if they do not exist
 *       - Updates existing Agencies based on GSTIN or Agency Name
 *       - Updates Agency Master information
 *       - Updates Ledger Opening Balance
 *       - Skips duplicate agencies within the same import
 *       - Streams import progress using Server-Sent Events (SSE)
 *
 *       Supported Excel Sources:
 *
 *       - Sundry Debtors
 *       - Sundry Creditors
 *
 *       Notes:
 *
 *       - Agency Name is read from the **Particulars** column.
 *       - GSTIN, PAN and Address are imported when available.
 *       - Agencies having no Opening Balance are ignored.
 *       - This import only creates/updates Agency Masters and Opening Balances.
 *       - No Purchase, Sale, Inventory, Transaction or Voucher is created.
 *
 *     tags:
 *       - Import
 *
 *     security:
 *       - bearerAuth: []
 *
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required:
 *               - file
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *                 description: Sundry Debtors or Sundry Creditors Excel (.xls/.xlsx)
 *
 *     responses:
 *       200:
 *         description: Agency Master imported successfully.
 *
 *       400:
 *         description: Excel file is missing or invalid.
 *
 *       401:
 *         description: Unauthorized.
 *
 *       500:
 *         description: Internal server error.
 */

router.post(
    "/agency",
    authMiddleware,
    checkPermission("AGENCY:WRITE"),
    auditLog({ module: "IMPORT", operation: "IMPORT", entityType: "Agency", entityLabel: "Agencies" }),
    importExcel.single("file"),
    importAgencyWorkbook
);


/**
 * @openapi
 * /api/migration/import/journal:
 *   post:
 *     summary: Import Journal Register
 *     description: |
 *       Upload a Journal Register Excel file exported from Tally,
 *       or a hierarchical ledger extract with Journal Group / Sub Group /
 *       Ledger / Account Name / Debit / Credit (e.g. Duties & Taxes).
 *
 *       The importer automatically:
 *
 *       - Reads the Journal Register worksheet
 *       - For ledger extracts, posts every row (including Opening Balance,
 *         Purchase, Tax Invoice, and Inward/Outward Debit/Credit Note sides)
 *         under Journal Group → Sub Group → Ledger / Account Name so Trial
 *         Balance shows the correct head
 *       - Also imports Inward/Outward Debit/Credit Note register rows when
 *         type=JOURNAL (not only TRANSACTION/BOTH)
 *       - Creates Journal Heads / ledgers if they do not exist
 *       - Creates Journal entries
 *       - Automatically approves imported Journals
 *       - Generates Accounting Vouchers and Ledger Entries
 *       - Reports import progress through Server-Sent Events (SSE)
 *
 *     tags:
 *       - Import
 *
 *     security:
 *       - bearerAuth: []
 *
 *     parameters:
 *       - in: query
 *         name: type
 *         required: false
 *         schema:
 *           type: string
 *           enum:
 *             - JOURNAL
 *             - TRANSACTION
 *             - BOTH
 *         description: Type of journal being imported.
 *
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required:
 *               - file
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *                 description: Journal Register Excel (.xlsx/.xls)
 * 
 *               fromDate:
 *                type: date
 *                format: date
 *                description: Start date for filtering journal vouchers.
 *
 *               toDate:
 *                type: date
 *                format: date
 *                description: End date for filtering journal vouchers.
 *
 *     responses:
 *       200:
 *         description: Journal import completed successfully.
 *
 *       400:
 *         description: Invalid Excel file or unsupported format.
 *
 *       401:
 *         description: Unauthorized.
 *
 *       500:
 *         description: Internal server error.
 */

router.post(
    "/import/journal",
    authMiddleware,
    requireImportType((req) => {
        const type = String(req.query.type || "JOURNAL").toUpperCase();
        return type === "BOTH" ? ["TRANSACTION", "JOURNAL"] : [type === "TRANSACTION" ? "TRANSACTION" : "JOURNAL"];
    }),
    auditLog({ module: "IMPORT", operation: "IMPORT", entityType: "Journal", entityLabel: "Journals" }),
    importExcel.single("file"),
    importJournalWorkbook
);

/** Import only opening balances from a Tally Trial Balance workbook. */
router.post(
    "/import/opening-balance-journals",
    authMiddleware,
    checkPermission("JOURNAL:WRITE"),
    auditLog({ module: "IMPORT", operation: "IMPORT", entityType: "Journal", entityLabel: "Opening balance journals" }),
    importExcel.single("file"),
    importOpeningBalanceJournalWorkbook
);

/**
 * @openapi
 * /api/migration/import/tds-assets/reconcile:
 *   post:
 *     summary: Reconcile TDS Assets journal vouchers
 *     description: >
 *       Upload an ER TD ID Report to move existing TDS Assets journal
 *       postings onto the matching agency Sundry Debtor ledger. Use
 *       dryRun=true to validate without changing data.
 *     tags:
 *       - Import
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: query
 *         name: dryRun
 *         required: false
 *         schema:
 *           type: boolean
 *           default: false
 *         description: Validate the workbook without applying changes.
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required:
 *               - file
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *                 description: ER TD ID Report Excel workbook.
 *     responses:
 *       200:
 *         description: TDS Assets reconciliation completed.
 *       400:
 *         description: Invalid workbook or unmatched voucher rows.
 *       401:
 *         description: Unauthorized.
 */
router.post(
    "/import/tds-assets/reconcile",
    authMiddleware,
    checkPermission("LEDGER:WRITE"),
    importExcel.single("file"),
    reconcileTdsAssetsWorkbook
);

/**
 * @openapi
 * /api/migration/import/agency-ledger/reconcile:
 *   post:
 *     summary: Reconcile an agency ledger workbook
 *     description: >
 *       Match the vouchers in an agency's Tally Ledger Account workbook to
 *       existing system vouchers and move a safely identified party posting
 *       to that agency's branch ledger. Missing or ambiguous vouchers are
 *       reported and are never created or guessed. Preview mode is the default;
 *       set apply=true to commit safe matches.
 *     tags:
 *       - Import
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: apply
 *         schema: { type: boolean, default: false }
 *         description: Apply safe reconciliation changes; defaults to preview only.
 *       - in: query
 *         name: branchId
 *         schema: { type: string }
 *         description: Required when the actor has access to all branches and the agency has multiple ledgers.
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [file, agencyName]
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *               agencyName:
 *                 type: string
 *               branchId:
 *                 type: string
 *               apply:
 *                 type: boolean
 *                 default: false
 *     responses:
 *       200:
 *         description: Preview or reconciliation result.
 *       400:
 *         description: Invalid workbook, agency, or branch.
 *       409:
 *         description: Reconciliation contains ambiguous rows; no changes applied.
 */
router.post(
    "/import/agency-ledger/reconcile",
    authMiddleware,
    checkPermission("LEDGER:WRITE"),
    importExcel.single("file"),
    reconcileAgencyLedgerWorkbook
);

/**
 * @openapi
 * /api/migration/import/agency-ledger/unlink-extras:
 *   post:
 *     summary: Preview or unlink extra Sundry Debtor credit postings
 *     description: >
 *       Compare credit postings on the named client's Sundry Debtor ledger
 *       with a Tally ledger workbook. The default is preview-only. Set
 *       allowUnlink=true to move safely paired extra postings off that debtor
 *       ledger while preserving balanced vouchers. Postings without one
 *       identifiable counter-entry are returned for review and left unchanged.
 *     tags:
 *       - Import
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: branchId
 *         schema: { type: string }
 *         description: Required for users with access to all branches when the agency has multiple ledgers.
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [file, agencyName]
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *               agencyName:
 *                 type: string
 *               branchId:
 *                 type: string
 *               allowUnlink:
 *                 type: boolean
 *                 default: false
 *     responses:
 *       200:
 *         description: Extra credit postings and unlink results.
 *       400:
 *         description: Invalid workbook, agency, or allowUnlink value.
 *       409:
 *         description: Agency or ledger changed during reconciliation.
 */
router.post(
    "/import/agency-ledger/unlink-extras",
    authMiddleware,
    checkPermission("LEDGER:WRITE"),
    auditLog({ module: "IMPORT", operation: "UPDATE", entityType: "AgencyLedger", entityLabel: "agency ledger extras" }),
    importExcel.single("file"),
    unlinkExtraAgencyLedgerVouchers
);

/**
 * @openapi
 * /api/migration/import/inward-debit-credit-notes:
 *   post:
 *     summary: Import inward and outward debit and credit notes
 *     description: >
 *       Upload an Excel workbook containing all four note types. Inward rows
 *       use sourceType PURCHASE and outward rows use sourceType SALE. The
 *       Purchase/Sale Invoice No. column is used to link each note to its
 *       approved source invoice. Each note is then approved through the
 *       Debit/Credit Note accounting workflow, which updates AgencyOutstanding
 *       and creates the party/adjustment ledger voucher entries. The Path
 *       column is persisted as categoryPath.
 *     tags:
 *       - Import
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required:
 *               - file
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *                 description: Excel file with Date, Particular, Voucher Type, Voucher No., Debit, Credit, and Path columns.
 *     responses:
 *       200:
 *         description: Import completed. Existing notes matching voucher number are skipped.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     total: { type: integer }
 *                     processed: { type: integer }
 *                     success: { type: integer }
 *                     skipped: { type: integer, description: Existing notes skipped by voucher number }
 *                     failed: { type: integer }
 *       400:
 *         description: Invalid workbook or note data.
 *       401:
 *         description: Unauthorized.
 */
router.post(
    "/import/inward-debit-credit-notes",
    authMiddleware,
    checkPermission("DRCR_NOTE:WRITE"),
    auditLog({ module: "IMPORT", operation: "IMPORT", entityType: "Journal", entityLabel: "Inward debit/credit notes" }),
    importExcel.single("file"),
    importInwardDebitCreditNoteWorkbook
);

export default router;
