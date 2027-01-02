import { Router } from "express";
import * as unitController from "./unit.controller";
import { authMiddleware, checkModuleAccess, checkPermission } from "../../core/middleware/auth";
import { LOOKUP_MODULES } from "../../core/permissions";
import { auditLog } from "../accessLog/accessLog.middleware";

const router = Router();

router.use(authMiddleware);

/**
 * @openapi
 * tags:
 *   name: Units
 *   description: Unit master. Units are part of product management, so they use the PRODUCT permissions.
 */

/**
 * @openapi
 * /api/units:
 *   get:
 *     summary: List all units
 *     tags: [Units]
 *     security:
 *       - cookieAuth: []
 *     responses:
 *       200:
 *         description: Units retrieved successfully
 */
router.get("/", checkModuleAccess(...LOOKUP_MODULES.products), unitController.listUnits);

/**
 * @openapi
 * /api/units/create:
 *   post:
 *     summary: Add a unit
 *     tags: [Units]
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, symbol, baseUnit]
 *             properties:
 *               name:
 *                 type: string
 *                 example: Drum
 *               symbol:
 *                 type: string
 *                 example: DRUM
 *               baseUnit:
 *                 type: string
 *                 enum: [KG, LTR, MT, NOS]
 *               conversionFactor:
 *                 type: number
 *                 example: 200
 *     responses:
 *       201:
 *         description: Unit created successfully
 *       409:
 *         description: A unit with this symbol already exists
 */
router.post(
    "/create",
    checkPermission("PRODUCT:WRITE"),
    auditLog({ module: "PRODUCT", operation: "CREATE", entityType: "Unit", entityLabel: "Unit" }),
    unitController.createUnit
);

/**
 * @openapi
 * /api/units/update/{unitId}:
 *   patch:
 *     summary: Change a unit, or switch it on or off with isActive
 *     tags: [Units]
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: path
 *         name: unitId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Unit updated successfully
 */
router.patch(
    "/update/:unitId",
    checkPermission("PRODUCT:WRITE"),
    auditLog({ module: "PRODUCT", operation: "UPDATE", entityType: "Unit", entityLabel: "Unit" }),
    unitController.updateUnit
);

export default router;
