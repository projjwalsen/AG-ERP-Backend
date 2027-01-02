import { Request, Response, NextFunction } from "express";
import { SalesService } from "./sales.service";
import { salesExportColumns } from "../exports/sales.export";
import { exportModuleList, isExportQuery } from "../exports/export-meta";
import { parseISTDateRange } from "../../core/utils/loc.utils";
import { exportColumnOptions, exportTotalLabelColumn, selectExportColumns } from "../exports/export-column-selection";

export const getSalesExportColumns = (_req: Request, res: Response) => {
    return res.status(200).json({ success: true, data: exportColumnOptions(salesExportColumns) });
};

export const createSale = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const actor = (req as any).user;
        const {
            agencyId,
            branchId,
            salesOrderId,
            billingAddressId,
            shippingAddressId,

            invoiceNo,
            invoiceDate,

            remarks,

            voucherType,

            otherReference,

            irn,
            ackNo,
            ackDate,
            qrCodeImage,
            modeOfPayment,
            referenceNo,
            referenceDate,

            roundOffAmount,
            isTdsApplicable,
            tdsPercent,
            tdsAmount,
            tdsCategoryId,
            isTcsApplicable,
            tcsPercent,
            tcsAmount,
            tcsCategoryId,

            transport,

            bankAccountId,
            applyAdvance,
            isRcm,

            items
        } = req.body;

        const sale = await SalesService.createSale(actor, {
            agencyId,

            branchId,

            invoiceNo,

            invoiceDate,

            remarks,

            voucherType,

            otherReference,

            irn,
            ackNo,
            ackDate,
            qrCodeImage,
            modeOfPayment,
            referenceNo,
            referenceDate,

            roundOffAmount,
            isTdsApplicable,
            tdsPercent,
            tdsAmount,
            tdsCategoryId,
            isTcsApplicable,
            tcsPercent,
            tcsAmount,
            tcsCategoryId,

            transport,

            bankAccountId,
            salesOrderId,
            billingAddressId,
            shippingAddressId,
            applyAdvance,
            isRcm,

        items
        });

        return res.status(201).json({
            success: true,
            message: "Sale created successfully",
            data: sale
        })
        
    } catch (error) {
        next(error);
    }
}


export const getAllSales = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const actor = (req as any).user;

        const { page, limit, branchId, status, search, fromDate, toDate } = (req as any).query;
        const isExport = isExportQuery(req.query.export);
        const columns = isExport ? selectExportColumns(salesExportColumns, req.query.columns) : undefined;
        const dateRange = parseISTDateRange(
            fromDate ? String(fromDate) : undefined,
            toDate ? String(toDate) : undefined
        );

        const sales = await SalesService.getAllSales(actor, { 
            page: Number(page) || 1,
            limit: Number(limit) || 10,
            branchId,
            status,
            search,
            ...dateRange,
            export: isExport
        });

        if (isExport) {
            return exportModuleList(res, {
                filename: `sales_${Date.now()}`,
                title: "SALES REGISTER",
                sheetName: "Sales Register",
                columns,
                data: sales.data,
                totalLabelColumn: exportTotalLabelColumn(columns),
                period: fromDate || toDate ? `${fromDate || "Start"} to ${toDate || "Till date"}` : undefined,
                filters: { Search: search, Status: status, Branch: branchId }
            });
        }

        return res.status(200).json({
            success: true,
            message: "Sales retrieved successfully",
            data: sales
        });
    } catch (error) {
        next(error);
    }
}


export const getSaleById = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const actor = (req as any).user;
        const { saleId } = (req as any).params;

        const sale = await SalesService.getSaleById(actor, saleId);

        return res.status(200).json({
            success: true,
            message: "Sale retrieved successfully",
            data: sale
        });

    } catch (error) {
        next(error);
    }
}


export const approveSale = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const actor = (req as any).user;
        const { saleId } = (req as any).params;

        const approvedSale = await SalesService.approveSale(actor, saleId);

        return res.status(200).json({
            success: true,
            message: "Sale approved successfully",
            data: approvedSale
        });
    } catch (error) {
        next(error);
    }
}


export const rejectSale = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const actor = (req as any).user;
        const { saleId } = (req as any).params;
        const { remarks } = req.body;

        const rejectedSale = await SalesService.rejectSale(actor, saleId, remarks);

        return res.status(200).json({
            success: true,
            message: "Sale rejected successfully",
            data: rejectedSale
        });
    } catch (error) {
        next(error);
    }
}


export const updateSale = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const actor = (req as any).user;
        const { saleId } = (req as any).params;
        const {
            agencyId,
            branchId,
            billingAddressId,
            shippingAddressId,

            invoiceNo,
            invoiceDate,

            remarks,

            voucherType,

            otherReference,

            irn,
            ackNo,
            ackDate,
            qrCodeImage,
            modeOfPayment,
            referenceNo,
            referenceDate,

            roundOffAmount,

            transport,

            bankAccountId,
            applyAdvance,
            isRcm,

            items
        } = req.body;


        const updatedSale = await SalesService.updateSale(actor, saleId, {
            agencyId,

            branchId,
            billingAddressId,
            shippingAddressId,

            invoiceNo,

            invoiceDate,

            remarks,

            voucherType,

            otherReference,

            irn,
            ackNo,
            ackDate,
            qrCodeImage,
            modeOfPayment,
            referenceNo,
            referenceDate,

            roundOffAmount,

            transport,

            bankAccountId,
            applyAdvance,
            isRcm,

            items
        });

        return res.status(200).json({
            success: true,
            message: "Sale updated successfully",
            data: updatedSale
        });
    } catch (error) {
        next(error);
    }
}


export const downloadSalesInvoicePdf = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const actor = (req as any).user;
        const { saleId } = (req as any).params;

        const pdfBuffer = await SalesService.downloadInvoicePDF(actor, saleId);

        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename=sale_${saleId}_invoice.pdf`);
        res.send(pdfBuffer);
    } catch (error) {
        next(error);
    }
}



export const previewSalesInvoice = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const actor = (req as any).user;
        const { saleId } = (req as any).params;

        const pdfBuffer = await SalesService.previewInvoice(actor, saleId);

        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `inline; filename=sale_${saleId}_invoice.pdf`);
        res.send(pdfBuffer);
    } catch (error) {
        next(error);
    }
}

export const uploadSaleAttachment = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    try {
        const actor = (req as any).user;
        const { saleId } = (req as any).params;
        const file = (req as any).file as Express.Multer.File | undefined;

        const attachment = await SalesService.uploadSaleAttachment(
            actor,
            saleId,
            file
        );

        return res.status(200).json({
            success: true,
            message: "Sale attachment uploaded successfully",
            data: attachment
        });
    } catch (error) {
        next(error);
    }
};

export const viewSaleAttachment = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    try {
        const actor = (req as any).user;
        const { saleId } = (req as any).params;

        const file = await SalesService.getSaleAttachmentFile(
            actor,
            saleId
        );

        res.setHeader("Content-Type", file.mimeType);
        res.setHeader(
            "Content-Disposition",
            `inline; filename="${file.originalName.replace(/"/g, "")}"`
        );

        return res.sendFile(file.absolutePath);
    } catch (error) {
        next(error);
    }
};

export const deleteSaleAttachment = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    try {
        const actor = (req as any).user;
        const { saleId } = (req as any).params;

        const result = await SalesService.deleteSaleAttachment(
            actor,
            saleId
        );

        return res.status(200).json({
            success: true,
            message: "Sale attachment deleted successfully",
            data: result
        });
    } catch (error) {
        next(error);
    }
};
