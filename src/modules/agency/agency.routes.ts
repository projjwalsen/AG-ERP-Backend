import { Router } from "express";
import * as AgencyController from "./agency.controller";
import { authMiddleware, checkModuleAccess, checkPermission } from "../../core/middleware/auth";
import { LOOKUP_MODULES } from "../../core/permissions";
import { auditLog } from "../accessLog";
import * as ListKpis from "../listKpis/listKpis.controller";

const router = Router();

router.use(authMiddleware);

/** Totals for the cards above the list. */
router.get(
    "/kpis",
    checkPermission("AGENCY:VIEW"),
    ListKpis.agencyKpis
);

/** Figures of the Outstanding report, so that report's access is needed. */
router.get(
    "/outstanding-kpis",
    checkPermission("OUTSTANDING_REPORT:VIEW"),
    ListKpis.agencyOutstandingKpis
);

/**
 * @openapi
 * /api/agencies/create:
 *   post:
 *     summary: Create agency
 *     tags: [Agencies]
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, type]
 *             properties:
 *               name:
 *                 type: string
 *                 example: ABC Petrochem
 *               type:
 *                 type: string
 *                 enum: [VENDOR, CLIENT, BOTH]
 *                 example: VENDOR
 *               gstin:
 *                 type: string
 *                 example: 19ABCDE1234F1Z5
 *                 description: When present, the backend calls the NIC e-Way Bill Get GSTIN Details API and stores the legal name, trade name, status, taxpayer type, and registration details. A cancelled, inactive, or blocked GSTIN is rejected.
 *               contactPerson:
 *                 type: string
 *                 example: Raj Sharma
 *               mobileNumber:
 *                 type: string
 *                 example: "9876543210"
 *               email:
 *                 type: string
 *                 example: agency@example.com
 *               addressLine1:
 *                 type: string
 *                 example: Park Street
 *               addressLine2:
 *                 type: string
 *                 example: Near Petrol Pump
 *               city:
 *                 type: string
 *                 example: Kolkata
 *               state:
 *                 type: string
 *                 example: West Bengal
 *               pinCode:
 *                 type: string
 *                 example: "700001"
 *               creditPeriodEnabled:
 *                 type: boolean
 *                 default: false
 *                 description: When true, creditPeriodDays is required and saved. When false, the credit period is cleared.
 *               creditPeriodDays:
 *                 type: integer
 *                 example: 30
 *                 description: Number of credit days. Used only when creditPeriodEnabled is true.
 *               creditLimitEnabled:
 *                 type: boolean
 *                 default: false
 *                 description: When true, creditLimit is required and saved. When false, the credit limit is cleared.
 *               creditLimit:
 *                 type: number
 *                 example: 500000
 *                 description: Credit limit amount. Used only when creditLimitEnabled is true.
 *               branches:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [branchId]
 *                   properties:
 *                     branchId:
 *                       type: string
 *                       example: 0c6dbf7f-1234-4567-8901-abcdef123456
 *                     openingBalance:
 *                       type: number
 *                       example: 50000
 *     responses:
 *       201:
 *         description: Agency created successfully
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       409:
 *         description: GSTIN already exists
 */

router.post(
    "/create",
    checkPermission("AGENCY:WRITE"),
    auditLog({ module: "AGENCY", operation: "CREATE", entityType: "Agency" }),
    AgencyController.createAgency
)

/**
 * @openapi
 * /api/agencies/all:
 *   get:
 *     summary: Get all agencies
 *     tags: [Agencies]
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Search by agency name, GSTIN, mobile number or contact person
 *       - in: query
 *         name: type
 *         schema:
 *           type: string
 *           enum: [VENDOR, CLIENT, BOTH]
 *         description: Filter by agency type
 *       - in: query
 *         name: branch
 *         schema:
 *           type: string
 *         description: Filter by branch name or branch code
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *         description: Page number
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 10
 *         description: Number of records per page
 *     responses:
 *       200:
 *         description: Agencies fetched successfully
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Agencies retrieved successfully
 *               data:
 *                 agencies: []
 *                 meta:
 *                   total: 100
 *                   page: 1
 *                   limit: 10
 *                   totalPages: 10
 *                   hasNextPage: true
 *                   hasPrevPage: false
 *       401:
 *         description: Unauthorized
 */

router.get(
    "/all",
    checkModuleAccess(...LOOKUP_MODULES.agencies),
    AgencyController.getAllAgencies
)

/**
 * @openapi
 * /api/agencies/{agencyId}:
 *   get:
 *     summary: Get agency by ID
 *     tags: [Agencies]
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: path
 *         name: agencyId
 *         required: true
 *         schema:
 *           type: string
 *         description: Agency ID
 *     responses:
 *       200:
 *         description: Agency fetched successfully
 *       401:
 *         description: Unauthorized
 *       404:
 *         description: Agency not found
 */

router.get(
    "/:agencyId",
    checkPermission("AGENCY:VIEW"),
    AgencyController.getAgencyById
)

/**
 * @openapi
 * /api/agencies/update/{agencyId}:
 *   patch:
 *     summary: Update agency
 *     tags: [Agencies]
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: path
 *         name: agencyId
 *         required: true
 *         schema:
 *           type: string
 *         description: Agency ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name:
 *                 type: string
 *               type:
 *                 type: string
 *                 enum: [VENDOR, CLIENT, BOTH]
 *               gstin:
 *                 type: string
 *                 nullable: true
 *                 description: Send the GSTIN to verify it again through the e-Way Bill API. Send null or an empty string to clear it and its saved GST details.
 *               contactPerson:
 *                 type: string
 *               mobileNumber:
 *                 type: string
 *               email:
 *                 type: string
 *               addressLine1:
 *                 type: string
 *               addressLine2:
 *                 type: string
 *               city:
 *                 type: string
 *               state:
 *                 type: string
 *               pinCode:
 *                 type: string
 *               creditPeriodEnabled:
 *                 type: boolean
 *                 description: When true, send creditPeriodDays. When false, the saved credit period is cleared.
 *               creditPeriodDays:
 *                 type: integer
 *                 nullable: true
 *               creditLimitEnabled:
 *                 type: boolean
 *                 description: When true, send creditLimit. When false, the saved credit limit is cleared.
 *               creditLimit:
 *                 type: number
 *                 nullable: true
 *               branches:
 *                 type: array
 *                 items:
 *                   type: object
 *                   properties:
 *                     branchId:
 *                       type: string
 *                     openingBalance:
 *                       type: number
 *     responses:
 *       200:
 *         description: Agency updated successfully
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       404:
 *         description: Agency not found
 */

router.patch(
    "/update/:agencyId",
    checkPermission("AGENCY:WRITE"),
    auditLog({ module: "AGENCY", operation: "UPDATE", entityType: "Agency" }),
    AgencyController.updateAgency
)

/**
 * @openapi
 * /api/agencies/update-status/{agencyId}:
 *   patch:
 *     summary: Update agency active status
 *     tags: [Agencies]
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: path
 *         name: agencyId
 *         required: true
 *         schema:
 *           type: string
 *         description: Agency ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [isActive]
 *             properties:
 *               isActive:
 *                 type: boolean
 *                 example: false
 *     responses:
 *       200:
 *         description: Agency status updated successfully
 *       401:
 *         description: Unauthorized
 *       404:
 *         description: Agency not found
 */

router.patch(
    "/update-status/:agencyId",
    checkPermission("AGENCY:WRITE"),
    auditLog({ module: "AGENCY", operation: "UPDATE", entityType: "Agency", entityLabel: "Agency status" }),
    AgencyController.toggleAgencyStatus
)

export default router;