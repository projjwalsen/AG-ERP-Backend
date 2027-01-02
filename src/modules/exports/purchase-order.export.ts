import { formatISTDateOnly } from "../../core/utils/loc.utils";
import { ExportColumn } from "../../core/utils/export.service";
import { money, MONEY_FMT } from "./export-meta";

export const purchaseOrderExportColumns: ExportColumn<any>[] = [
    { header: "PO No", key: "poNo", width: 20 },
    { header: "PO Date", value: (row) => formatISTDateOnly(row.poDate || row.createdAt), width: 16 },
    { header: "Vendor", value: (row) => row.agency?.name || "-", width: 32 },
    { header: "Branch", value: (row) => row.branch?.name || "-", width: 28 },
    { header: "Order Type", value: (row) => row.orderType || "INVENTORY", width: 14 },
    { header: "Items", value: (row) => Array.isArray(row.items) ? row.items.length : 0, width: 10 },
    { header: "Taxable Amount", value: (row) => money(row.subtotalAmount), width: 16, numFmt: MONEY_FMT },
    { header: "CGST", value: (row) => money(row.cgstAmount), width: 14, numFmt: MONEY_FMT },
    { header: "SGST", value: (row) => money(row.sgstAmount), width: 14, numFmt: MONEY_FMT },
    { header: "IGST", value: (row) => money(row.igstAmount), width: 14, numFmt: MONEY_FMT },
    { header: "Grand Total", value: (row) => money(row.grandTotal), width: 16, numFmt: MONEY_FMT },
    { header: "Status", key: "status", width: 14 },
    { header: "Created By", value: (row) => row.createdBy?.name || "-", width: 20 },
    { header: "Approved By", value: (row) => row.approvedBy?.name || "-", width: 20 },
    { header: "Created On", value: (row) => formatISTDateOnly(row.createdAt), width: 16 },
];
