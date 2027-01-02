import {
    Request,
    Response,
    NextFunction
} from "express";

import {
    ProductUnit,
    SalesOrderStatus
} from "@prisma/client";
import { SalesOrderService } from "./so.service";
import { salesOrderExportColumns } from "../exports/sales-order.export";
import { exportModuleList, isExportQuery } from "../exports/export-meta";
import { parseISTDateRange } from "../../core/utils/loc.utils";




const actor = (req: Request) =>
    (req as any).user;


/* ============================================================
 * CREATE SALES ORDER
 * ============================================================ */

export const createSalesOrder = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {

    try {

        const {
            agencyId,
            branchId,
            remarks,
            orderType,
            items
        } = req.body;

        const salesOrder =
            await SalesOrderService
                .createSalesOrder(
                    actor(req),
                    {
                        agencyId,
                        branchId,
                        remarks,
                        orderType,

                        items:
                            Array.isArray(items)
                                ? items.map(
                                    (item: any) => ({
                                        productId:
                                            item.productId,

                                        assetName:
                                            item.assetName,

                                        groupId:
                                            item.groupId,

                                        subGroupId:
                                            item.subGroupId,

                                        ledgerType:
                                            item.ledgerType,

                                        ledgerId:
                                            item.ledgerId,

                                        ledgerName:
                                            item.ledgerName,

                                        quantity:
                                            Number(
                                                item.quantity
                                            ),

                                        unit:
                                            item.unit as ProductUnit,

                                        sellingPrice:
                                            Number(
                                                item.sellingPrice
                                            ),

                                        gstPercent:
                                            item.gstPercent === undefined ||
                                            item.gstPercent === null ||
                                            item.gstPercent === ""
                                                ? undefined
                                                : Number(item.gstPercent)
                                    })
                                )
                                : items
                    }
                );

        return res.status(201).json({
            success: true,

            message:
                "Sales order created successfully",

            data: {
                salesOrder
            }
        });

    } catch (error) {

        next(error);

    }
};


/* ============================================================
 * LIST SALES ORDERS
 * ============================================================ */

export const listSalesOrders = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {

    try {
        const fromDate = req.query.fromDate ? String(req.query.fromDate) : undefined;
        const toDate = req.query.toDate ? String(req.query.toDate) : undefined;
        const dateRange = parseISTDateRange(fromDate, toDate);

        const salesOrders =
            await SalesOrderService
                .listSalesOrders(
                    actor(req),
                    {
                        page:
                            req.query.page
                                ? Number(req.query.page)
                                : undefined,

                        limit:
                            req.query.limit
                                ? Number(req.query.limit)
                                : undefined,

                        agencyId:
                            req.query.agencyId
                                ? String(
                                    req.query.agencyId
                                )
                                : undefined,

                        branchId:
                            req.query.branchId
                                ? String(
                                    req.query.branchId
                                )
                                : undefined,

                        status:
                            req.query.status
                                ? req.query.status as
                                    SalesOrderStatus
                                : undefined,

                        uninvoiced:
                            req.query.uninvoiced === "true",

                        search:
                            req.query.search
                                ? String(
                                    req.query.search
                                )
                                : undefined,

                        ...dateRange,
                        export:
                            isExportQuery(req.query.export)
                    }
                );

        if (isExportQuery(req.query.export)) {
            return exportModuleList(res, {
                filename: `sales_orders_${Date.now()}`,
                title: "SALES ORDERS",
                sheetName: "Sales Orders",
                columns: salesOrderExportColumns,
                data: salesOrders.data,
                filters: {
                    Search: req.query.search,
                    Status: req.query.status,
                    Branch: req.query.branchId,
                    Agency: req.query.agencyId
                },
                period: fromDate || toDate ? `${fromDate || "Start"} to ${toDate || "Till date"}` : undefined
            });
        }

        return res.status(200).json({
            success: true,

            message:
                "Sales orders retrieved successfully",

            data:
                salesOrders
        });

    } catch (error) {

        next(error);

    }
};


/* ============================================================
 * GET SALES ORDER BY ID
 * ============================================================ */

export const getSalesOrderById = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {

    try {

        const salesOrder =
            await SalesOrderService
                .getSalesOrderById(
                    actor(req),
                    (req as any).params.salesOrderId
                );

        return res.status(200).json({
            success: true,

            message:
                "Sales order retrieved successfully",

            data: {
                salesOrder
            }
        });

    } catch (error) {

        next(error);

    }
};


/* ============================================================
 * APPROVE SALES ORDER
 * ============================================================ */

export const approveSalesOrder = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {

    try {

        const salesOrder =
            await SalesOrderService
                .approveSalesOrder(
                    actor(req),
                    (req as any).params.salesOrderId
                );

        return res.status(200).json({
            success: true,

            message:
                "Sales order approved successfully",

            data: {
                salesOrder
            }
        });

    } catch (error) {

        next(error);

    }
};


/* ============================================================
 * REJECT SALES ORDER
 * ============================================================ */

export const rejectSalesOrder = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {

    try {

        const salesOrder =
            await SalesOrderService
                .rejectSalesOrder(
                    actor(req),
                    (req as any).params.salesOrderId,
                    req.body?.remarks
                );

        return res.status(200).json({
            success: true,

            message:
                "Sales order rejected successfully",

            data: {
                salesOrder
            }
        });

    } catch (error) {

        next(error);

    }
};


/* ============================================================
 * SALES INVOICE ENTRY -- Form population endpoint
 * ============================================================ */

export const getSalesInvoiceEntry = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {

    try {

        const data =
            await SalesOrderService
                .getSalesInvoiceEntry(
                    actor(req),
                    (req as any).params.salesOrderId
                );

        return res.status(200).json({
            success: true,

            message:
                "Sales invoice entry data retrieved successfully",

            data
        });

    } catch (error) {

        next(error);
    }
};


export const salesOrderPdf =
    async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {

        try {

            const {
                salesOrderId
            } = (req as any).params;


            const download =
                String(
                    req.query.download
                ).toLowerCase() ===
                "true";


            const result =
                await SalesOrderService
                    .generateSalesOrderPdf(
                        actor(req),
                        salesOrderId
                    );


            const safeSoNo =
                result.soNo
                    .replace(
                        /[^a-zA-Z0-9-_]/g,
                        "_"
                    );


            const fileName =
                `Sales-Order-${safeSoNo}.pdf`;


            res.setHeader(
                "Content-Type",
                "application/pdf"
            );


            res.setHeader(
                "Content-Disposition",

                download
                    ? `attachment; filename="${fileName}"`
                    : `inline; filename="${fileName}"`
            );


            return res.send(
                result.pdf
            );

        } catch (error) {

            next(error);

        }
    };
