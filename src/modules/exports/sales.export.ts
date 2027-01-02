import { formatISTDateOnly } from "../../core/utils/loc.utils";
import { ExportColumn } from "../../core/utils/export.service";
import { money, MONEY_FMT } from "./export-meta";

export const salesExportColumns: ExportColumn<any>[] = [
    { header: "Date", value: (row) => formatISTDateOnly(row.invoiceDate || row.createdAt), width: 16 },
    { header: "Particulars", value: (row) => row.agency?.name || "-", width: 32 },
    { header: "Buyer", value: (row) => row.agency?.name || "-", width: 32 },
    {
        header: "Buyer Address",
        value: (row) => [row.agency?.addressLine1, row.agency?.addressLine2, row.agency?.city, row.agency?.state, row.agency?.pinCode].filter(Boolean).join(", "),
        width: 40
    },
    { header: "Consignee", value: (row) => row.branch?.name || "-", width: 28 },
    {
        header: "Consignee Address",
        value: (row) => [row.branch?.addressLine1, row.branch?.addressLine2, row.branch?.city, row.branch?.state, row.branch?.pinCode].filter(Boolean).join(", "),
        width: 40
    },
    { header: "Voucher Type", value: (row) => row.voucherType === "SALE" || row.voucherType === "TAX_INVOICE" || !row.voucherType ? "Tax Invoice" : row.voucherType, width: 16 },
    { header: "Voucher No.", value: (row) => row.voucherNo || row.invoiceNo || "-", width: 22 },
    { header: "Voucher Ref. No.", value: (row) => row.otherReference || row.invoiceNo || "-", width: 22 },
    { header: "GSTIN/UIN", value: (row) => row.agency?.gstin || "-", width: 20 },
    { header: "Sales Tax No.", value: () => "", width: 18 },
    { header: "Service Tax No.", value: () => "", width: 18 },
    { header: "Excise Registration No.", value: () => "", width: 24 },
    { header: "PAN No.", value: (row) => row.agency?.panNo || "-", width: 16 },
    { header: "CST No.", value: (row) => row.agency?.cstNo || "-", width: 16 },
    { header: "Narration", value: (row) => row.remarks || "-", width: 36 },
    {
        header: "Order No. & Date",
        value: (row) => [row.transport?.buyerOrderNo, formatISTDateOnly(row.transport?.buyerOrderDate)].filter(Boolean).join(" / "),
        width: 22
    },
    { header: "Terms of Payment", value: (row) => row.modeOfPayment || "", width: 18 },
    { header: "Other References", value: (row) => row.otherReference || "-", width: 22 },
    { header: "Terms of Delivery", value: (row) => row.transport?.termsOfDelivery || "-", width: 20 },
    { header: "Delivery Note No. & Date", value: (row) => [row.transport?.deliveryNote, formatISTDateOnly(row.transport?.despatchDocDate)].filter(Boolean).join(" / "), width: 24 },
    { header: "Despatch Doc. No", value: (row) => row.transport?.despatchDocNo || "-", width: 18 },
    { header: "Despatch Through", value: (row) => row.transport?.despatchThrough || "-", width: 20 },
    { header: "Destination", value: (row) => row.transport?.destination || "-", width: 20 },
    { header: "Place of Receipt by Shipper", value: () => "", width: 26 },
    { header: "Vessel/Flight No.", value: (row) => row.transport?.vehicleOrFlightNo || "-", width: 18 },
    { header: "Port of Loading", value: (row) => row.transport?.portOfLoading || "-", width: 18 },
    { header: "Port of Discharge", value: (row) => row.transport?.portOfDischarge || "-", width: 18 },
    { header: "Country To", value: (row) => row.transport?.countryTo || "-", width: 16 },
    { header: "Shipping No.", value: (row) => row.transport?.shippingNo || "-", width: 18 },
    { header: "Shipping Date", value: (row) => formatISTDateOnly(row.transport?.shippingDate), width: 18 },
    { header: "Port Code", value: (row) => row.transport?.portCode || "-", width: 14 },
    {
        header: "Quantity",
        value: (row) => {
            const items = row.items || [];
            const units = new Set(items.map((item: any) => item.unit));
            if (units.size > 1) return "";
            return money(items.reduce((sum: number, item: any) => sum + Number(item.quantity || 0), 0));
        },
        width: 14,
        numFmt: "#,##0.000"
    },
    { header: "Alt. Units", value: (row) => [...new Set((row.items || []).map((item: any) => item.unit).filter(Boolean))].join(", "), width: 12 },
    {
        header: "Rate",
        value: (row) => {
            const items = row.items || [];
            const quantity = items.reduce((sum: number, item: any) => sum + Number(item.quantity || 0), 0);
            const taxable = items.reduce((sum: number, item: any) => sum + Number(item.taxableAmount || 0), 0);
            return quantity ? money(taxable / quantity) : "";
        },
        width: 14,
        numFmt: MONEY_FMT
    },
    { header: "Value", value: (row) => money(row.subTotalAmount), width: 16, numFmt: MONEY_FMT },
    { header: "Gross Total", value: (row) => money(row.grandTotal), width: 16, numFmt: MONEY_FMT },
    { header: "GST SALES", value: (row) => money(row.subTotalAmount), width: 16, numFmt: MONEY_FMT },
    { header: "OUTPUT CGST", value: (row) => money(row.totalCGSTAmount), width: 16, numFmt: MONEY_FMT },
    { header: "OUTPUT SGST", value: (row) => money(row.totalSGSTAmount), width: 16, numFmt: MONEY_FMT },
    { header: "R/OFF", value: (row) => money(row.roundOffAmount), width: 12, numFmt: MONEY_FMT },
    { header: "IGST SALES", value: (row) => money(row.totalIGSTAmount), width: 16, numFmt: MONEY_FMT },
    { header: "GST Amount", value: (row) => money(row.totalGSTAmount), width: 14, numFmt: MONEY_FMT },
    { header: "TCS", value: (row) => money(row.tcsAmount), width: 12, numFmt: MONEY_FMT },
    { header: "Status", key: "status", width: 14 },
    { header: "Created By", value: (row) => row.createdBy?.name || row.createdBy?.email || "-", width: 20 },
    { header: "Created On", value: (row) => formatISTDateOnly(row.createdAt), width: 16 },
];
