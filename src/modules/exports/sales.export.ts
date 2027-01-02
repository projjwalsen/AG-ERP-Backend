import { formatISTDateOnly } from "../../core/utils/loc.utils";
import { SelectableExportColumn } from "./export-column-selection";
import { money, MONEY_FMT } from "./export-meta";

export const salesExportColumns: SelectableExportColumn<any>[] = [
    { id: "invoiceDate", header: "Date", value: (row) => formatISTDateOnly(row.invoiceDate || row.createdAt), width: 16 },
    { id: "particulars", header: "Particulars", value: (row) => row.agency?.name || "-", width: 32 },
    { id: "buyer", header: "Buyer", value: (row) => row.agency?.name || "-", width: 32 },
    {
        id: "buyerAddress", header: "Buyer Address",
        value: (row) => [row.agency?.addressLine1, row.agency?.addressLine2, row.agency?.city, row.agency?.state, row.agency?.pinCode].filter(Boolean).join(", "),
        width: 40
    },
    { id: "consignee", header: "Consignee", value: (row) => row.branch?.name || "-", width: 28 },
    {
        id: "consigneeAddress", header: "Consignee Address",
        value: (row) => [row.branch?.addressLine1, row.branch?.addressLine2, row.branch?.city, row.branch?.state, row.branch?.pinCode].filter(Boolean).join(", "),
        width: 40
    },
    { id: "voucherType", header: "Voucher Type", value: (row) => row.voucherType === "SALE" || row.voucherType === "TAX_INVOICE" || !row.voucherType ? "Tax Invoice" : row.voucherType, width: 16 },
    { id: "invoiceNo", header: "Voucher No.", value: (row) => row.voucherNo || row.invoiceNo || "-", width: 22 },
    { id: "voucherReferenceNo", header: "Voucher Ref. No.", value: (row) => row.otherReference || row.invoiceNo || "-", width: 22 },
    { id: "gstin", header: "GSTIN/UIN", value: (row) => row.agency?.gstin || "-", width: 20 },
    { id: "salesTaxNo", header: "Sales Tax No.", value: () => "", width: 18 },
    { id: "serviceTaxNo", header: "Service Tax No.", value: () => "", width: 18 },
    { id: "exciseRegistrationNo", header: "Excise Registration No.", value: () => "", width: 24 },
    { id: "panNo", header: "PAN No.", value: (row) => row.agency?.panNo || "-", width: 16 },
    { id: "cstNo", header: "CST No.", value: (row) => row.agency?.cstNo || "-", width: 16 },
    { id: "narration", header: "Narration", value: (row) => row.remarks || "-", width: 36 },
    {
        id: "orderNoAndDate", header: "Order No. & Date",
        value: (row) => [row.transport?.buyerOrderNo, formatISTDateOnly(row.transport?.buyerOrderDate)].filter(Boolean).join(" / "),
        width: 22
    },
    { id: "termsOfPayment", header: "Terms of Payment", value: (row) => row.modeOfPayment || "", width: 18 },
    { id: "otherReferences", header: "Other References", value: (row) => row.otherReference || "-", width: 22 },
    { id: "termsOfDelivery", header: "Terms of Delivery", value: (row) => row.transport?.termsOfDelivery || "-", width: 20 },
    { id: "deliveryNoteNoAndDate", header: "Delivery Note No. & Date", value: (row) => [row.transport?.deliveryNote, formatISTDateOnly(row.transport?.despatchDocDate)].filter(Boolean).join(" / "), width: 24 },
    { id: "despatchDocNo", header: "Despatch Doc. No", value: (row) => row.transport?.despatchDocNo || "-", width: 18 },
    { id: "despatchThrough", header: "Despatch Through", value: (row) => row.transport?.despatchThrough || "-", width: 20 },
    { id: "destination", header: "Destination", value: (row) => row.transport?.destination || "-", width: 20 },
    { id: "placeOfReceipt", header: "Place of Receipt by Shipper", value: () => "", width: 26 },
    { id: "vehicleOrFlightNo", header: "Vessel/Flight No.", value: (row) => row.transport?.vehicleOrFlightNo || "-", width: 18 },
    { id: "portOfLoading", header: "Port of Loading", value: (row) => row.transport?.portOfLoading || "-", width: 18 },
    { id: "portOfDischarge", header: "Port of Discharge", value: (row) => row.transport?.portOfDischarge || "-", width: 18 },
    { id: "countryTo", header: "Country To", value: (row) => row.transport?.countryTo || "-", width: 16 },
    { id: "shippingNo", header: "Shipping No.", value: (row) => row.transport?.shippingNo || "-", width: 18 },
    { id: "shippingDate", header: "Shipping Date", value: (row) => formatISTDateOnly(row.transport?.shippingDate), width: 18 },
    { id: "portCode", header: "Port Code", value: (row) => row.transport?.portCode || "-", width: 14 },
    {
        id: "quantity", header: "Quantity",
        value: (row) => {
            const items = row.items || [];
            const units = new Set(items.map((item: any) => item.unit));
            if (units.size > 1) return "";
            return money(items.reduce((sum: number, item: any) => sum + Number(item.quantity || 0), 0));
        },
        width: 14,
        numFmt: "#,##0.000"
    },
    { id: "units", header: "Alt. Units", value: (row) => [...new Set((row.items || []).map((item: any) => item.unit).filter(Boolean))].join(", "), width: 12 },
    {
        id: "rate", header: "Rate",
        value: (row) => {
            const items = row.items || [];
            const quantity = items.reduce((sum: number, item: any) => sum + Number(item.quantity || 0), 0);
            const taxable = items.reduce((sum: number, item: any) => sum + Number(item.taxableAmount || 0), 0);
            return quantity ? money(taxable / quantity) : "";
        },
        width: 14,
        numFmt: MONEY_FMT
    },
    { id: "subtotalAmount", header: "Value", value: (row) => money(row.subTotalAmount), width: 16, numFmt: MONEY_FMT },
    { id: "grandTotal", header: "Gross Total", value: (row) => money(row.grandTotal), width: 16, numFmt: MONEY_FMT },
    { id: "gstSalesAmount", header: "GST SALES", value: (row) => money(row.subTotalAmount), width: 16, numFmt: MONEY_FMT },
    { id: "cgstAmount", header: "OUTPUT CGST", value: (row) => money(row.totalCGSTAmount), width: 16, numFmt: MONEY_FMT },
    { id: "sgstAmount", header: "OUTPUT SGST", value: (row) => money(row.totalSGSTAmount), width: 16, numFmt: MONEY_FMT },
    { id: "roundOffAmount", header: "R/OFF", value: (row) => money(row.roundOffAmount), width: 12, numFmt: MONEY_FMT },
    { id: "igstAmount", header: "IGST SALES", value: (row) => money(row.totalIGSTAmount), width: 16, numFmt: MONEY_FMT },
    { id: "gstAmount", header: "GST Amount", value: (row) => money(row.totalGSTAmount), width: 14, numFmt: MONEY_FMT },
    { id: "tcsAmount", header: "TCS", value: (row) => money(row.tcsAmount), width: 12, numFmt: MONEY_FMT },
    { id: "status", header: "Status", key: "status", width: 14 },
    { id: "createdBy", header: "Created By", value: (row) => row.createdBy?.name || row.createdBy?.email || "-", width: 20 },
    { id: "createdAt", header: "Created On", value: (row) => formatISTDateOnly(row.createdAt), width: 16 },
];
