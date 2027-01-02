import { Request, Response, NextFunction } from "express";
import { VoucherType } from "@prisma/client";
import { PurchaseService } from "./purchase.service";
import { purchaseExportColumns } from "../exports/purchase.export";
import { exportModuleList, isExportQuery } from "../exports/export-meta";
import { parseISTDateRange } from "../../core/utils/loc.utils";
import { exportColumnOptions, exportTotalLabelColumn, selectExportColumns } from "../exports/export-column-selection";

export const getPurchaseExportColumns = (_req: Request, res: Response) => {
    return res.status(200).json({ success: true, data: exportColumnOptions(purchaseExportColumns) });
};

export const createPurchase = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const actor = (req as any).user;
        const {
            agencyId,
            branchId,
            invoiceNo,

            invoiceDate,
            supplierInvoiceDate,
            voucherType,
            isRcm,

            otherReference,

            roundOffAmount,
            subtotalAmount,
            totalCGSTAmount,
            totalSGSTAmount,
            totalIGSTAmount,
            totalGSTAmount,
            grandTotal,
            isTdsApplicable,
            tdsPercent,
            tdsAmount,
            tdsCategoryId,
            isTcsApplicable,
            tcsPercent,
            tcsAmount,
            tcsCategoryId,

            remarks,
            path,
            purchaseOrderId,
            applyAdvance,

            transport,

            items,
        } = req.body;

        const newPurchase = await PurchaseService.createPurchase(actor, {
            agencyId,
            branchId,
            invoiceNo,
            invoiceDate,
            supplierInvoiceDate,
            voucherType: voucherType || VoucherType.PURCHASE,
            isRcm,
            otherReference,
            roundOffAmount,
            subtotalAmount,
            totalCGSTAmount,
            totalSGSTAmount,
            totalIGSTAmount,
            totalGSTAmount,
            grandTotal,
            isTdsApplicable,
            tdsPercent,
            tdsAmount,
            tdsCategoryId,
            isTcsApplicable,
            tcsPercent,
            tcsAmount,
            tcsCategoryId,
            remarks,
            path,
            purchaseOrderId,
            applyAdvance,
            transport,
            items,
        });

        return res.status(201).json({
            success: true,
            message: "Purchase created successfully",
            data: newPurchase
        });
    } catch (error) {
        next(error);
    }
}


export const getAllPurchases = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const actor = (req as any).user;
        const { page, limit, branchId, status, voucherType, search, path, fromDate, toDate } = (req as any).query;
        const isExport = isExportQuery(req.query.export);
        const columns = isExport ? selectExportColumns(purchaseExportColumns, req.query.columns) : undefined;
        const dateRange = parseISTDateRange(
            fromDate ? String(fromDate) : undefined,
            toDate ? String(toDate) : undefined
        );

        const purchases = await PurchaseService.getAllPurchases(actor, { 
            page: Number(page) || 1,
            limit: Number(limit) || 10,
            branchId,
            status,
            voucherType: voucherType as VoucherType,
            search,
            path,
            ...dateRange,
            export: isExport
        });

        if (isExport) {
            return exportModuleList(res, {
                filename: `purchases_${Date.now()}`,
                title: "PURCHASE REGISTER",
                sheetName: "Purchase Register",
                columns,
                data: purchases.data,
                totalLabelColumn: exportTotalLabelColumn(columns),
                period: fromDate || toDate ? `${fromDate || "Start"} to ${toDate || "Till date"}` : undefined,
                filters: { Search: search, Status: status, "Voucher Type": voucherType, Branch: branchId }
            });
        }

        return res.status(200).json({
            success: true,
            message: "Purchases retrieved successfully",
            data: purchases
        });

    } catch (error) {
        next(error);
    }
}


export const getPurchaseById = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const actor = (req as any).user;
        const { purchaseId } = (req as any).params;

        const purchase = await PurchaseService.getPurchaseById(actor, purchaseId);

        return res.status(200).json({
            success: true,
            message: "Purchase retrieved successfully",
            data: purchase
        });
    } catch (error) {
        next(error);
    }
}


export const approvePurchase = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const actor = (req as any).user;
        const { purchaseId } = (req as any).params;

        const approvedPurchase = await PurchaseService.approvePurchase(actor, purchaseId);

        return res.status(200).json({
            success: true,
            message: "Purchase approved successfully",
            data: approvedPurchase
        });
    } catch (error) {
        next(error);
    }
}


export const rejectPurchase = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const actor = (req as any).user;
        const { purchaseId } = (req as any).params;

        const rejectedPurchase = await PurchaseService.rejectPurchase(actor, purchaseId);

        return res.status(200).json({
            success: true,
            message: "Purchase rejected successfully",
            data: rejectedPurchase
        });
    } catch (error) {
        next(error);
    }
}


export const updatePurchase = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const actor = (req as any).user;
        const { purchaseId } = (req as any).params;
        const {
            agencyId,
            branchId,
            invoiceNo,
            invoiceDate,
            supplierInvoiceDate,
            otherReference,
            roundOffAmount,
            remarks,
            path,
            applyAdvance,
            isRcm,
            transport,
            items,
        } = req.body;

        const updatedPurchase = await PurchaseService.updatePurchase(actor, purchaseId, {
            agencyId,
            branchId,
            invoiceNo,
            invoiceDate,
            supplierInvoiceDate,
            otherReference,
            roundOffAmount,
            remarks,
            path,
            applyAdvance,
            isRcm,
            transport,
            items,
        });

        return res.status(200).json({
            success: true,
            message: "Purchase updated successfully",
            data: updatedPurchase
        });
    } catch (error) {
        next(error);
    }
}

export const uploadPurchaseAttachment = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    try {
        const actor = (req as any).user;
        const { purchaseId } = (req as any).params;
        const file = (req as any).file as Express.Multer.File | undefined;

        const attachment = await PurchaseService.uploadPurchaseAttachment(
            actor,
            purchaseId,
            file
        );

        return res.status(200).json({
            success: true,
            message: "Purchase attachment uploaded successfully",
            data: attachment
        });
    } catch (error) {
        next(error);
    }
};

export const viewPurchaseAttachment = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    try {
        const actor = (req as any).user;
        const { purchaseId } = (req as any).params;

        const file = await PurchaseService.getPurchaseAttachmentFile(
            actor,
            purchaseId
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

export const deletePurchaseAttachment = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    try {
        const actor = (req as any).user;
        const { purchaseId } = (req as any).params;

        const result = await PurchaseService.deletePurchaseAttachment(
            actor,
            purchaseId
        );

        return res.status(200).json({
            success: true,
            message: "Purchase attachment deleted successfully",
            data: result
        });
    } catch (error) {
        next(error);
    }
};
