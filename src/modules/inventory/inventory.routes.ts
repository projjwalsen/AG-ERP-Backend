import { Router } from "express";
import * as InventoryController from "./inventory.controller";
import { authMiddleware, checkModuleAccess, checkPermission } from "../../core/middleware/auth";
import { LOOKUP_MODULES } from "../../core/permissions";

const router = Router();

router.use(authMiddleware);


/**
 * @openapi
 * /api/inventory/batches:
 *   get:
 *     tags:
 *       - Inventory
 *     summary: Get available inventory batches
 *     description: >
 *       Fetch batches by optional branch, product and active status filters.
 *       Each batch includes product.density for blending composition UI.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: branchId
 *         schema:
 *           type: string
 *         required: false
 *         description: Branch ID
 *
 *       - in: query
 *         name: productId
 *         schema:
 *           type: string
 *         required: false
 *         description: Product ID (use with branchId when picking composition batches)
 *
 *       - in: query
 *         name: isActive
 *         schema:
 *           type: boolean
 *         required: false
 *         description: Filter active/inactive batches
 *
 *     responses:
 *       200:
 *         description: Batches fetched successfully (includes batchNo, available qty, purchasePrice, product.density)
 */
router.get(
    "/batches",
    checkModuleAccess(...LOOKUP_MODULES.batches),
    InventoryController.getAvailableBatches
);


/**
 * @openapi
 * /api/inventory/batches/all:
 *   get:
 *     tags:
 *       - Inventory
 *     summary: Get all inventory batches
 *     description: Paginated inventory batch listing with filters. Branch scope is enforced for restricted users.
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
 *         name: branchId
 *         schema:
 *           type: string
 *         description: Optional branch filter. Omit for all accessible branches; restricted users are forced to their assigned branch.
 *
 *       - in: query
 *         name: productId
 *         schema:
 *           type: string
 *
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *
 *       - in: query
 *         name: isActive
 *         schema:
 *           type: boolean
 *
 *     responses:
 *       200:
 *         description: Inventory batches fetched successfully
 */

router.get(
    "/batches/all",
    checkPermission("INVENTORY:VIEW"),
    InventoryController.getAllInventoryBatches
);



/**
 * @openapi
 * /api/inventory/summary:
 *   get:
 *     summary: Get aggregated branch inventory summary
 *     description: |
 *       Returns live aggregated inventory stock
 *       branch-wise and product-wise.
 *
 *       Used for:
 *       - Inventory dashboard
 *       - Live stock monitoring
 *       - Low stock alerts
 *
 *       NOTE:
 *       This endpoint returns aggregated inventory,
 *       not batch-wise stock.
 *
 *     tags:
 *       - Inventory
 *
 *     security:
 *       - bearerAuth: []
 *
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           example: 1
 *         description: Page number
 *
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           example: 20
 *         description: Records per page
 *
 *
 *       - in: query
 *         name: productId
 *         schema:
 *           type: string
 *           format: uuid
 *         description: Filter by product ID
 *
 *       - in: query
 *         name: branchId
 *         schema:
 *           type: string
 *         description: Filter product-wise stock and summary KPIs by branch. Omit for all accessible branches.
 *
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Search by branch name or product name
 *
 *     responses:
 *       200:
 *         description: Inventory summary retrieved successfully
 *
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *
 *                 message:
 *                   type: string
 *                   example: Branch inventory summary retrieved successfully
 *
 *                 data:
 *                   type: object
 *
 *                   properties:
 *                     summary:
 *                       type: object
 *                       properties:
 *                         totalProducts:
 *                           type: integer
 *                         inventoryValue:
 *                           type: number
 *                         activeInStockProducts:
 *                           type: integer
 *                     data:
 *                       type: array
 *
 *                       items:
 *                         type: object
 *
 *                         properties:
 *                           branchId:
 *                             type: string
 *
 *                           productId:
 *                             type: string
 *
 *                           currentStockKG:
 *                             type: number
 *                             example: 400
 *
 *                           currentStockLTR:
 *                             type: number
 *                             example: 476.19
 *
 *                           status:
 *                             type: string
 *                             example: IN_STOCK
 *
 *                           branch:
 *                             type: object
 *                             properties:
 *                               name:
 *                                 type: string
 *                                 example: Kalyani Depot
 *
 *                               code:
 *                                 type: string
 *                                 example: KALYANI
 *
 *                           product:
 *                             type: object
 *                             properties:
 *                               name:
 *                                 type: string
 *                                 example: Industrial Diesel Fuel
 *
 *                     meta:
 *                       type: object
 *                       properties:
 *                         total:
 *                           type: integer
 *                           example: 10
 *
 *                         page:
 *                           type: integer
 *                           example: 1
 *
 *                         totalPages:
 *                           type: integer
 *                           example: 1
 *
 *       401:
 *         description: Unauthorized
 *
 *       500:
 *         description: Internal server error
 */

router.get(
    "/summary",
    checkPermission("INVENTORY:VIEW"),
    InventoryController.getBranchInventorySummary
);



/**
 * @openapi
 * /api/inventory/product/{productId}/batch-history:
 *   get:
 *     tags:
 *       - Inventory
 *     summary: Get product batch history
 *     description: Returns all batches of a product grouped by branch with current stock availability.
 *     security:
 *       - bearerAuth: []
 *
 *     parameters:
 *       - in: path
 *         name: productId
 *         required: true
 *         schema:
 *           type: string
 *         description: Product ID
 *
 *     responses:
 *       200:
 *         description: Product batch history retrieved successfully
 *
 *       400:
 *         description: Product ID is required
 *
 *       401:
 *         description: Unauthorized
 *
 *       404:
 *         description: Product not found
 */


router.get(
    "/product/:productId/batch-history",
    checkPermission("INVENTORY:VIEW"),
    InventoryController.getProductBatchWiseHistory
)


export default router;
