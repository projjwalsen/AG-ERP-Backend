import { formatISTDateOnly } from "../../core/utils/loc.utils";
import { ExportColumn } from "../../core/utils/export.service";
import { money, MONEY_FMT } from "./export-meta";

export const journalExportColumns: ExportColumn<any>[] = [
    { header: "Journal Date", value: (row) => formatISTDateOnly(row.journalDate || row.createdAt), width: 16 },
    { header: "Voucher No", value: (row) => row.voucherNo || row.voucher?.voucherNo || "-", width: 20 },
    { header: "Journal Head", value: (row) => row.journalHead?.name || "-", width: 28 },
    { header: "Category", value: (row) => row.category?.name || row.categoryPath || "-", width: 24 },
    { header: "Branch", value: (row) => row.branch?.name || "-", width: 28 },
    { header: "Agency", value: (row) => row.agency?.name || "-", width: 28 },
    { header: "Direction", value: (row) => row.direction || "-", width: 12 },
    { header: "Amount", value: (row) => money(row.amount), width: 16, numFmt: MONEY_FMT },
    { header: "CGST", value: (row) => money(row.cgstAmount), width: 12, numFmt: MONEY_FMT },
    { header: "SGST", value: (row) => money(row.sgstAmount), width: 12, numFmt: MONEY_FMT },
    { header: "IGST", value: (row) => money(row.igstAmount), width: 12, numFmt: MONEY_FMT },
    { header: "Reverse Charge", value: (row) => (row.rcmAccount ? "Auto RCM entry" : row.isRcm ? "Yes" : "No"), width: 16 },
    { header: "Reference Invoice", value: (row) => row.referenceSale?.invoiceNo || row.referencePurchase?.invoiceNo || "-", width: 22 },
    { header: "Payment Mode", value: (row) => row.paymentMode || "-", width: 14 },
    { header: "Payment Through", value: (row) => row.paymentThrough || "-", width: 16 },
    { header: "Status", key: "status", width: 14 },
    { header: "Remarks", value: (row) => row.remarks || "-", width: 32 },
    { header: "Created By", value: (row) => row.createdBy?.name || "-", width: 20 },
    { header: "Created On", value: (row) => formatISTDateOnly(row.createdAt), width: 16 },
];
