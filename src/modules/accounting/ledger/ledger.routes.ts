import { Router } from "express";
import { 
    getLedgers, 
    getLedgerById, 
    getLedgerStatement, 
    setOpeningBalance, 
    getTrialBalance, 
    getLedgerGroups, 
    getLedgerByBranchId,
    getLedgerByAgencyId,
    getLedgerBySuspenseId,
    getCompanyLedger,
    getGSTLedger,
    classifyPurchaseVouchers,
    restorePurchaseVoucherClassifications,
    previewPurchaseVoucherClassification,
    getLedgerMappingTree,
    createLedgerMappingGroup,
    updateLedgerMappingGroup,
    deleteLedgerMappingGroup,
    moveLedgerMapping,
    createMappedLedger
} from "./ledger.controller";
import { authMiddleware, checkPermission } from "../../../core/middleware/auth";

const router = Router();

router.use(authMiddleware);

/**
 * @openapi
 * /api/ledgers/groups:
 *   get:
 *     summary: Get all hierarchical ledger groups
 *     description: Returns the complete accounting ledger group hierarchy including Assets, Liabilities, Income and Expenses groups.
 *     tags:
 *       - Ledgers
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Ledger groups fetched successfully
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
 *                   type: array
 *       401:
 *         description: Unauthorized
 */
router.get("/groups",checkPermission("LEDGER:VIEW", "PURCHASE_ORDER:WRITE", "SALES_ORDER:WRITE") ,getLedgerGroups);

/**
 * @openapi
 * /api/ledgers/mappings:
 *   get:
 *     summary: Read the full ledger mapping tree
 *     description: Returns parent groups, nested subgroups, leaf ledgers, full paths, categories, and distinct voucher counts.
 *     tags: [Ledgers]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: branchId
 *         schema: { type: string }
 *         description: Count vouchers for this branch and include its branch ledgers plus global ledgers.
 *       - in: query
 *         name: includeInactive
 *         schema: { type: boolean }
 *     responses:
 *       200:
 *         description: Ledger mapping tree
 */
router.get("/mappings", checkPermission("LEDGER:VIEW"), getLedgerMappingTree);

/** @openapi
 * /api/ledgers/mappings/groups:
 *   post:
 *     summary: Create a parent, subgroup, or category node
 *     tags: [Ledgers]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, nature]
 *             properties:
 *               name: { type: string, example: Bank OD A/c & CC A/c }
 *               parentId: { type: string, nullable: true }
 *               nature: { type: string, enum: [DEBIT, CREDIT] }
 *     responses:
 *       201: { description: Group created }
 */
router.post("/mappings/groups", checkPermission("LEDGER:WRITE"), createLedgerMappingGroup);
/** @openapi
 * /api/ledgers/mappings/groups/{groupId}:
 *   patch:
 *     summary: Rename or move a hierarchy group
 *     tags: [Ledgers]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: groupId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string }
 *               parentId: { type: string, nullable: true }
 *               nature: { type: string, enum: [DEBIT, CREDIT] }
 *     responses:
 *       200: { description: Group mapping updated }
 */
router.patch("/mappings/groups/:groupId", checkPermission("LEDGER:WRITE"), updateLedgerMappingGroup);
/** @openapi
 * /api/ledgers/mappings/groups/{groupId}:
 *   delete:
 *     summary: Delete an empty hierarchy group
 *     description: Groups with child groups or ledgers must first have those mappings moved.
 *     tags: [Ledgers]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: groupId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Empty group deleted }
 *       409: { description: Group still has linked groups or ledgers }
 */
router.delete("/mappings/groups/:groupId", checkPermission("LEDGER:WRITE"), deleteLedgerMappingGroup);
/** @openapi
 * /api/ledgers/mappings/ledgers:
 *   post:
 *     summary: Create a leaf ledger under a selected hierarchy group
 *     tags: [Ledgers]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, category, groupId]
 *             properties:
 *               name: { type: string }
 *               code: { type: string }
 *               category: { type: string, enum: [CUSTOMER, VENDOR, BANK, CASH, GST, SALES, PURCHASE, PRODUCT, SUSPENSE, ROUND_OFF, JOURNAL] }
 *               groupId: { type: string }
 *               branchId: { type: string }
 *               agencyId: { type: string }
 *               openingBalance: { type: number }
 *     responses:
 *       201: { description: Ledger created under the selected group }
 */
router.post("/mappings/ledgers", checkPermission("LEDGER:WRITE"), createMappedLedger);
/** @openapi
 * /api/ledgers/mappings/ledgers/{ledgerId}:
 *   patch:
 *     summary: Link or move a leaf ledger to another hierarchy group
 *     description: The target group must have the same debit or credit nature. A ledger cannot be left without a group.
 *     tags: [Ledgers]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: ledgerId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [groupId]
 *             properties:
 *               groupId: { type: string }
 *     responses:
 *       200: { description: Ledger moved; its vouchers and postings are preserved }
 *       409: { description: Duplicate ledger exists under the target group }
 */
router.patch("/mappings/ledgers/:ledgerId", checkPermission("LEDGER:WRITE"), moveLedgerMapping);


/**
 * @openapi
 * /api/ledgers/trial-balance:
 *   get:
 *     summary: Get Trial Balance Report
 *     description: Returns branch-wise or consolidated trial balance generated from all ledger postings.
 *     tags:
 *       - Ledgers
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: branchId
 *         schema:
 *           type: string
 *         description: Branch ID filter
 *       - in: query
 *         name: groupCode
 *         schema:
 *           type: string
 *         description: Ledger group code filter
 *       - in: query
 *         name: includeZero
 *         schema:
 *           type: boolean
 *         description: Include zero balance ledgers
 *     responses:
 *       200:
 *         description: Trial balance generated successfully
 *       401:
 *         description: Unauthorized
 */
router.get("/trial-balance", checkPermission("LEDGER:VIEW"), getTrialBalance);

/**
 * @openapi
 * /api/ledgers/get-all:
 *   get:
 *     summary: Get Ledger Masters
 *     description: Returns paginated ledger masters with filters by category, group and branch.
 *     tags:
 *       - Ledgers
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Search by ledger name, code, GSTIN or PAN
 *       - in: query
 *         name: category
 *         schema:
 *           type: string
 *           enum:
 *             - CUSTOMER
 *             - VENDOR
 *             - BANK
 *             - CASH
 *             - GST
 *             - SALES
 *             - PURCHASE
 *             - PRODUCT
 *             - SUSPENSE
 *         description: Ledger category
 *       - in: query
 *         name: view
 *         schema:
 *           type: string
 *           enum:
 *            - BRANCH
 *            - AGENCY
 *            - SUSPENSE
 *       - in: query
 *         name: branchId
 *         schema:
 *           type: string
 *         description: >
 *           Branch filter. For view=AGENCY, filters agency ledgers to this branch;
 *           when omitted, defaults to the Maharashtra branch.
 *       - in: query
 *         name: isActive
 *         schema:
 *           type: boolean
 *         description: Active status filter
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 25
 *       - in: query
 *         name: startDate
 *         schema:
 *           type: string
 *           format: date
 *       - in: query
 *         name: endDate
 *         schema:
 *           type: string
 *           format: date
 *     responses:
 *       200:
 *         description: Ledgers fetched successfully
 *       401:
 *         description: Unauthorized
 */
router.get("/get-all", checkPermission("LEDGER:VIEW"), getLedgers);

/**
 * @openapi
 * /api/ledgers/purchase-vouchers/classify/preview:
 *   post:
 *     summary: Audit vouchers currently counted under a Purchase hierarchy
 *     description: |
 *       Read-only endpoint. Lists Purchase vouchers, legacy mappings, and
 *       approved inward debit/credit notes that currently contribute to the
 *       requested Trial Balance category. It also reports requested voucher
 *       numbers that are missing or exist but are not classified there.
 *     tags:
 *       - Ledgers
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - path
 *             properties:
 *               path:
 *                 type: string
 *                 example: Purchase Accounts / IGST PURCHASE
 *               branchId:
 *                 type: string
 *               voucherNos:
 *                 type: array
 *                 items: { type: string }
 *                 description: Optional Tally voucher or Purchase invoice numbers to audit.
 *     responses:
 *       200:
 *         description: Classification audit returned successfully.
 *       400:
 *         description: Invalid hierarchy path.
 */
router.post(
    "/purchase-vouchers/classify/preview",
    checkPermission("LEDGER:VIEW"),
    previewPurchaseVoucherClassification
);

/**
 * @openapi
 * /api/ledgers/purchase-vouchers/classify:
 *   post:
 *     summary: Link existing Purchase vouchers to a Purchase Account hierarchy
 *     description: |
 *       Moves only the Purchase ledger lines of selected approved Purchase
 *       vouchers to the ledger represented by the supplied hierarchy path.
 *       Purchase, vendor, GST, transaction and note records are unchanged.
 *       Use `all: true` to classify every approved Purchase in the selected
 *       branch (or every branch for an ALL-access user).
 *     tags:
 *       - Ledgers
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - path
 *             properties:
 *               path:
 *                 type: string
 *                 example: Purchase Accounts / IGST PURCHASE
 *               branchId:
 *                 type: string
 *               purchaseIds:
 *                 type: array
 *                 items: { type: string }
 *               voucherIds:
 *                 type: array
 *                 items: { type: string }
 *               voucherNos:
 *                 type: array
 *                 items: { type: string }
 *                 description: Voucher numbers or Purchase invoice numbers.
 *               all:
 *                 type: boolean
 *                 example: false
 *     responses:
 *       200:
 *         description: Purchase vouchers classified successfully.
 *       400:
 *         description: Invalid hierarchy path or selector.
 *       404:
 *         description: No approved Purchase vouchers matched the selector.
 */
router.post(
    "/purchase-vouchers/classify",
    checkPermission("PURCHASE:WRITE"),
    classifyPurchaseVouchers
);

/**
 * @openapi
 * /api/ledgers/purchase-vouchers/classify/restore-by-type:
 *   post:
 *     summary: Restore Purchase Account categories from Purchase voucher types
 *     description: Moves only Purchase ledger entries back to the category
 *       represented by each Purchase.voucherType.
 *     tags:
 *       - Ledgers
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               branchId:
 *                 type: string
 *     responses:
 *       200:
 *         description: Purchase classifications restored successfully.
 */
router.post(
    "/purchase-vouchers/classify/restore-by-type",
    checkPermission("PURCHASE:WRITE"),
    restorePurchaseVoucherClassifications
);


/**
 * @openapi
 * /api/ledgers/company-ledger:
 *   get:
 *     summary: Company Ledger (Ashtavinayaka View)
 *     description: |
 *       Returns company level cashflow ledger from Ashtavinayaka's perspective.
 *
 *       This report is generated directly from APPROVED Transactions.
 *
 *       Features:
 *
 *       - All Approved Inward Transactions
 *       - All Approved Outward Transactions
 *       - Running Company Balance
 *       - Third Party Adjustments
 *       - Branch Filter
 *       - Date Range Filter
 *       - Excel Export
 *
 *       Third Party Example:
 *
 *       Tata Steel owes ₹5,000 to Ashtavinayaka.
 *
 *       Apex Technologies pays ₹5,000 on behalf of Tata Steel.
 *
 *       Ledger will show:
 *
 *       1. Income from Tata Steel
 *       2. Expense against Apex Technologies
 *
 *       This report is intended for Management / Directors.
 *
 *     tags:
 *       - Ledgers
 *
 *     security:
 *       - bearerAuth: []
 *
 *     parameters:
 *
 *       - in: query
 *         name: branchId
 *         required: false
 *         schema:
 *           type: string
 *           format: uuid
 *         example: 1548c22a-8751-4de9-8161-df6baad75d95
 *
 *       - in: query
 *         name: startDate
 *         required: false
 *         schema:
 *           type: string
 *           format: date
 *         example: 2026-06-01
 *
 *       - in: query
 *         name: endDate
 *         required: false
 *         schema:
 *           type: string
 *           format: date
 *         example: 2026-06-30
 *
 *       - in: query
 *         name: export
 *         required: false
 *         schema:
 *           type: boolean
 *         example: true
 * 
 *       - in: query
 *         name: page
 *         required: true
 *         schema:
 *           type: integer
 *           default: 1
 * 
 *       - in: query
 *         name: limit
 *         required: true
 *         schema:
 *           type: integer
 *           default: 10
 *
 *     responses:
 *       200:
 *         description: Company ledger generated successfully
 *
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               data:
 *                 company:
 *                   name: ASHTAVINAYAKA
 *
 *                 summary:
 *                   totalIncome: 250000
 *                   totalExpense: 180000
 *                   closingBalance: 70000
 *
 *                 entries:
 *                   - serialNo: 1
 *                     date: 22-Jun-2026
 *                     description: Amount received from Tata Steel Limited
 *                     income: 5000
 *                     expense: 0
 *                     balance: 5000
 *
 *                   - serialNo: 2
 *                     date: 22-Jun-2026
 *                     description: Amount paid by Apex Technologies on behalf of Tata Steel Limited
 *                     income: 0
 *                     expense: 5000
 *                     balance: 0
 *
 *       401:
 *         description: Unauthorized
 *
 *       403:
 *         description: Access denied
 */

router.get(
    "/company-ledger",
    checkPermission("LEDGER:VIEW"),
    getCompanyLedger
);

/**
 * @openapi
 * /api/ledgers/gst-ledger:
 *   get:
 *     summary: GST Ledger Register
 *     description: |
 *       Returns the complete GST Ledger Report for the selected period.
 *
 *       The report is generated from approved Purchase and Sale transactions
 *       and provides:
 *
 *       ### Input GST Ledger
 *       - GST paid on Purchases
 *       - Taxable Value
 *       - CGST
 *       - SGST
 *       - IGST
 *       - Total GST Credit Available
 *
 *       ### Output GST Ledger
 *       - GST collected on Sales
 *       - Taxable Value
 *       - CGST
 *       - SGST
 *       - IGST
 *       - Total GST Liability Generated
 *
 *       ### GST Liability Summary
 *       Calculates net GST payable after adjusting input tax credit.
 *
 *       Formula:
 *
 *       Net GST Payable = Output GST - Input GST
 *
 *       Supports:
 *       - Branch-wise filtering
 *       - Date range filtering
 *       - Excel export
 *
 *     tags:
 *       - Ledgers
 *
 *     security:
 *       - bearerAuth: []
 *
 *     parameters:
 *
 *       - in: query
 *         name: branchId
 *         required: false
 *         description: Branch ID for branch-specific GST ledger
 *         schema:
 *           type: string
 *           format: uuid
 *         example: 1548c22a-8751-4de9-8161-df6baad75d95
 *
 *       - in: query
 *         name: startDate
 *         required: false
 *         description: Report start date
 *         schema:
 *           type: string
 *           format: date
 *         example: 2026-06-01
 *
 *       - in: query
 *         name: endDate
 *         required: false
 *         description: Report end date
 *         schema:
 *           type: string
 *           format: date
 *         example: 2026-06-30
 *
 *       - in: query
 *         name: export
 *         required: false
 *         description: Export GST Ledger to Excel
 *         schema:
 *           type: boolean
 *         example: true
 *
 *     responses:
 *
 *       200:
 *         description: GST Ledger generated successfully
 *
 *       400:
 *         description: Invalid date range supplied
 *
 *       401:
 *         description: Unauthorized
 *
 *       403:
 *         description: Branch access denied
 *
 *       404:
 *         description: Branch not found
 *
 *       500:
 *         description: Internal server error
 */

router.get(
    "/gst-ledger",
    checkPermission("GST_LEDGER:VIEW"),
    getGSTLedger
)



/**
 * @openapi
 * /api/ledgers/{ledgerId}:
 *   get:
 *     summary: Get Ledger Details By Id
 *     description: Returns ledger master information along with calculated balances.
 *     tags:
 *       - Ledgers
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: ledgerId
 *         required: true
 *         schema:
 *           type: string
 *         description: Ledger ID
 *     responses:
 *       200:
 *         description: Ledger fetched successfully
 *       404:
 *         description: Ledger not found
 *       401:
 *         description: Unauthorized
 */
router.get("/:ledgerId", checkPermission("LEDGER:VIEW"), getLedgerById);

/**
 * @openapi
 * /api/ledgers/branch/{branchId}:
 *   get:
 *    summary: Get Ledgers By Branch ID
 *    description: Returns all ledgers associated with a specific branch, optionally filtered by category.
 *    tags:
 *      - Ledgers
 *    security:
 *      - bearerAuth: []
 *   parameters:
 *     - in: path
 *       name: branchId
 *       required: true
 *       schema:
 *         type: string
 *     - in: query
 *       name: category
 *       schema:
 *         type: string
 *         enum:
 *           - ACCOUNTING_LEDGER
 *           - CASH
 *           - BANK
 *           - GST
 *           - DEBTORS
 *           - CREDITORS
 *         description: |
 *           CASH returns the Trial Balance Cash book, including every CASH_PAYMENT and CASH_RECEIPT.
 *           BANK returns Trial Balance Bank Accounts and Bank OD & CC.
 *           With category=ACCOUNTING_LEDGER, pass type=CASH or type=BANK for the same books.
 *     - in: query
 *       name: type
 *       schema:
 *         type: string
 *         enum: [CASH, BANK]
 *           
 *   responses:
 *     200:
 *       description: Ledgers fetched successfully
 *     401:
 *       description: Unauthorized
 */
router.get(
    "/branch/:branchId",
    checkPermission("LEDGER:VIEW"),
    getLedgerByBranchId
)


/**
 * @openapi
 * /api/ledgers/agency/{agencyId}:
 *   get:
 *    summary: Get Ledgers By Agency ID
 *    description: Returns all ledgers associated with a specific agency, optionally filtered by category.
 *    tags:
 *      - Ledgers
 *    security:
 *      - bearerAuth: []
 *   parameters:
 *     - in: path
 *       name: agencyId
 *       required: true
 *       schema:
 *         type: string
 *     - in: query
 *       name: category
 *       schema:
 *         type: string
 *         enum:
 *           - ACCOUNTING_LEDGER
 *           - CASH
 *           - DEBTORS
 *           - CREDITORS
 *   responses:
 *     200:
 *       description: Ledgers fetched successfully
 *     401:
 *       description: Unauthorized
*/

router.get(
    "/agency/:agencyId",
    checkPermission("LEDGER:VIEW"),
    getLedgerByAgencyId
)


/**
 * @openapi
 * /api/ledgers/suspense/{branchId}:
 *   get:
 *     summary: Get Suspense Ledger By Branch
 *     description: |
 *       Returns suspense transactions for a branch.
 *
 *       Suspense transactions are transactions where:
 *
 *       suspenseAccount = true
 *
 *       Supports category wise filtering:
 *
 *       - ACCOUNTING_LEDGER → All suspense inward and outward transactions.
 *       - CASH → Only suspense cash transactions.
 *
 *     tags:
 *       - Ledgers
 *
 *     security:
 *       - bearerAuth: []
 *
 *     parameters:
 *       - in: path
 *         name: branchId
 *         required: true
 *         schema:
 *           type: string
 *         description: Branch ID
 *
 *       - in: query
 *         name: category
 *         required: false
 *         schema:
 *           type: string
 *           enum:
 *             - ACCOUNTING_LEDGER
 *             - CASH
 *         description: Suspense category filter
 *
 *     responses:
 *       200:
 *         description: Suspense ledger fetched successfully
 *
 *       401:
 *         description: Unauthorized
 *
 *       403:
 *         description: Access denied for this branch
 *
 *       404:
 *         description: Branch not found
 */

router.get(
    "/suspense/:branchId",
    checkPermission("LEDGER:VIEW"),
    getLedgerBySuspenseId
);




/**
 * @openapi
 * /api/ledgers/{ledgerId}/opening-balance:
 *   post:
 *     summary: Set Opening Balance
 *     description: Set or update ledger opening balance.
 *     tags:
 *       - Ledgers
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: ledgerId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - openingBalance
 *             properties:
 *               openingBalance:
 *                 type: number
 *                 example: 15000
 *     responses:
 *       200:
 *         description: Opening balance updated successfully
 *       400:
 *         description: Invalid balance
 *       404:
 *         description: Ledger not found
 */
router.post("/:ledgerId/opening-balance", checkPermission("LEDGER:WRITE"), setOpeningBalance);




/**
 * @openapi
 * /api/ledgers/{ledgerId}/statement:
 *   get:
 *     summary: Get Ledger Statement
 *     description: Returns passbook-style ledger statement with debit, credit and running balances.
 *     tags:
 *       - Ledgers
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: ledgerId
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: startDate
 *         schema:
 *           type: string
 *           format: date
 *       - in: query
 *         name: endDate
 *         schema:
 *           type: string
 *           format: date
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 50
 *     responses:
 *       200:
 *         description: Ledger statement fetched successfully
 *       404:
 *         description: Ledger not found
 *       401:
 *         description: Unauthorized
 */
router.get("/:ledgerId/statement",checkPermission("LEDGER:VIEW", "TRIAL_BALANCE:VIEW"), getLedgerStatement);

export default router;
