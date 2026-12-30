import { formatISTDateOnly } from "../../core/utils/loc.utils";
import { ExportColumn } from "../../core/utils/export.service";
import { money, MONEY_FMT } from "./export-meta";

export const debitCreditNoteExportColumns: ExportColumn<any>[] = [
    { header: "Note No", key: "noteNo", width: 20 },
    { header: "Note Date", value: (row) => formatISTDateOnly(row.noteDate || row.createdAt), width: 16 },
    { header: "Type", value: (row) => row.type === "CREDIT_NOTE" ? "Credit Note" : "Debit Note", width: 14 },
    { header: "Source", value: (row) => row.sourceType || "-", width: 12 },
    { header: "Agency", value: (row) => row.agency?.name || "-", width: 32 },
    { header: "Branch", value: (row) => row.branch?.name || "-", width: 28 },
    {
        header: "Invoice No",
        value: (row) => row.sale?.invoiceNo || row.purchase?.invoiceNo || row.sourceInvoiceNo || "-",
        width: 20
    },
    { header: "GST %", value: (row) => money(row.gstPercent), width: 10, numFmt: "0.00" },
    { header: "Taxable Amount", value: (row) => money(row.taxableAmount), width: 16, numFmt: MONEY_FMT },
    { header: "CGST", value: (row) => money(row.cgstAmount), width: 12, numFmt: MONEY_FMT },
    { header: "SGST", value: (row) => money(row.sgstAmount), width: 12, numFmt: MONEY_FMT },
    { header: "IGST", value: (row) => money(row.igstAmount), width: 12, numFmt: MONEY_FMT },
    { header: "Total Amount", value: (row) => money(row.totalAmount), width: 16, numFmt: MONEY_FMT },
    { header: "Status", key: "status", width: 14 },
    { header: "Narration", value: (row) => row.narration || "-", width: 32 },
    { header: "Created By", value: (row) => row.createdBy?.name || "-", width: 20 },
    { header: "Created On", value: (row) => formatISTDateOnly(row.createdAt), width: 16 },
];
