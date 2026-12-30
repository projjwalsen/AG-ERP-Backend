import { formatISTDateOnly } from "../../core/utils/loc.utils";
import { ExportColumn } from "../../core/utils/export.service";
import { money, MONEY_FMT } from "./export-meta";

export const transactionColumns: ExportColumn<any>[] = [
    { header: "Transaction No", key: "transactionNo", width: 22 },
    { header: "Reference No", value: (row) => row.transactionRefNo || row.advanceRefNo || "-", width: 22 },
    { header: "Transaction Date", value: (row) => formatISTDateOnly(row.transactionDate || row.createdAt), width: 16 },
    { header: "Direction", key: "direction", width: 14 },
    { header: "Settlement Type", value: (row) => row.settlementType || "-", width: 20 },
    { header: "Status", key: "status", width: 14 },
    { header: "Payment Mode", value: (row) => row.paymentMode || "-", width: 14 },
    { header: "Payment Through", value: (row) => row.paymentThrough || row.paymentType || "-", width: 16 },
    { header: "Amount", value: (row) => money(row.amount), width: 16, numFmt: MONEY_FMT },
    { header: "Branch", value: (row) => row.branch?.name || "-", width: 28 },
    { header: "Agency", value: (row) => row.agency?.name || "-", width: 30 },
    { header: "Third Party Agency", value: (row) => row.thirdPartyAgency?.name || "-", width: 28 },
    { header: "Invoice No", value: (row) => row.sale?.invoiceNo || row.purchase?.invoiceNo || "-", width: 20 },
    { header: "Suspense Account", value: (row) => row.suspenseAccount ? "Yes" : "No", width: 16 },
    { header: "Created By", value: (row) => row.createdBy?.name || row.createdBy?.email || "-", width: 22 },
    { header: "Created On", value: (row) => formatISTDateOnly(row.createdAt), width: 16 },
];
