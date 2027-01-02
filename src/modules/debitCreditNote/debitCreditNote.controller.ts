import { Request, Response, NextFunction } from "express";
import { DebitCreditNoteService } from "./debitCreditNote.service";
import { DebitCreditNoteSourceType } from "@prisma/client";
import { debitCreditNoteExportColumns } from "../exports/debit-credit-note.export";
import { exportModuleList, isExportQuery } from "../exports/export-meta";
import { parseISTDateRange } from "../../core/utils/loc.utils";

const actor = (req: Request) => (req as any).user;

export const getAgencyInvoices = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    try {

        const invoices =
            await DebitCreditNoteService
                .getAgencyInvoices(
                    actor(req),
                    {
                        sourceType:
                            req.query.sourceType as
                                DebitCreditNoteSourceType,

                        agencyId:
                            req.query.agencyId
                                ? String(req.query.agencyId)
                                : undefined,

                        branchId:
                            req.query.branchId
                                ? String(req.query.branchId)
                                : undefined,

                        search:
                            req.query.search
                                ? String(req.query.search)
                                : undefined
                    }
                );

        return res.status(200).json({
            success: true,
            message:
                "Invoices retrieved successfully",

            data: {
                invoices
            }
        });

    } catch (error) {
        next(error);
    }
};

export const createNote = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const note = await DebitCreditNoteService.createNote(actor(req), req.body);

        return res.status(201).json({
            success: true,
            message: "Debit/Credit note created successfully",
            data: {
                note
            }
        });
    } catch (error) {
        next(error);
    }
};

export const updateNote = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const note = await DebitCreditNoteService.updateNote(
            actor(req),
            (req as any).params.noteId,
            req.body
        );

        return res.status(200).json({
            success: true,
            message: "Debit/Credit note updated successfully",
            data: {
                note
            }
        });
    } catch (error) {
        next(error);
    }
};

export const listNotes = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const fromDate = req.query.fromDate ? String(req.query.fromDate) : undefined;
        const toDate = req.query.toDate ? String(req.query.toDate) : undefined;
        const dateRange = parseISTDateRange(fromDate, toDate);
        const notes = await DebitCreditNoteService.listNotes(actor(req), {
            page:
                Number(req.query.page) || 1,

            limit:
                Number(req.query.limit) || 10,

            agencyId:
                req.query.agencyId as string,

            branchId:
                req.query.branchId as string,

            saleId:
                req.query.saleId as string,

            purchaseId:
                req.query.purchaseId as string,

            sourceType:
                req.query.sourceType as any,

            type:
                req.query.type as any,

            status:
                req.query.status as any,

            search:
                req.query.search
                    ? String(req.query.search)
                    : undefined,

            ...dateRange,
            export:
                isExportQuery(req.query.export)
        });

        if (isExportQuery(req.query.export)) {
            return exportModuleList(res, {
                filename: `debit_credit_notes_${Date.now()}`,
                title: "DEBIT / CREDIT NOTES",
                sheetName: "Dr Cr Notes",
                columns: debitCreditNoteExportColumns,
                data: notes.data,
                filters: {
                    Search: req.query.search,
                    Type: req.query.type,
                    Status: req.query.status,
                    Source: req.query.sourceType,
                    Agency: req.query.agencyId,
                    Branch: req.query.branchId,
                    "From Date": fromDate,
                    "To Date": toDate
                },
                period: fromDate || toDate ? `${fromDate || "Start"} to ${toDate || "Till date"}` : undefined
            });
        }

        return res.status(200).json({
            success: true,
            message: "Debit/Credit notes retrieved successfully",
            data: notes
        });
    } catch (error) {
        next(error);
    }
};

export const getNoteById = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const note = await DebitCreditNoteService.getNoteById(actor(req), (req as any).params.noteId);

        return res.status(200).json({
            success: true,
            message: "Debit/Credit note retrieved successfully",
            data: {
                note
            }
        });
    } catch (error) {
        next(error);
    }
};

export const approveNote = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    try {

        const {
            note,
            pdf
        } =
            await DebitCreditNoteService
                .approveNote(
                    actor(req),
                    (req as any).params.noteId
                );

        const filename =
            `${note.noteNo}.pdf`;

        if (!pdf) {
            return res.status(200).json({
                success: true,
                message: "Note approved and accounting posted. PDF is unavailable because no source invoice was recorded.",
                data: { note }
            });
        }

        res.setHeader(
            "Content-Type",
            "application/pdf"
        );

        res.setHeader(
            "Content-Disposition",
            `inline; filename="${filename}"`
        );

        res.setHeader(
            "Content-Length",
            Buffer.byteLength(pdf)
        );

        return res.status(200).end(
            Buffer.from(pdf)
        );

    } catch (error) {
        next(error);
    }
};

export const approvePendingWithoutPurchase = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    try {
        const result = await DebitCreditNoteService
            .approvePendingWithoutPurchase(actor(req));

        return res.status(200).json({
            success: true,
            message: "Pending purchase-less debit/credit notes processed",
            data: result
        });
    } catch (error) {
        next(error);
    }
};

export const repairApprovedNotesWithoutVoucher = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    try {
        const result = await DebitCreditNoteService
            .repairApprovedNotesWithoutVoucher(actor(req));

        return res.status(200).json({
            success: true,
            message: "Approved debit/credit notes repaired and posted to accounting",
            data: result
        });
    } catch (error) {
        next(error);
    }
};

export const getNotePdf = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    try {

        const {
            pdf,
            note
        } =
            await DebitCreditNoteService
                .generatePdf(
                    actor(req),
                    (req as any).params.noteId
                );

        const download =
            String(req.query.download)
                .toLowerCase() === "true";

        const filename =
            `${note.noteNo}.pdf`;

        res.setHeader(
            "Content-Type",
            "application/pdf"
        );

        res.setHeader(
            "Content-Disposition",
            `${
                download
                    ? "attachment"
                    : "inline"
            }; filename="${filename}"`
        );

        res.setHeader(
            "Content-Length",
            Buffer.byteLength(pdf)
        );

        return res.status(200).end(
            Buffer.from(pdf)
        );

    } catch (error) {

        next(error);

    }
};

export const rejectNote = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const note = await DebitCreditNoteService.rejectNote(
            actor(req),
            (req as any).params.noteId,
            req.body?.remarks
        );

        return res.status(200).json({
            success: true,
            message: "Debit/Credit note rejected successfully",
            data: {
                note
            }
        });
    } catch (error) {
        next(error);
    }
};
