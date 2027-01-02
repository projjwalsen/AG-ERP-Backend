import { AsyncLocalStorage } from "async_hooks";
import type { RequestHandler } from "express";
import { ApiError } from "../../core/middleware/errorHandler";
import { prisma } from "../../config/db";
import { Express } from "express";
import { PurchaseService } from "../purchase/purchase.service";
import { SalesService } from "../sales/sales.service";
import { JournalService } from "../journal/journal.service";
import { ExcelImportService } from "./excelImport.service";
import { ImportResolver } from "./import.resolver";
import multer from "multer";
import pLimit from "p-limit";
import * as XLSX from "xlsx";
import ExcelJS from "exceljs";
import { randomUUID } from "crypto";

type ImportErrorReport = {
    buffer: Buffer;
    fileName: string;
    expiresAt: number;
};

type ImportSummary = {
    total: number;
    processed: number;
    success: number;
    failed: number;
    percentage: number;
    errors: any[];
    errorReport?: {
        reportId: string;
        fileName: string;
    };
};

const importErrorReports = new Map<string, ImportErrorReport>();

function sourceRowValue(
    row: Record<string, any>,
    header: string
) {
    const normalizedHeader =
        ExcelImportService.normalizeHeader(header);

    const key = Object.keys(row).find(
        value =>
            ExcelImportService.normalizeHeader(value) === normalizedHeader
    );

    return key ? row[key] : undefined;
}

export async function createImportErrorReport(
    worksheet: XLSX.WorkSheet | Array<{
        worksheet: XLSX.WorkSheet;
        sheetName?: string;
        headerRow?: number;
    }>,
    errors: any[],
    headerRow?: number,
    filePrefix = "import"
) {
    const sources = Array.isArray(worksheet)
        ? worksheet
        : [{ worksheet, sheetName: undefined, headerRow }];
    const rowsByVoucher = new Map<string, Record<string, any>[]>();

    for (const source of sources) {
        const sourceRows = XLSX.utils.sheet_to_json<Record<string, any>>(
            source.worksheet,
            {
                range: (source.headerRow || headerRow || 3) - 1,
                defval: "",
                raw: false
            }
        );
        let currentVoucher = "";

        for (const row of sourceRows) {
            const voucherNo = String(
                sourceRowValue(row, "Voucher No") ||
                sourceRowValue(row, "Vch No") ||
                ""
            ).trim();

            if (voucherNo) {
                currentVoucher = voucherNo;
            }

            if (!currentVoucher) {
                continue;
            }

            const key = `${source.sheetName || ""}\u0000${currentVoucher}`;
            const rows = rowsByVoucher.get(key) || [];
            rows.push(source.sheetName
                ? { ...row, "Source Sheet": source.sheetName }
                : row);
            rowsByVoucher.set(key, rows);
        }
    }

    const selectedRows: Record<string, any>[] = [];

    for (const error of errors) {
        const sourceSheet = String(error.sourceSheet || "");
        const voucherNo = String(error.voucherNo || "").trim();
        const rows =
            rowsByVoucher.get(`${sourceSheet}\u0000${voucherNo}`) ||
            rowsByVoucher.get(`\u0000${voucherNo}`) ||
            [];

        if (rows.length === 0) {
            selectedRows.push({
                "Voucher No": error.voucherNo,
                "Invoice No": error.invoiceNo || "",
                "Source Sheet": sourceSheet,
                "Source Row": error.sourceRow || "",
                "Import Error": error.error || "Unknown import error",
                "Error Code": error.code || "",
                "Error Meta": error.meta
                    ? JSON.stringify(error.meta)
                    : ""
            });
            continue;
        }

        for (const row of rows) {
            selectedRows.push({
                ...row,
                "Import Error": error.error || "Unknown import error",
                "Error Code": error.code || "",
                "Error Meta": error.meta
                    ? JSON.stringify(error.meta)
                    : ""
            });
        }
    }

    const columns: string[] = [];

    for (const row of selectedRows) {
        for (const key of Object.keys(row)) {
            if (!columns.includes(key)) {
                columns.push(key);
            }
        }
    }

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Import Errors");

    sheet.columns = columns.map(key => ({
        header: key,
        key,
        width: Math.min(
            Math.max(key.length + 2, 14),
            45
        )
    }));

    sheet.addRows(
        selectedRows.map(row =>
            columns.map(column => row[column] ?? "")
        )
    );

    const header = sheet.getRow(1);
    //@ts-ignore
    header.font = { bold: true, color: "FFFFFFFF" };
    header.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF1F4E78" }
    };
    header.alignment = { vertical: "middle" };

    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.autoFilter = {
        from: "A1",
        to: `${sheet.getColumn(columns.length).letter}1`
    };

    const errorColumn = columns.indexOf("Import Error") + 1;
    if (errorColumn > 0) {
        sheet.getColumn(errorColumn).width = 65;
    }

    const reportId = randomUUID();
    const fileName = `${filePrefix}-import-errors-${reportId}.xlsx`;
    const buffer = Buffer.from(
        await workbook.xlsx.writeBuffer()
    );

    importErrorReports.set(reportId, {
        buffer,
        fileName,
        expiresAt: Date.now() + 24 * 60 * 60 * 1000
    });

    return {
        reportId,
        fileName
    };
}

export function getImportErrorReport(reportId: string) {
    const report = importErrorReports.get(reportId);

    if (!report || report.expiresAt < Date.now()) {
        importErrorReports.delete(reportId);
        return undefined;
    }

    return report;
}

/**
 * Store a compact error report when the source is not a voucher register
 * (for example, the opening-balance Trial Balance importer).
 */
export async function createSimpleImportErrorReport(
    rows: Array<Record<string, unknown>>,
    filePrefix = "import"
) {
    const columns = Array.from(new Set(
        rows.flatMap(row => Object.keys(row))
    ));
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Import Errors");

    sheet.columns = columns.map(column => ({
        header: column,
        key: column,
        width: column === "Failure Reason" ? 70 : Math.min(Math.max(column.length + 2, 14), 40)
    }));
    sheet.addRows(rows.map(row => columns.map(column => row[column] ?? "")));

    const header = sheet.getRow(1);
    //@ts-ignore ExcelJS accepts this style object at runtime.
    header.font = { bold: true, color: "FFFFFFFF" };
    header.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF1F4E78" }
    };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    if (columns.length > 0) {
        sheet.autoFilter = {
            from: "A1",
            to: `${sheet.getColumn(columns.length).letter}1`
        };
    }

    const reportId = randomUUID();
    const fileName = `${filePrefix}-import-errors-${reportId}.xlsx`;
    importErrorReports.set(reportId, {
        buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
        fileName,
        expiresAt: Date.now() + 24 * 60 * 60 * 1000
    });

    return { reportId, fileName };
}

export class ImportService {
    

    static async importWorkbook(
        actor: any,
        file: Express.Multer.File,
        type: "PURCHASE" | "SALE",
        onProgress?: (summary:any)=>void
    ) {

        ImportResolver.clearCache();
        

        const workbook =
            ExcelImportService.readExcel(
                file.buffer
            );

        const worksheet =
            ExcelImportService.getWorkSheet(
                workbook
            );

        const sourceWorksheet = worksheet;

        const headerRow =
            ExcelImportService.detectHeaderRow(
                worksheet,
                type
            );

        const rawRows =
            ExcelImportService.readRows(worksheet, {
                headerRow
            });

        const validationErrors: any[] = [];

        const parsedRows =
            ExcelImportService.parseRows(
                rawRows,
                type,
                validationErrors
            );

        if (
            type === "SALE" &&
            parsedRows.some(row =>
                /\b(?:SCRAP|WASTE|WASTAGE)\b/i.test(
                    String(row?.particulars || "")
                )
            )
        ) {
            await ImportResolver.ensureScrapDrumsProduct();
        }

            console.log("Parsed Rows:", parsedRows.length);

console.log(
    parsedRows.slice(0, 10).map(r => ({
        voucher: r.voucherNo,
        voucherDate: r.voucherDate,
        iso: r.voucherDate?.toISOString()
    }))
);


        let rowsToImport = parsedRows;


console.log("Rows To Import:", rowsToImport.length);


        const vouchers =
            ExcelImportService
                .groupAndValidateVouchers(
                    rowsToImport,
                    type,
                    validationErrors
                );

                const seen = new Set<string>();

                const uniqueVouchers =
                    vouchers.filter(v => {

                        const supplierKey =
                            type === "PURCHASE"
                                ? (
                                    v.agencyGSTIN?.trim().toUpperCase() ||
                                    v.agencyName?.trim().toUpperCase() ||
                                    ""
                                )
                                : "";

                        const key =
                            `${supplierKey}|${v.invoiceNo}|${v.voucherNo}`;

                        if (seen.has(key)) {
                            console.log("Duplicate voucher skipped", key);
                            return false;
                        }

                        seen.add(key);
                        return true;
                    });
        console.log("VOUCHERS =", uniqueVouchers.length);
        const summary: ImportSummary = {

            total:
                uniqueVouchers.length +
                validationErrors.length,

            processed: validationErrors.length,

            success: 0,

            failed: validationErrors.length,

            percentage: 0,

            errors: validationErrors,

            errorReport: undefined as
                | {
                    reportId: string;
                    fileName: string;
                }
                | undefined

        };

        if (validationErrors.length > 0) {
            onProgress?.({
                processed: summary.processed,
                total: summary.total,
                success: summary.success,
                failed: summary.failed,
                percentage: Number(
                    (
                        summary.processed /
                        summary.total *
                        100
                    ).toFixed(2)
                ),
                currentVoucher:
                    validationErrors[validationErrors.length - 1]
                        .voucherNo
            });
        }


            const limit = pLimit(1); // trying 2

            await Promise.all(

                uniqueVouchers.map(voucher =>

                    limit(async () => {

                        try {

                            if (type === "PURCHASE") {

                                const payload =
                                    await ImportResolver.buildPurchasePayload(voucher);

                                const purchase =
                                    await PurchaseService.createPurchase(
                                        actor,
                                        payload,
                                        { importMode: true }
                                    );

                                await PurchaseService.approvePurchase(
                                    actor,
                                    purchase.id
                                );

                            } else {

                                if (voucher.isCancelled) {
                                    await ImportResolver.createCancelledSaleRecord(
                                        actor,
                                        voucher
                                    );
                                    summary.success++;
                                    return;
                                }

                                const payload =
                                    await ImportResolver.buildSalePayload(voucher);

                                const exists =
                                    await prisma.sale.findUnique({
                                        where: {
                                            invoiceNo: payload.invoiceNo
                                        }
                                    });

                                if (exists) {
                                    throw new Error(
                                        `Invoice ${payload.invoiceNo} was not imported because it already exists in the system.`
                                    );
                                }

                                const existingSale =
                                    await prisma.sale.findFirst({
                                        where: {
                                            invoiceNo: payload.invoiceNo
                                        }
                                    });

                                if (existingSale) {
                                    throw new Error(
                                        `Invoice ${payload.invoiceNo} was not imported because it is a duplicate.`
                                    );
                                }

                                const sale =
                                    payload.items.length === 0
                                        ? await SalesService.createImportedServiceSale(
                                            actor,
                                            payload
                                        )
                                        : await SalesService.createSale(
                                            actor,
                                            {
                                                ...payload,
                                                deferStockValidation: true
                                            }
                                        );

                                await SalesService.approveSale(
                                    actor,
                                    sale.id
                                );

                                if (voucher.isHiringCharge) {
                                    const journalPayload =
                                        await ImportResolver.buildJournalPayload(actor, {
                                            voucherNo: voucher.voucherNo,
                                            invoiceNo: voucher.invoiceNo,
                                            voucherType: "HIRING CHARGES",
                                            date: voucher.voucherDate,
                                            particulars: voucher.narration || "Hiring Charges",
                                            debitAmount: 0,
                                            // Hiring Charges is the income component of the
                                            // invoice. GST belongs to the tax heads, so the
                                            // hiring income journal must use the dedicated
                                            // service subtotal, not the invoice grand total.
                                            creditAmount: voucher.importedTotals?.subTotal || 0,
                                            saleId: sale.id,
                                            importKey: `HIRING_CHARGES_SALE_${sale.id}`
                                        });
                                    const journal = await JournalService.createJournal(actor, journalPayload);
                                    await JournalService.approveJournal(actor, journal.id);
                                }

                            }

                            summary.success++;

                        } catch (error: any) {

                            console.error("\n================ FAILED =================");

                            console.error("Voucher :", voucher.voucherNo);

                            console.error("Code    :", error.code);

                            console.error("Message :", error.message);

                            console.error("Meta    :", error.meta);

                            console.error("Stack   :", error.stack);

                            console.error("=========================================\n");

                            summary.failed++;

                            summary.errors.push({

                                voucherNo: voucher.voucherNo,

                                invoiceNo: voucher.invoiceNo,

                                code: error.code,

                                meta: error.meta || {
                                    agencyName: voucher.agencyName,
                                    narration: voucher.narration,
                                    rows: voucher.rows.map(row => ({
                                        particulars: row.particulars,
                                        sourceParticulars: row.sourceParticulars,
                                        quantity: row.quantity,
                                        unit: row.unit,
                                        rate: row.rate,
                                        raw: row.raw
                                    }))
                                },

                                error: error.message

                            });

                        } finally {

                            summary.processed++;

                            summary.percentage = Number(

                                (
                                    summary.processed /
                                    summary.total *
                                    100
                                ).toFixed(2)

                            );

                            onProgress?.({
                                processed: summary.processed,
                                total: summary.total,
                                success: summary.success,
                                failed: summary.failed,
                                percentage: summary.percentage,
                                currentVoucher: voucher.voucherNo
                            });

                            console.log(

                                `[${summary.processed}/${summary.total}] ${summary.percentage}% - ${voucher.voucherNo}`

                            );
                        }

                    })

                )

            );


        if (summary.errors.length > 0) {
            summary.errorReport =
                await createImportErrorReport(
                    sourceWorksheet,
                    summary.errors,
                    headerRow,
                    type.toLowerCase()
                );
        }

        return summary;

    }

}


const upload = multer({

    storage:
        multer.memoryStorage(),

    limits: {

        fileSize:
            20 * 1024 * 1024

    },

    fileFilter(
        req,
        file,
        cb
    ) {

        const allowed = [

            "application/vnd.ms-excel",

            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

        ];

        if (

            allowed.includes(file.mimetype)

        ) {

            cb(null, true);

        }

        else {

            cb(

                new Error(
                    "Only Excel files are allowed."
                )

            );

        }

    }

});

/** Multer finishes in a stream callback, which loses the request's branch scope. */
export const importExcel = {
    single: (field: string): RequestHandler => (req, res, next) =>
        upload.single(field)(req, res, AsyncLocalStorage.bind((error?: unknown) => {
            if (error) return next(error);
            const actor = (req as any).user;
            const branchId = req.body?.branchId;
            // Form fields are only readable now, after the shared body check has run.
            if (branchId && actor?.branchAccessType !== "ALL" && !(actor?.branchIds || [actor?.branchId]).includes(branchId)) {
                return next(new ApiError("You do not have access to this branch's data", 403));
            }
            next();
        }))
};
