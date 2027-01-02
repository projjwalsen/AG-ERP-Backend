import {
    OrderLineType,
    Prisma,
    ProductUnit,
    SalesOrderStatus
} from "@prisma/client";

import { prisma } from "../../config/db";
import { ApiError } from "../../core/middleware/errorHandler";
import { assertBranchAccess, branchIdFilter } from "../../core/branchAccess.util";
import { RBACService } from "../rbac/rbac.service";
import { SalesOrderRenderer } from "../../core/utils/SORender";
import { formatISTDateOnly } from "../../core/utils/loc.utils";
import { TransactionService } from "../transaction/transac.service";
import { resolveAssetLedger } from "../accounting/asset-order";

function orderLineUnit(unit: ProductUnit | undefined, label: string) {
    if (!unit) return ProductUnit.NOS;
    if (unit === ProductUnit.KG || unit === ProductUnit.LTR || unit === ProductUnit.NOS) {
        return unit;
    }
    throw new ApiError(`Unit for ${label} must be KG, LTR, or NOS`, 400);
}

/* ============================================================
 * TYPES
 * ============================================================ */

type SalesOrderItemPayload = {
    productId?: string;
    quantity: number;
    unit?: ProductUnit;
    sellingPrice: number;
    assetName?: string;
    groupId?: string;
    subGroupId?: string | null;
    ledgerType?: string;
    ledgerId?: string | null;
    ledgerName?: string | null;
    gstPercent?: number;
};

type CreateSalesOrderPayload = {
    agencyId: string;
    branchId: string;

    remarks?: string;

    orderType?: OrderLineType | string;

    items: SalesOrderItemPayload[];
};

export type ListSalesOrderQuery = {
    page?: number;
    limit?: number;

    agencyId?: string;
    branchId?: string;

    status?: SalesOrderStatus;
    /** Only orders without an invoice. A rejected invoice frees its order again. */
    uninvoiced?: boolean;

    search?: string;
    fromDate?: Date;
    toDate?: Date;
    export?: boolean;
};

/* ============================================================
 * HELPERS
 * ============================================================ */

function branchStateCode(branch: { gstin?: string | null; stateCode?: string | null }) {
    const fromGstin = branch.gstin?.trim().slice(0, 2);
    if (fromGstin && /^\d{2}$/.test(fromGstin)) return fromGstin;
    return branch.stateCode?.trim() || "";
}

function splitOrderGst(
    branch: { gstin?: string | null; stateCode?: string | null },
    agency: { stateCode?: string | null },
    items: Array<{ totalAmount: number; gstPercent: number }>
) {
    const same = Boolean(
        branchStateCode(branch) &&
        agency.stateCode?.trim() &&
        branchStateCode(branch) === agency.stateCode?.trim()
    );
    let cgstAmount = 0;
    let sgstAmount = 0;
    let igstAmount = 0;
    for (const item of items) {
        const gst = money((item.totalAmount * (item.gstPercent || 0)) / 100);
        if (same) {
            const half = money(gst / 2);
            cgstAmount += half;
            sgstAmount += money(gst - half);
        } else {
            igstAmount += gst;
        }
    }
    return {
        cgstAmount: money(cgstAmount),
        sgstAmount: money(sgstAmount),
        igstAmount: money(igstAmount)
    };
}

const money = (value: unknown) =>
    Math.round(Number(value || 0) * 100) / 100;

const quantity = (value: unknown) =>
    Math.round(Number(value || 0) * 1000) / 1000;


const includeSalesOrderDetails = {

    agency: true,

    branch: true,

    createdBy: {
        select: {
            id: true,
            name: true
        }
    },

    approvedBy: {
        select: {
            id: true,
            name: true
        }
    },

    items: {
        include: {
            product: true,
            ledger: true,
            ledgerGroup: true,
            ledgerSubGroup: true
        }
    },

    sales: {
        select: {
            id: true,
            invoiceNo: true,
            invoiceDate: true,
            grandTotal: true,
            status: true
        }
    }

} satisfies Prisma.SalesOrderInclude;


/* ============================================================
 * SERVICE
 * ============================================================ */

export class SalesOrderService {

    private static formatMoney(
        value: unknown
    ) {
        return Number(value || 0)
            .toLocaleString("en-IN", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
            });
    }

    /* --------------------------------------------------------
     * PERMISSION
     * -------------------------------------------------------- */

    private static async ensurePermission(
        actor: any,
        permission: string | string[]
    ) {

        if (!actor?.id) {
            throw new ApiError(
                "Unauthorized",
                401
            );
        }

        const allowed =
            await RBACService.hasPermission(
                actor.id,
                permission
            );

        if (!allowed) {
            throw new ApiError(
                "Forbidden",
                403
            );
        }
    }


    /* --------------------------------------------------------
     * BRANCH ACCESS
     * -------------------------------------------------------- */

    private static validateBranchAccess(
        actor: any,
        branchId: string
    ) {

        assertBranchAccess(actor, branchId, "You do not have access to this branch");
    }


    /* --------------------------------------------------------
     * SO NUMBER
     *
     * Example:
     * SO-2026-000001
     * -------------------------------------------------------- */

    private static async generateSONo(
        tx: Prisma.TransactionClient
    ) {

        const year =
            new Date().getFullYear();

        const prefix =
            `SO-${year}-`;

        const latest =
            await tx.salesOrder.findFirst({

                where: {
                    soNo: {
                        startsWith: prefix
                    }
                },

                select: {
                    soNo: true
                },

                orderBy: {
                    soNo: "desc"
                }
            });

        let sequence = 1;

        if (latest) {

            const last =
                Number(
                    latest.soNo.split("-").pop()
                );

            if (Number.isFinite(last)) {
                sequence = last + 1;
            }
        }

        return (
            `${prefix}` +
            String(sequence).padStart(6, "0")
        );
    }


    /* --------------------------------------------------------
     * NORMALIZE ITEMS
     * -------------------------------------------------------- */

    private static async normalizeItems(
        tx: Prisma.TransactionClient,
        items?: SalesOrderItemPayload[]
    ) {

        if (!items?.length) {
            throw new ApiError(
                "Sales order items are required",
                400
            );
        }

        const productIds =
            [...new Set(
                items.map(item => item.productId)
            )];

        if (productIds.length !== items.length) {
            throw new ApiError(
                "Same product cannot be added multiple times to one sales order",
                400
            );
        }

        const products =
            await tx.product.findMany({

                where: {
                    id: {
                        in: productIds
                    },
                    isActive: true
                },

                select: {
                    id: true,
                    name: true,
                    baseUnit: true,
                    applicableGST: true
                }
            });

        if (products.length !== productIds.length) {
            throw new ApiError(
                "One or more selected products are invalid or inactive",
                400
            );
        }

        return items.map(
            (item, index) => {

                const qty =
                    quantity(item.quantity);

                const price =
                    money(item.sellingPrice);

                const product = products.find(row => row.id === item.productId);
                const gstPercent = money(
                    item.gstPercent !== undefined && item.gstPercent !== null
                        ? item.gstPercent
                        : Number(product?.applicableGST || 0)
                );

                if (!item.productId) {
                    throw new ApiError(
                        `Product is required for item ${index + 1}`,
                        400
                    );
                }

                if (qty <= 0) {
                    throw new ApiError(
                        `Quantity must be greater than zero for item ${index + 1}`,
                        400
                    );
                }

                if (price < 0) {
                    throw new ApiError(
                        `Selling price cannot be negative for item ${index + 1}`,
                        400
                    );
                }

                if (gstPercent < 0) {
                    throw new ApiError(
                        `GST % cannot be negative for item ${index + 1}`,
                        400
                    );
                }

                if (
                    !item.unit ||
                    !Object.values(ProductUnit)
                        .includes(item.unit)
                ) {
                    throw new ApiError(
                        `Valid unit is required for item ${index + 1}`,
                        400
                    );
                }

                return {
                    productId:
                        item.productId,

                    quantity:
                        qty,

                    unit:
                        item.unit,

                    sellingPrice:
                        price,

                    gstPercent,

                    totalAmount:
                        money(qty * price)
                };
            }
        );
    }


    /* ========================================================
     * CREATE SALES ORDER
     * ======================================================== */

    static async createSalesOrder(
        actor: any,
        payload: CreateSalesOrderPayload
    ) {

        await this.ensurePermission(
            actor,
            "SALES_ORDER:WRITE"
        );

        if (
            !payload.agencyId ||
            !payload.branchId
        ) {
            throw new ApiError(
                "Agency ID and Branch ID are required",
                400
            );
        }

        this.validateBranchAccess(
            actor,
            payload.branchId
        );

        return prisma.$transaction(
            async tx => {

                /* ---------------- CUSTOMER ---------------- */

                const agency =
                    await tx.agency.findUnique({
                        where: {
                            id: payload.agencyId
                        }
                    });

                if (!agency) {
                    throw new ApiError(
                        "Agency not found",
                        404
                    );
                }

                if (
                    agency.type !== "CLIENT" &&
                    agency.type !== "BOTH"
                ) {
                    throw new ApiError(
                        "Selected agency is not a customer",
                        400
                    );
                }

                if (!agency.isActive) {
                    throw new ApiError(
                        "Selected customer is inactive",
                        400
                    );
                }


                /* ---------------- BRANCH ---------------- */

                const branch =
                    await tx.branch.findUnique({
                        where: {
                            id: payload.branchId
                        }
                    });

                if (!branch) {
                    throw new ApiError(
                        "Branch not found",
                        404
                    );
                }

                if (!branch.isActive) {
                    throw new ApiError(
                        "Branch is inactive",
                        400
                    );
                }


                /* ---------------- ITEMS ---------------- */

                const orderType =
                    this.resolveOrderType(payload.orderType);

                const items =
                    orderType === OrderLineType.ASSET
                        ? await this.normalizeAssetItems(
                            tx,
                            actor,
                            payload.branchId,
                            payload.items
                        )
                        : await this.normalizeItems(
                            tx,
                            payload.items
                        );


                /* ---------------- TOTAL ---------------- */

                const subtotalAmount =
                    money(
                        items.reduce(
                            (sum, item) =>
                                sum +
                                item.totalAmount,
                            0
                        )
                    );

                const gst = splitOrderGst(branch, agency, items);
                const grandTotal = money(
                    subtotalAmount + gst.cgstAmount + gst.sgstAmount + gst.igstAmount
                );


                /* ---------------- NUMBER ---------------- */

                const soNo =
                    await this.generateSONo(tx);


                /* ---------------- CREATE ---------------- */

                const created = await tx.salesOrder.create({

                    data: {

                        soNo,

                        soDate:
                            new Date(),

                        agencyId:
                            payload.agencyId,

                        branchId:
                            payload.branchId,

                        subtotalAmount,
                        cgstAmount: gst.cgstAmount,
                        sgstAmount: gst.sgstAmount,
                        igstAmount: gst.igstAmount,
                        grandTotal,

                        remarks:
                            payload.remarks?.trim() ||
                            null,

                        orderType,

                        status:
                            SalesOrderStatus.PENDING,

                        createdById:
                            actor.id,

                        items: {
                            create: items
                        }
                    },

                    include:
                        includeSalesOrderDetails
                });

                return tx.salesOrder.findUnique({
                    where: { id: created.id },
                    include: includeSalesOrderDetails
                });
            }
        );
    }

    private static resolveOrderType(value?: string) {
        const orderType = String(value || OrderLineType.INVENTORY).trim().toUpperCase();
        if (orderType === OrderLineType.ASSET) return OrderLineType.ASSET;
        if (orderType === OrderLineType.INVENTORY || !value) return OrderLineType.INVENTORY;
        throw new ApiError("Order type must be INVENTORY or ASSET", 400);
    }

    private static async normalizeAssetItems(
        tx: Prisma.TransactionClient,
        actor: any,
        branchId: string,
        items?: SalesOrderItemPayload[]
    ) {
        if (!items?.length) {
            throw new ApiError("Sales order items are required", 400);
        }

        const names = new Set<string>();
        const prepared = [];
        for (const [index, item] of items.entries()) {
            const assetName = item.assetName?.trim();
            if (!assetName) {
                throw new ApiError(`Asset name is required for item ${index + 1}`, 400);
            }
            const key = assetName.toLowerCase();
            if (names.has(key)) {
                throw new ApiError(`Asset ${assetName} is already on this sales order`, 400);
            }
            names.add(key);

            const qty = quantity(item.quantity);
            const price = money(item.sellingPrice);
            if (qty <= 0) {
                throw new ApiError(`Quantity must be greater than zero for ${assetName}`, 400);
            }
            if (price < 0) {
                throw new ApiError(`Selling price cannot be negative for ${assetName}`, 400);
            }
            const gstPercent = money(item.gstPercent || 0);
            if (gstPercent < 0) {
                throw new ApiError(`GST percent cannot be negative for ${assetName}`, 400);
            }

            const resolved = await resolveAssetLedger(tx, {
                assetName,
                groupId: item.groupId,
                subGroupId: item.subGroupId,
            }, actor.id, branchId);

            prepared.push({
                assetName,
                ledgerGroupId: resolved.groupId,
                ledgerSubGroupId: resolved.subGroupId,
                ledgerCategory: resolved.ledgerType,
                ledgerId: resolved.ledger.id,
                quantity: qty,
                unit: orderLineUnit(item.unit, assetName),
                sellingPrice: price,
                gstPercent,
                totalAmount: money(qty * price),
            });
        }
        return prepared;
    }


    /* ========================================================
     * APPROVE SALES ORDER
     *
     * IMPORTANT:
     *
     * NO inventory
     * NO InventoryBatch
     * NO ProductLedger
     * NO AgencyOutstanding
     * NO accounting Voucher
     *
     * SO is not an accounting transaction.
     * ======================================================== */

    static async approveSalesOrder(
        actor: any,
        salesOrderId: string
    ) {

        await this.ensurePermission(
            actor,
            "SALES_ORDER:APPROVE"
        );

        return prisma.$transaction(
            async tx => {

                const so =
                    await tx.salesOrder.findUnique({

                        where: {
                            id: salesOrderId
                        },

                        include: {
                            items: true
                        }
                    });

                if (!so) {
                    throw new ApiError(
                        "Sales order not found",
                        404
                    );
                }

                this.validateBranchAccess(
                    actor,
                    so.branchId
                );

                if (
                    so.status !==
                    SalesOrderStatus.PENDING
                ) {
                    throw new ApiError(
                        "Only pending sales orders can be approved",
                        400
                    );
                }

                const result =
                    await tx.salesOrder.updateMany({

                        where: {
                            id: so.id,
                            status:
                                SalesOrderStatus.PENDING
                        },

                        data: {
                            status:
                                SalesOrderStatus.APPROVED,

                            approvedById:
                                actor.id,

                            approvedAt:
                                new Date()
                        }
                    });

                if (!result.count) {
                    throw new ApiError(
                        "Sales order already processed",
                        409
                    );
                }

                return tx.salesOrder.findUnique({

                    where: {
                        id: so.id
                    },

                    include:
                        includeSalesOrderDetails
                });
            }
        );
    }


    /* ========================================================
     * REJECT
     * ======================================================== */

    static async rejectSalesOrder(
        actor: any,
        salesOrderId: string,
        remarks?: string
    ) {

        await this.ensurePermission(
            actor,
            "SALES_ORDER:APPROVE"
        );

        const so =
            await prisma.salesOrder.findUnique({
                where: {
                    id: salesOrderId
                }
            });

        if (!so) {
            throw new ApiError(
                "Sales order not found",
                404
            );
        }

        this.validateBranchAccess(
            actor,
            so.branchId
        );

        if (
            so.status !==
            SalesOrderStatus.PENDING
        ) {
            throw new ApiError(
                "Only pending sales orders can be rejected",
                400
            );
        }

        return prisma.salesOrder.update({

            where: {
                id: so.id
            },

            data: {

                status:
                    SalesOrderStatus.REJECTED,

                approvedById:
                    actor.id,

                rejectedAt:
                    new Date(),

                rejectionRemarks:
                    remarks?.trim() ||
                    null
            },

            include:
                includeSalesOrderDetails
        });
    }


    /* ========================================================
     * GET BY ID
     * ======================================================== */

    static async getSalesOrderById(
        actor: any,
        salesOrderId: string
    ) {

        if (!actor?.id) {
            throw new ApiError(
                "Unauthorized",
                401
            );
        }

        await this.ensurePermission(
            actor,
            "SALES_ORDER:VIEW"
        );

        const so =
            await prisma.salesOrder.findUnique({

                where: {
                    id: salesOrderId
                },

                include:
                    includeSalesOrderDetails
            });

        if (!so) {
            throw new ApiError(
                "Sales order not found",
                404
            );
        }

        this.validateBranchAccess(
            actor,
            so.branchId
        );

        const advanceSummary = await TransactionService.getOrderAdvanceSummary(so, "SO");

        return {
            ...so,
            advanceSummary
        };
    }


    /* ========================================================
     * LIST
     * ======================================================== */

    /** Filters of the sales order list. The KPI cards use the same ones. */
    static listWhere(actor: any, query: ListSalesOrderQuery = {}) {
        const where:
            Prisma.SalesOrderWhereInput = {

            ...(query.agencyId && {
                agencyId:
                    query.agencyId
            }),

            ...(query.status && {
                status:
                    query.status
            }),
            ...(query.uninvoiced && {
                sales: { none: { status: { not: "REJECTED" as const } } }
            }),
            ...((query.fromDate || query.toDate) && {
                soDate: {
                    ...(query.fromDate && { gte: query.fromDate }),
                    ...(query.toDate && { lte: query.toDate })
                }
            }),

            ...(query.search && {

                OR: [

                    {
                        soNo: {
                            contains:
                                query.search,

                            mode:
                                "insensitive"
                        }
                    },

                    {
                        agency: {
                            name: {
                                contains:
                                    query.search,

                                mode:
                                    "insensitive"
                            }
                        }
                    }
                ]
            })
        };


        Object.assign(where, branchIdFilter(actor, query.branchId));

        return where;
    }

    static async listSalesOrders(
        actor: any,
        query: ListSalesOrderQuery = {}
    ) {

        await this.ensurePermission(
            actor,
            ["SALES_ORDER:VIEW", "SALE:WRITE", "ADVANCE:WRITE"]
        );

        if (!actor?.id) {
            throw new ApiError(
                "Unauthorized",
                401
            );
        }

        const page =
            Math.max(
                Number(query.page) || 1,
                1
            );

        const limit =
            Math.min(
                Math.max(
                    Number(query.limit) || 10,
                    1
                ),
                100
            );

        const skip =
            (page - 1) * limit;

        const isExport =
            Boolean(query.export);


        const where = this.listWhere(actor, query);


        const [data, total] =
            await Promise.all([

                prisma.salesOrder.findMany({

                    where,

                    include:
                        includeSalesOrderDetails,

                    orderBy: {
                        createdAt: "desc"
                    },

                    ...(isExport ? {} : { skip, take: limit })
                }),

                prisma.salesOrder.count({
                    where
                })
            ]);


        return {

            data,

            meta: {

                page,
                limit,
                total,

                totalPages:
                    Math.ceil(
                        total / limit
                    ),

                hasNextPage:
                    page * limit < total,

                hasPreviousPage:
                    page > 1
            }
        };
    }


    /* ============================================================
    * GET SALES INVOICE ENTRY DATA
    *
    * Used when user selects an SO in Sales Invoice Entry.
    * ============================================================ */

    static async getSalesInvoiceEntry(
        actor: any,
        salesOrderId: string
    ) {

        if (!actor?.id) {
            throw new ApiError(
                "Unauthorized",
                401
            );
        }

        const so =
            await prisma.salesOrder.findUnique({

                where: {
                    id: salesOrderId
                },

                include: {

                    agency: true,

                    branch: true,

                    items: {
                        include: {
                            product: true
                        }
                    },

                    sales: {
                        select: {
                            id: true,
                            invoiceNo: true,
                            status: true
                        }
                    }
                }
            });

        if (!so) {
            throw new ApiError(
                "Sales order not found",
                404
            );
        }

        this.validateBranchAccess(
            actor,
            so.branchId
        );

        if (
            so.status !==
            SalesOrderStatus.APPROVED
        ) {
            throw new ApiError(
                "Only approved sales orders can be used for Sales Invoice Entry",
                400
            );
        }

        const advanceSummary =
            await TransactionService.getOrderAdvanceSummary(
                so,
                "SO"
            );

        return {

            salesOrderId:
                so.id,

            soNo:
                so.soNo,

            soDate:
                so.soDate,

            remarks:
                so.remarks,

            agency: {
                id:
                    so.agency.id,

                name:
                    so.agency.name,

                stateCode:
                    so.agency.stateCode
            },

            branch: {
                id:
                    so.branch.id,

                name:
                    so.branch.name,

                code:
                    so.branch.code,

                gstin:
                    so.branch.gstin,

                stateCode:
                    so.branch.stateCode
            },

            advanceSummary,

            orderType: so.orderType,

            subtotalAmount: Number(so.subtotalAmount),
            cgstAmount: Number(so.cgstAmount),
            sgstAmount: Number(so.sgstAmount),
            igstAmount: Number(so.igstAmount),
            grandTotal: Number(so.grandTotal),

            items:
                so.items.map(item => ({

                    salesOrderItemId:
                        item.id,

                    assetName:
                        item.assetName,

                    ledgerId:
                        item.ledgerId,

                    productId:
                        item.productId,

                    productName:
                        item.assetName || item.product?.name,

                    hsnNo:
                        item.product?.hsnNo || null,

                    gstPercent:
                        Number(
                            item.gstPercent ||
                            item.product?.applicableGST ||
                            0
                        ),

                    orderedQuantity:
                        Number(item.quantity),

                    /*
                    * Default actual quantity to SO quantity.
                    * User may edit it before creating Sale.
                    */
                    quantity:
                        Number(item.quantity),

                    unit:
                        item.unit,

                    /*
                    * Default actual price to SO price.
                    * User may edit it.
                    */
                    sellingPrice:
                        Number(item.sellingPrice),

                    /*
                    * SO doesn't know the actual batch.
                    */
                    batchId:
                        null
                }))
        };
    }


    /* ============================================================
    * GET SALES ORDER PDF DATA
    * ============================================================ */

    private static async getSalesOrderPdfData(
        salesOrderId: string,
    ) {

        const so =
            await prisma.salesOrder.findUnique({

                where: {
                    id: salesOrderId
                },

                include: {

                    agency: true,

                    branch: true,

                    createdBy: {
                        select: {
                            id: true,
                            name: true
                        }
                    },

                    approvedBy: {
                        select: {
                            id: true,
                            name: true
                        }
                    },

                    items: {

                        include: {
                            product: true
                        },

                        orderBy: {
                            createdAt: "asc"
                        }
                    }
                }
            });


        if (!so) {

            throw new ApiError(
                "Sales order not found",
                404
            );
        }


        if (
            so.status !==
            SalesOrderStatus.APPROVED
        ) {

            throw new ApiError(
                "PDF can only be generated for an approved Sales Order",
                400
            );
        }


        const setting =
            await prisma.setting.findFirst();


        return {

            company: {

                name:
                    "AG ASHTAVINAYAKA PVT LTD",

                logo:
                    setting?.sellerLogo ||
                    null,

                signature:
                    setting?.signatureImage ||
                    null,

                addressLine1:
                    so.branch.addressLine1,

                addressLine2:
                    so.branch.addressLine2,

                city:
                    so.branch.city,

                state:
                    so.branch.state,

                pinCode:
                    so.branch.pinCode,

                phone:
                    so.branch.phnNumber,

                email:
                    so.branch.email,

                gstin:
                    so.branch.gstin
            },


            branch: {

                id:
                    so.branch.id,

                name:
                    so.branch.name,

                code:
                    so.branch.code,

                addressLine1:
                    so.branch.addressLine1,

                addressLine2:
                    so.branch.addressLine2,

                city:
                    so.branch.city,

                state:
                    so.branch.state,

                pinCode:
                    so.branch.pinCode,

                phone:
                    so.branch.phnNumber,

                email:
                    so.branch.email,

                gstin:
                    so.branch.gstin
            },


            customer: {

                id:
                    so.agency.id,

                name:
                    so.agency.name,

                contactPerson:
                    so.agency.contactPerson,

                addressLine1:
                    so.agency.addressLine1,

                addressLine2:
                    so.agency.addressLine2,

                city:
                    so.agency.city,

                state:
                    so.agency.state,

                pinCode:
                    so.agency.pinCode,

                mobileNumber:
                    so.agency.mobileNumber,

                email:
                    so.agency.email,

                gstin:
                    so.agency.gstin
            },


            so: {
                id: so.id,

                soNo: so.soNo,

                soDate: formatISTDateOnly(
                    so.soDate
                ),

                status: so.status,

                remarks:
                    so.remarks,

                subtotalAmount:
                    this.formatMoney(
                        so.subtotalAmount
                    ),

                issuer:
                    "ASHTAVINAYAKA",

                createdBy:
                    so.createdBy?.name ||
                    "-",

                approvedBy:
                    so.approvedBy?.name ||
                    "-",

                approvedAt:
                    formatISTDateOnly(
                        so.approvedAt
                    )
            },


            items:
                so.items.map(
                    (item, index) => ({

                        slNo: index + 1,

                        id: item.id,
                        productId: item.productId,

                        name:
                            item.product.name,

                        description:
                            item.product.description?.trim() ||
                            null,

                        disclaimer:
                            item.product.disclaimer?.trim() ||
                            null,

                        quantity:
                            Number(
                                item.quantity
                            ).toLocaleString(
                                "en-IN",
                                {
                                    maximumFractionDigits: 3
                                }
                            ),

                        unit:
                            item.unit,

                        sellingPrice:
                            this.formatMoney(
                                item.sellingPrice
                            ),

                        totalAmount:
                            this.formatMoney(
                                item.totalAmount
                            )
                    })
                )
        };
    }

    /* ============================================================
    * GENERATE SALES ORDER PDF
    * ============================================================ */

    static async generateSalesOrderPdf(
        actor: any,
        salesOrderId: string
    ) {

        await this.ensurePermission(
            actor,
            "SALES_ORDER:VIEW"
        );

        if (!actor?.id) {

            throw new ApiError(
                "Unauthorized",
                401
            );
        }


        const so =
            await prisma.salesOrder.findUnique({

                where: {
                    id: salesOrderId
                },

                select: {
                    id: true,
                    branchId: true,
                    status: true
                }
            });


        if (!so) {

            throw new ApiError(
                "Sales order not found",
                404
            );
        }


        this.validateBranchAccess(
            actor,
            so.branchId
        );


        if (
            so.status !==
            SalesOrderStatus.APPROVED
        ) {

            throw new ApiError(
                "PDF is available only after Sales Order approval",
                400
            );
        }


        const data =
            await this.getSalesOrderPdfData(
                salesOrderId
            );


        const pdf =
            await SalesOrderRenderer
                .generatePdf(data);


        return {

            pdf,

            soNo:
                data.so.soNo
        };
    }
}
