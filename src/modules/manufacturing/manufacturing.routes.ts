import { Router } from "express";
import { authMiddleware, checkPermission } from "../../core/middleware/auth";
import { auditLog } from "../accessLog";
import * as controller from "./manufacturing.controller";
import * as distillationController from "./distillation.controller";

const router = Router();
router.use(authMiddleware);

/**
 * @openapi
 * /api/manufacturing/preview:
 *   post:
 *     tags: [Manufacturing]
 *     summary: Preview blending cost, density and stock
 *     description: >
 *       Validates composition lines (product + batch + qty), checks available batch stock,
 *       computes raw-material cost, overhead, unit cost and weighted-average output density.
 *       Does not change inventory.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [branchId, outputProductId, outputQuantity, outputUnit, items]
 *             properties:
 *               branchId:
 *                 type: string
 *               outputProductId:
 *                 type: string
 *                 description: Product with type MANUFACTURED or BOTH
 *               outputQuantity:
 *                 type: number
 *                 format: double
 *                 description: Must equal the sum of composition quantities
 *                 example: 16.254
 *               outputUnit:
 *                 type: string
 *                 enum: [KG, LTR, MT, NOS]
 *                 example: KG
 *               overheadCost:
 *                 type: number
 *                 format: double
 *                 description: Additional / overhead cost (default 0)
 *                 example: 100
 *               remarks:
 *                 type: string
 *               items:
 *                 type: array
 *                 minItems: 1
 *                 description: Composition rows; same product may appear on multiple rows with different batches
 *                 items:
 *                   type: object
 *                   required: [productId, batchId, quantity, unit]
 *                   properties:
 *                     productId:
 *                       type: string
 *                     batchId:
 *                       type: string
 *                     quantity:
 *                       type: number
 *                       format: double
 *                       example: 10.254
 *                     unit:
 *                       type: string
 *                       enum: [KG, LTR, MT, NOS]
 *                       example: KG
 *                     density:
 *                       type: number
 *                       format: double
 *                       description: Optional override; defaults to product.density
 *                       example: 0.9
 *     responses:
 *       200:
 *         description: Blending preview generated successfully
 *       400:
 *         description: Invalid composition, unit mismatch, or quantity sum mismatch
 *       404:
 *         description: Product or batch not found
 */
router.post("/preview", checkPermission("BLENDING:VIEW"), controller.previewManufacture);

/**
 * @openapi
 * /api/manufacturing/manufactures:
 *   post:
 *     tags: [Manufacturing]
 *     summary: Create a blending document
 *     description: >
 *       Creates a DRAFT blending manufacture with explicit batch composition lines.
 *       No inventory, ledger, or accounting changes occur until approval.
 *       Output quantity must equal the sum of input quantities.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [branchId, outputProductId, outputQuantity, outputUnit, items]
 *             properties:
 *               branchId:
 *                 type: string
 *               outputProductId:
 *                 type: string
 *               outputQuantity:
 *                 type: number
 *                 format: double
 *                 example: 16.254
 *               outputUnit:
 *                 type: string
 *                 enum: [KG, LTR, MT, NOS]
 *                 example: KG
 *               overheadCost:
 *                 type: number
 *                 format: double
 *                 example: 100
 *               remarks:
 *                 type: string
 *               items:
 *                 type: array
 *                 minItems: 1
 *                 items:
 *                   type: object
 *                   required: [productId, batchId, quantity, unit]
 *                   properties:
 *                     productId:
 *                       type: string
 *                     batchId:
 *                       type: string
 *                     quantity:
 *                       type: number
 *                     unit:
 *                       type: string
 *                       enum: [KG, LTR, MT, NOS]
 *                     density:
 *                       type: number
 *     responses:
 *       201:
 *         description: Blending document created in DRAFT status
 *       400:
 *         description: Insufficient stock, invalid quantity, or invalid composition
 *       403:
 *         description: Branch access denied
 */
router.post(
    "/manufactures",
    checkPermission("BLENDING:WRITE"),
    auditLog({ module: "MANUFACTURING", operation: "CREATE", entityType: "Manufacture", entityLabel: "Blending" }),
    controller.createManufacture
);

/**
 * @openapi
 * /api/manufacturing/manufactures:
 *   get:
 *     tags: [Manufacturing]
 *     summary: List manufacturing / blending documents
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [DRAFT, APPROVED, REJECTED]
 *       - in: query
 *         name: branchId
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Manufacturing documents retrieved successfully
 */
router.get("/manufactures", checkPermission("BLENDING:VIEW"), controller.listManufactures);

/**
 * @openapi
 * /api/manufacturing/manufactures/{manufactureId}:
 *   get:
 *     tags: [Manufacturing]
 *     summary: Get a blending document
 *     description: Returns the draft or processed blending document with composition lines, density, costs and output product.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: manufactureId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Manufacturing document retrieved successfully
 *       404:
 *         description: Manufacturing document not found
 *   patch:
 *     tags: [Manufacturing]
 *     summary: Edit a draft blending composition
 *     description: >
 *       Replaces composition lines and recalculates output quantity, density and cost.
 *       Only DRAFT documents can be edited. Approved documents have already moved stock.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: manufactureId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [branchId, outputProductId, outputQuantity, outputUnit, items]
 *             properties:
 *               branchId:
 *                 type: string
 *               outputProductId:
 *                 type: string
 *               outputQuantity:
 *                 type: number
 *                 format: double
 *               outputUnit:
 *                 type: string
 *                 enum: [KG, LTR, MT, NOS]
 *               overheadCost:
 *                 type: number
 *                 format: double
 *               remarks:
 *                 type: string
 *               items:
 *                 type: array
 *                 minItems: 1
 *                 items:
 *                   type: object
 *                   required: [productId, batchId, quantity, unit]
 *                   properties:
 *                     productId:
 *                       type: string
 *                     batchId:
 *                       type: string
 *                     quantity:
 *                       type: number
 *                     unit:
 *                       type: string
 *                       enum: [KG, LTR, MT, NOS]
 *                     density:
 *                       type: number
 *     responses:
 *       200:
 *         description: Blending document updated
 *       400:
 *         description: Document is not a draft, stock is insufficient, or composition is invalid
 *       404:
 *         description: Manufacturing document not found
 */
router.get("/manufactures/:manufactureId", checkPermission("BLENDING:VIEW"), controller.getManufacture);
router.patch(
    "/manufactures/:manufactureId",
    checkPermission("BLENDING:WRITE"),
    auditLog({ module: "MANUFACTURING", operation: "UPDATE", entityType: "Manufacture", entityLabel: "Blending" }),
    controller.updateManufacture
);

/**
 * @openapi
 * /api/manufacturing/manufactures/{manufactureId}/approve:
 *   patch:
 *     tags: [Manufacturing]
 *     summary: Approve blending
 *     description: >
 *       Re-validates selected batch stock, deducts input batches, creates an output batch,
 *       updates output product density to the weighted average, writes product-ledger movements,
 *       and posts a balanced journal (including overhead credit when overheadCost > 0).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: manufactureId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Blending approved successfully
 *       400:
 *         description: Insufficient stock or invalid manufacturing document
 *       409:
 *         description: Manufacturing document was already processed
 */
router.patch(
    "/manufactures/:manufactureId/approve",
    checkPermission("BLENDING:APPROVE"),
    auditLog({ module: "MANUFACTURING", operation: "APPROVE", entityType: "Manufacture", entityLabel: "Blending" }),
    controller.approveManufacture
);

/**
 * @openapi
 * /api/manufacturing/manufactures/{manufactureId}/reject:
 *   patch:
 *     tags: [Manufacturing]
 *     summary: Reject blending
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: manufactureId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               remarks:
 *                 type: string
 *     responses:
 *       200:
 *         description: Blending rejected successfully
 *       400:
 *         description: Only draft manufacturing documents can be rejected
 */
router.patch(
    "/manufactures/:manufactureId/reject",
    checkPermission("BLENDING:APPROVE"),
    auditLog({ module: "MANUFACTURING", operation: "REJECT", entityType: "Manufacture", entityLabel: "Blending" }),
    controller.rejectManufacture
);

router.post(
    "/distillations",
    checkPermission("DISTILLATION:WRITE"),
    auditLog({ module: "MANUFACTURING", operation: "CREATE", entityType: "Distillation", entityLabel: "Distillation" }),
    distillationController.createDistillation
);
router.get("/distillations", checkPermission("DISTILLATION:VIEW"), distillationController.listDistillations);
router.get(
    "/distillations/:distillationId",
    checkPermission("DISTILLATION:VIEW"),
    distillationController.getDistillation
);
router.post(
    "/distillations/:distillationId/terminate",
    checkPermission("DISTILLATION:WRITE"),
    auditLog({ module: "MANUFACTURING", operation: "REJECT", entityType: "Distillation", entityLabel: "Terminate" }),
    distillationController.terminateDistillation
);
router.post(
    "/distillations/:distillationId/reject",
    checkPermission("DISTILLATION:APPROVE"),
    auditLog({ module: "MANUFACTURING", operation: "REJECT", entityType: "Distillation", entityLabel: "Reject" }),
    distillationController.rejectDistillation
);
router.post(
    "/distillations/:distillationId/approve",
    checkPermission("DISTILLATION:APPROVE"),
    auditLog({ module: "MANUFACTURING", operation: "APPROVE", entityType: "Distillation", entityLabel: "Approve" }),
    distillationController.approveDistillation
);

export default router;
