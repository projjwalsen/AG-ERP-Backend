import * as XLSX from "xlsx";
import { AgencyImportDTO, ExcelRowDTO, GroupedVoucherDTO, JournalImportDTO, ProductImportDTO } from "../../core/dto/dto";
import { AgencyType } from "@prisma/client";
import { normalizeImportedTransactionType } from "./transaction-import.utils";
export class ExcelImportService {

    /**
     * ======================================================
     * Reads workbook
     * ======================================================
    */
    static readExcel(buffer: Buffer, options?: { raw?: boolean; cellDates?: boolean }): XLSX.WorkBook {

        return XLSX.read(buffer, {
            type: "buffer",
            // Prefer Excel serial numbers for journal imports and let toDate()
            // rebuild local calendar dates. cellDates:true can shift FY dates
            // (e.g. 01-Apr) backward by a timezone offset.
            cellDates: options?.cellDates ?? true,
            raw: options?.raw ?? false
        });

    }


    private static getValue(
        row: Record<string, any>,
        ...headers: string[]
    ) {

         if (!row) {
        return undefined;
    }

    for (const header of headers) {

        const value =
            row[this.normalizeHeader(header)];

        if (
            value !== undefined &&
            value !== null &&
            String(value).trim() !== ""
        ) {
            return value;
        }
    }

    return undefined;

    }

    private static toNumber(value: any): number {

        if (value === undefined || value === null || value === "")
            return 0;

        if (typeof value === "number")
            return value;

        const cleaned = String(value)

            .replace(/Dr/gi, "")
            .replace(/Cr/gi, "")

            // remove every unit variation
            .replace(/\/?\s*KLR\.?/gi, "")
            .replace(/\/?\s*KL\.?/gi, "")
            .replace(/\/?\s*KGS?\.?/gi, "")
            .replace(/\/?\s*KG\.?/gi, "")
            .replace(/\/?\s*LTRS?\.?/gi, "")
            .replace(/\/?\s*LTR\.?/gi, "")
            .replace(/\/?\s*LITRES?\.?/gi, "")
            .replace(/\/?\s*MTS?\.?/gi, "")
            .replace(/\/?\s*MT\.?/gi, "")
            .replace(/\/?\s*NOS?\.?/gi, "")

            .replace(/,/g, "")

            .trim();

        const number = Number(cleaned);

        return Number.isFinite(number)
            ? number
            : 0;
    }

    private static parseRoundOff(value: any): number {

        if (!value) return 0;

        const text = String(value).trim();

        const amount = this.toNumber(text);

        if (/Cr/i.test(text)) {

            return -amount;

        }

        return amount;

    }

    private static parseTcs(value: any, narration?: any): number {
        const columnAmount = this.toNumber(value);
        if (columnAmount !== 0) return Math.abs(columnAmount);

        const text = String(narration || "");
        const match = text.match(/\bTCS\b[\s\S]*?(?:=|:)\s*([\d,]+(?:\.\d+)?)/i);
        return match ? Math.abs(this.toNumber(match[1])) : 0;
    }

    private static money(value: number): number {
        return Math.round(Number(value || 0) * 100) / 100;
    }

    private static isTotalRowLabel(value: any): boolean {
        const text =
            String(value || "")
                .replace(/\s+/g, " ")
                .trim()
                .toUpperCase();

        return /^(GROSS\s+TOTAL|GRAND\s+TOTAL|TOTAL)$/.test(text);
    }

    private static isTotalRow(row: Record<string, any>, particulars?: string): boolean {
        if (this.isTotalRowLabel(particulars)) {
            return true;
        }

        return Object.values(row || {}).some(value =>
            this.isTotalRowLabel(value)
        );
    }

    private static firstNonZeroAmount(values: Array<number | undefined>): number {
        for (const value of values) {
            const amount =
                this.money(
                    Number(value || 0)
                );

            if (amount !== 0) {
                return amount;
            }
        }

        return 0;
    }

    public static toDate(value: any): Date | undefined {

        if (value instanceof Date) {
            return Number.isNaN(value.getTime()) ? undefined : value;
        }

        // XLSX can expose an Excel serial when the cell is not formatted as
        // a date. Parse it explicitly instead of passing it to Date(), which
        // treats the number as milliseconds since 1970.
        if (typeof value === "number" && Number.isFinite(value)) {
            const parts = XLSX.SSF.parse_date_code(value);
            if (!parts) return undefined;
            const date = new Date(parts.y, parts.m - 1, parts.d);
            return date.getFullYear() === parts.y &&
                date.getMonth() === parts.m - 1 &&
                date.getDate() === parts.d
                ? date
                : undefined;
        }

        const text = String(value ?? "").trim();
        if (!text) return undefined;

        // Tally exports commonly use DD-MM-YYYY. JavaScript's Date parser is
        // locale-dependent here and rejects dates such as 14-04-2025.
        const dmy = text.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})$/);
        if (dmy) {
            let year = Number(dmy[3]);
            if (year < 100) year += year >= 70 ? 1900 : 2000;
            const day = Number(dmy[1]);
            const month = Number(dmy[2]);
            const date = new Date(year, month - 1, day);
            return date.getFullYear() === year &&
                date.getMonth() === month - 1 &&
                date.getDate() === day
                ? date
                : undefined;
        }

        const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
        if (iso) {
            const year = Number(iso[1]);
            const month = Number(iso[2]);
            const day = Number(iso[3]);
            const date = new Date(year, month - 1, day);
            return date.getFullYear() === year &&
                date.getMonth() === month - 1 &&
                date.getDate() === day
                ? date
                : undefined;
        }

        // Keep support for non-numeric values such as "Apr 14, 2025".
        const date = new Date(text);
        return Number.isNaN(date.getTime()) ? undefined : date;

    }

    /**
     * ======================================================
     * Returns Worksheet
     * ======================================================
    */
    static getWorkSheet(
        workbook: XLSX.WorkBook,
        sheetName?: string
    ): any {
        const name =
            sheetName || workbook.SheetNames[0];

        const sheet = workbook.Sheets[name];

        if (!sheet) {
            throw new Error(
                `Sheet not found: ${name}`
            )
        }

        return sheet;
    }

    /**
     * Normalize Header
    */
    static normalizeHeader(header: string): string {

        return String(header ?? "")

            .replace(/\n/g, " ")

            .replace(/\r/g, " ")

            .replace(/\s+/g, " ")

            .replace(/[.:]/g, "")

            .trim()

            .toLowerCase();

    }

    /**
     * Normalize all keys
    */
    static normalizeHeaders(
        row: Record<string, any>
    ): Record<string, any> {

        const normalized: Record<string, any> = {};

        for (const key of Object.keys(row)) {

            normalized[
                this.normalizeHeader(key)
            ] = row[key];

        }

        return normalized;
    }

    /**
     * Reading worksheet as JSON
    **/
    static readRows(
        worksheet: XLSX.WorkSheet,
        options?: {

            headerRow?: number;
            raw?: boolean;

        }
    ): Record<string, any>[] {

        const {

            headerRow = 8,
            raw = false

        } = options ?? {};

        const rows =
            XLSX.utils.sheet_to_json<Record<string, any>>(

                worksheet,

                {

                    range: headerRow - 1,

                    defval: "",

                    raw

                }

            );

        return rows.map(row =>
            this.normalizeHeaders(row)
        );

    }

    static detectJournalHeaderRow(worksheet: XLSX.WorkSheet): number {
        const rows = XLSX.utils.sheet_to_json<any[]>(worksheet, { header: 1, defval: "", raw: false });
        for (let index = 0; index < Math.min(rows.length, 50); index++) {
            const headers = new Set((rows[index] || []).map((cell: any) => this.normalizeHeader(cell)));
            const hasVoucherType =
                headers.has("voucher type") ||
                headers.has("vch type") ||
                headers.has("journal name / type") ||
                headers.has("journal name type");
            const hasVoucherNo =
                headers.has("voucher no") ||
                headers.has("voucher number") ||
                headers.has("vch no");
            const hasAmount =
                headers.has("debit") ||
                headers.has("debit amount") ||
                headers.has("credit") ||
                headers.has("credit amount");
            // Classic Tally register uses Particulars/Path. Ledger extracts
            // (e.g. Duties & Taxes) use Ledger / Account Name + Journal Group.
            const hasAccount =
                headers.has("particular") ||
                headers.has("particulars") ||
                headers.has("path") ||
                headers.has("ledger / account name") ||
                headers.has("account / ledger") ||
                headers.has("account/ledger") ||
                headers.has("ledger") ||
                headers.has("account name") ||
                headers.has("journal group");
            if (hasVoucherType && hasVoucherNo && hasAmount && hasAccount) {
                return index + 1;
            }
        }
        return 8;
    }

    /**
     * Detect the header row in Tally registers. Sales exports commonly have
     * report/title rows before the actual column headers, while purchase
     * exports may start at a different row.
     */
    static detectHeaderRow(
        worksheet: XLSX.WorkSheet,
        type: "PURCHASE" | "SALE"
    ): number {
        const rows = XLSX.utils.sheet_to_json<any[]>(worksheet, {
            header: 1,
            defval: "",
            raw: false,
            range: 0,
        });

        const requiredHeaders = [
            "voucher no",
            "particulars",
            "quantity",
            "value"
        ];

        for (let index = 0; index < Math.min(rows.length, 50); index++) {
            const normalized = new Set(
                (rows[index] || []).map((cell: any) =>
                    this.normalizeHeader(cell)
                )
            );

            const matchedHeaders = requiredHeaders.filter(header =>
                normalized.has(header)
            ).length;

            if (matchedHeaders >= 3) {
                return index + 1;
            }
        }

        // Preserve the established layouts if the export uses unexpected
        // header labels and automatic detection cannot identify the row.
        return type === "SALE" ? 8 : 3;
    }

    static readProductRows(
        worksheet: XLSX.WorkSheet
    ): Record<string, any>[] {

        const rows = XLSX.utils.sheet_to_json<any>(
            worksheet,
            {
                header: 1,
                defval: ""
            }
        );

        const result: Record<string, any>[] = [];

        // Row index 4 -> Opening Balance/Inwards...
        const groupHeaders = rows[4] ?? [];

        // Row index 5 -> Quantity/Rate/Value...
        const subHeaders = rows[5] ?? [];

        for (let r = 6; r < rows.length; r++) {

            const row = rows[r];

            result.push({

                particulars: row[0],

                openingBalanceQuantity: row[1],

                openingBalanceRate: row[2],

                openingBalanceValue: row[3]

            });

        }

        return result;
    }

    private static normalizePartyHeader(value: any): string {
        return String(value ?? "")
            .replace(/[–—−]/g, "-")
            .replace(/\s+/g, " ")
            .trim()
            .toUpperCase()
            .replace(/\s+(?:DRS?|CR)\s*$/i, "")
            .trim();
    }

    /**
     * A Tally ledger row often repeats the buyer and then adds a broker
     * or branch, for example "S. K. TRADERS (SAMEER SAYED)". That row is
     * the customer, not a product.
     */
    private static partyNamesMatch(particulars: any, party: any): boolean {
        const left = this.normalizePartyHeader(particulars);
        const right = this.normalizePartyHeader(party);
        if (!left || !right) return false;
        if (left === right) return true;

        if (!left.startsWith(right)) return false;
        const rest = left.slice(right.length).trim();
        return rest === "" || /^[(\-\/]/.test(rest);
    }

    private static salesRowMatchesParty(row: Record<string, any>): boolean {
        const particulars = this.getValue(row, "Particulars");
        const parties = [
            this.getValue(row, "Buyer"),
            this.getValue(row, "Consignee"),
            this.getValue(row, "Supplier")
        ];

        return parties.some(party => this.partyNamesMatch(particulars, party));
    }

    private static salesHeaderHasInventoryLine(
        rows: Record<string, any>[],
        headerIndex: number
    ): boolean {
        for (let index = headerIndex + 1; index < rows.length; index++) {
            if (this.purchaseVoucherNo(rows[index])) return false;
            if (this.isPurchaseProductLine(rows[index])) return true;
        }

        return false;
    }

    private static salesRowHasBillAmount(row: Record<string, any>): boolean {
        const fields = [
            "Gross Total",
            "Grand Total",
            "Value",
            "Output CGST 9%",
            "Output SGST 9%",
            "Output CGST 2.5%",
            "Output SGST 2.5%",
            "Output IGST 18%",
            "Input IGST 18%",
            "Job Work Charges",
            "Hiring Charges for Micro Surfacing Paver",
            "Scrap Drums (Interstate Sales)"
        ];

        return fields.some(field => this.toNumber(this.getValue(row, field)) !== 0);
    }

    private static isSalesPartyHeaderRow(
        row: Record<string, any>,
        rows: Record<string, any>[],
        index: number
    ): boolean {
        return this.salesRowMatchesParty(row) &&
            this.salesHeaderHasInventoryLine(rows, index);
    }

    private static getNarrationLineKind(row: Record<string, any>): "HIRING_CHARGE" | "SCRAP" | undefined {
        const text = [
            this.getValue(row, "Particulars", "Buyer", "Supplier"),
            this.getValue(row, "Narration")
        ]
            .filter(Boolean)
            .join(" ")
            .replace(/\s+/g, " ")
            .trim();
        if (/\bHIRING\s+CHARGES?\b/i.test(text) || /\b(?:STORAGE|WAREHOUSE)\s+(?:&\s*)?(?:WAREHOUSE\s+)?RENT\b/i.test(text)) return "HIRING_CHARGE";
        if (/\b(?:SCRAP|WASTE|WASTAGE)\b/i.test(text)) return "SCRAP";
        return undefined;
    }

    /**
     * Hiring service invoices carry the income value in the dedicated Tally
     * service column. A few Tally exports place that value under R/OFF while
     * retaining the same invoice total; accept that layout only after the
     * dedicated hiring column has been checked.
     */
    private static getHiringChargeAmount(row: Record<string, any>): number {
        const dedicatedAmount = this.toNumber(
            this.getValue(
                row,
                "HIRING CHARGES FOR MICRO SURFACING PAVER",
                "HIRING CHARGES"
            )
        );

        if (dedicatedAmount > 0) return dedicatedAmount;

        const sourceParticulars = String(
            this.getValue(row, "Particulars", "Buyer", "Supplier") || ""
        );
        const narration = String(this.getValue(row, "Narration") || "");

        if (/\bHIRING\s+CHARGES?\b/i.test(`${sourceParticulars} ${narration}`)) {
            return this.toNumber(this.getValue(row, "R/OFF"));
        }

        return 0;
    }

    private static extractNarrationItem(row: Record<string, any>) {
        const narration = String(this.getValue(row, "Narration") || "").replace(/\s+/g, " ").trim();
        const kind = this.getNarrationLineKind(row);
        if (!kind) return undefined;
        const accountingProduct = Object.keys(row).find(key =>
            /\b(?:SCRAP|WASTE|WASTAGE|HIRING|STORAGE|RENT)\b/i.test(key) &&
            this.toNumber(row[key]) !== 0
        );
        const quantityMatch = narration.match(/\b(?:QTY|QNTY|QUANTITY)\s*[:=-]?\s*([\d,.]+)\s*(MT|MTS|LTR|LITRE|LITRES|KG|KGS|NOS|NO\.?S?)/i)
            || narration.match(/\b([\d,.]+)\s*(MT|MTS|LTR|LITRE|LITRES|KG|KGS|NOS|NO\.?S?)(?:\s|@|$)/i);
        const tallyQuantityMatch = narration.match(/\(\s*(NOS|NO\.?S?|KG|KGS|LTR|LITRE|LITRES)\s*([\d,.]+)\s*\*\s*([\d,.]+)/i);
        const rateMatch = narration.match(/@\s*([\d,.]+)/i);
        const quantity = quantityMatch
            ? this.toNumber(quantityMatch[1])
            : tallyQuantityMatch
                ? this.toNumber(tallyQuantityMatch[2])
                : 0;
        const unit = (quantityMatch?.[2] || tallyQuantityMatch?.[1] || "KG").toUpperCase();
        const derivedRate = rateMatch
            ? this.toNumber(rateMatch[1])
            : tallyQuantityMatch
                ? this.toNumber(tallyQuantityMatch[3])
                : 0;
        const accountingAmount = accountingProduct ? this.toNumber(row[accountingProduct]) : 0;
        if (kind === "HIRING_CHARGE") {
            return {
                kind,
                productName: "Hiring Charges",
                quantity: 0,
                unit,
                rate: derivedRate,
                amount: this.getHiringChargeAmount(row) || accountingAmount
            };
        }
        const scrapMatch = narration.match(/\b(?:SALE\s+)?((?:SCRAP|WASTE|WASTAGE)[^@()]*?)(?:\s+Q(?:TY|NTY)|\s+QUANTITY|\s+@|\s*\(|$)/i);
        const extractedProductName = (scrapMatch?.[1] || "SCRAP/WASTE")
            .replace(/^SALE\s+/i, "")
            .replace(/\s*\(\s*INTERSTATE\s+SALES?\s*\)$/i, "")
            .replace(/[,:;.-]+$/, "")
            .replace(/\s+/g, " ")
            .trim()
            .toUpperCase();
        // Sale narrations use both "SCRAP DRUM" and "SCRAP DRUMS 1000 NOS".
        // NOS is the quantity's unit, not part of the product master name.
        const productName = /\bSCRAP\s+DRUMS?\b/i.test(extractedProductName)
            ? "SCRAP DRUM"
            : extractedProductName;
        return { kind, productName, quantity, unit, rate: derivedRate, amount: accountingAmount };
    }

    private static purchaseVoucherNo(row: Record<string, any>): string {
        return String(
            this.getValue(row, "Voucher No", "Vch No") || ""
        ).trim();
    }

    /**
     * Tally purchase registers put the supplier and the bill totals on the
     * voucher row, then one inventory row per product underneath it.
     * A product row has no voucher number and its own quantity, rate, or value.
     */
    private static isPurchaseProductLine(row: Record<string, any>): boolean {
        if (!row || this.purchaseVoucherNo(row)) return false;

        const product = String(
            this.getValue(row, "Particulars") || ""
        ).trim();

        if (!product || this.isTotalRow(row, product)) return false;

        return (
            this.toNumber(this.getValue(row, "Quantity")) > 0 ||
            this.toNumber(this.getValue(row, "Rate")) > 0 ||
            this.toNumber(this.getValue(row, "Value")) > 0
        );
    }

    private static purchaseHeaderHasProductLines(
        rows: Record<string, any>[],
        headerIndex: number
    ): boolean {
        for (let index = headerIndex + 1; index < rows.length; index++) {
            if (this.purchaseVoucherNo(rows[index])) return false;
            if (this.isPurchaseProductLine(rows[index])) return true;
        }

        return false;
    }

    private static isFirstPurchaseProductLine(
        rows: Record<string, any>[],
        index: number
    ): boolean {
        for (let cursor = index - 1; cursor >= 0; cursor--) {
            if (this.purchaseVoucherNo(rows[cursor])) return true;
            if (this.isPurchaseProductLine(rows[cursor])) return false;
        }

        return true;
    }

    /**
     * Copy the voucher header onto a product row.
     * The first product keeps the bill GST, round-off, and gross total.
     * Later products keep only their own quantity, rate, and value so the
     * bill tax is not added once per line.
     */
    private static mergePurchaseProductRow(
        headerRow: Record<string, any>,
        detailRow: Record<string, any>,
        keepVoucherTotals: boolean
    ): Record<string, any> {
        const inheritedRow = { ...headerRow };
        const lineFields = new Set([
            "particulars",
            "quantity",
            "rate",
            "value"
        ]);

        for (const field of Object.keys(inheritedRow)) {
            const key = this.normalizeHeader(field);
            const isVoucherTotal =
                /(?:^|\b)(?:input |output )?(?:cgst|sgst|igst)\b/i.test(key) ||
                /gross total|grand total|^r\/off$|round ?off|^tcs(?: amount| amt)?$/i.test(key);

            if (lineFields.has(key) || (!keepVoucherTotals && isVoucherTotal)) {
                inheritedRow[field] = "";
            }
        }

        for (const [key, value] of Object.entries(detailRow)) {
            if (
                value !== undefined &&
                value !== null &&
                String(value).trim() !== ""
            ) {
                inheritedRow[key] = value;
            }
        }

        return inheritedRow;
    }

    /**
     * Purchase registers keep GST on the voucher row. Once every product is
     * its own item, split that GST by taxable value so the items still add
     * up to the bill. The last item takes the remaining paise.
     */
    private static distributePurchaseGst(itemRows: ExcelRowDTO[]): void {
        const rowsWithGst = itemRows.filter(row =>
            (row.cgst || 0) !== 0 ||
            (row.sgst || 0) !== 0 ||
            (row.igst || 0) !== 0
        );

        if (rowsWithGst.length !== 1) return;

        const source = rowsWithGst[0];
        const cgst = source.cgst || 0;
        const sgst = source.sgst || 0;
        const igst = source.igst || 0;
        const taxableTotal = this.money(
            itemRows.reduce(
                (sum, row) => sum + (row.taxableAmount || 0),
                0
            )
        );

        if (taxableTotal <= 0) return;

        let remainingCgst = cgst;
        let remainingSgst = sgst;
        let remainingIgst = igst;

        itemRows.forEach((row, index) => {
            const isLast = index === itemRows.length - 1;
            const share = (row.taxableAmount || 0) / taxableTotal;

            row.cgst = isLast ? this.money(remainingCgst) : this.money(cgst * share);
            row.sgst = isLast ? this.money(remainingSgst) : this.money(sgst * share);
            row.igst = isLast ? this.money(remainingIgst) : this.money(igst * share);

            remainingCgst = this.money(remainingCgst - (row.cgst || 0));
            remainingSgst = this.money(remainingSgst - (row.sgst || 0));
            remainingIgst = this.money(remainingIgst - (row.igst || 0));

            const gstAmount = this.money(
                (row.cgst || 0) + (row.sgst || 0) + (row.igst || 0)
            );

            row.gstPercent =
                (row.taxableAmount || 0) > 0
                    ? Number(((gstAmount / row.taxableAmount) * 100).toFixed(2))
                    : 0;
        });
    }

    private static mergeSalesContinuationRow(
        headerRow: Record<string, any>,
        detailRow: Record<string, any>
    ): Record<string, any> {
        const inheritedRow = { ...headerRow };

        const lineFields = [
            "particulars",
            "quantity",
            "rate",
            "value",
            "input cgst 9%",
            "output cgst 9%",
            "input sgst 9%",
            "output sgst 9%",
            "input igst 18%",
            "output igst 18%",
            "input cgst",
            "output cgst",
            "input sgst",
            "output sgst",
            "input igst",
            "output igst",
            "cgst itc not reflected in gstr-2b",
            "r/off",
            "gross total",
            "grand total"
        ];

        for (const field of Object.keys(inheritedRow)) {
            if (
                lineFields.includes(field) ||
                /(cgst|sgst|igst|gst|gross total|grand total|r\/off|round)/i.test(field)
            ) {
                inheritedRow[field] = "";
            }
        }

        for (const [key, value] of Object.entries(detailRow)) {
            if (
                value !== undefined &&
                value !== null &&
                String(value).trim() !== ""
            ) {
                inheritedRow[key] = value;
            }
        }

        return inheritedRow;
    }

    static parseRows(
        rows: Record<string, any>[],
        type: "PURCHASE" | "SALE" = "PURCHASE",
        parseErrors: any[] = []
    ): ExcelRowDTO[] {

        let currentVoucherRow: Record<string, any> | undefined;

        return rows.map((row, index) => {

            const explicitVoucherNo = String(
                this.getValue(row, "Voucher No", "Vch No") || ""
            ).trim();

            const rowVoucherType = String(
                this.getValue(row, "Voucher Type", "Vch Type") || ""
            ).trim();

            const isRcmPurchase =
                type === "PURCHASE" &&
                rowVoucherType.toUpperCase().includes("RCM PURCHASE");

            if (explicitVoucherNo) {
                currentVoucherRow = row;

                if (
                    type === "SALE" &&
                    this.isSalesPartyHeaderRow(row, rows, index)
                ) {
                    return null as any;
                }

                if (
                    type === "PURCHASE" &&
                    !isRcmPurchase &&
                    this.purchaseHeaderHasProductLines(rows, index)
                ) {
                    return null as any;
                }
            } else if (
                currentVoucherRow &&
                type === "PURCHASE" &&
                !String(
                    this.getValue(currentVoucherRow, "Voucher Type", "Vch Type") || ""
                )
                    .toUpperCase()
                    .includes("RCM PURCHASE")
            ) {
                if (!this.isPurchaseProductLine(row)) {
                    return null as any;
                }

                row = this.mergePurchaseProductRow(
                    currentVoucherRow,
                    row,
                    this.isFirstPurchaseProductLine(rows, index)
                );
            } else if (currentVoucherRow && type === "SALE") {
                const continuationProduct = String(
                    this.getValue(row, "Particulars") || ""
                ).trim();
                const continuationQuantity =
                    this.toNumber(this.getValue(row, "Quantity"));
                const continuationRate =
                    this.toNumber(this.getValue(row, "Rate"));
                const continuationValue =
                    this.toNumber(this.getValue(row, "Value"));
                const currentProduct = String(
                    this.getValue(currentVoucherRow, "Particulars") || ""
                )
                    .replace(/\s+/g, " ")
                    .trim()
                    .toUpperCase();
                const currentAgency = String(
                    this.getValue(currentVoucherRow, "Supplier", "Buyer") || ""
                )
                    .replace(/\s+/g, " ")
                    .trim()
                    .toUpperCase();
                const currentRowIsPartyHeader =
                    currentProduct &&
                    currentAgency &&
                    currentProduct === currentAgency;
                const isRepeatedItemRow =
                    !currentRowIsPartyHeader &&
                    currentProduct &&
                    currentProduct === continuationProduct
                        .replace(/\s+/g, " ")
                        .trim()
                        .toUpperCase() &&
                    this.toNumber(this.getValue(currentVoucherRow, "Quantity")) === continuationQuantity &&
                    this.toNumber(this.getValue(currentVoucherRow, "Value")) === continuationValue;

                if (
                    continuationProduct &&
                    (continuationQuantity > 0 || continuationRate > 0 || continuationValue > 0) &&
                    !isRepeatedItemRow
                ) {
                    row = this.mergeSalesContinuationRow(
                        currentVoucherRow,
                        row
                    );
                } else {
                    return null as any;
                }
            }

            const rawParticulars = String(
                this.getValue(row, "Particulars") || ""
            ).trim();
            const rowParty = this.getValue(
                row,
                "Supplier",
                "Buyer",
                "Consignee"
            );
            const isPartyLikeRow =
                Boolean(rawParticulars) &&
                this.normalizePartyHeader(rawParticulars) ===
                    this.normalizePartyHeader(rowParty);
            const narrationItem =
                type === "SALE" && (isPartyLikeRow || !rawParticulars)
                    ? this.extractNarrationItem(row)
                    : undefined;
            const particulars = narrationItem?.productName || rawParticulars;

            const voucherNo = explicitVoucherNo || String(
                this.getValue(row, "Voucher No") || ""
            ).trim();

            /**
             * Skip rows having no Voucher No.
             * These are usually blank/footer rows.
             */
            if (!voucherNo) {
                return null as any;
            }

            /**
             * Product Name
             */
            const hsnNo =
                particulars.match(/\((\d{4,8})\)/)?.[1]
                ?? particulars.match(/\b(\d{4,8})\b/)?.[1];

            const agencyName =
                String(
                    this.getValue(
                        row,
                        "Supplier",
                        "Buyer"
                    ) || ""
                )
                    .trim()
                    .toUpperCase();

            const productName =
                particulars
                    .trim();

            const isCancelled =
                /\bcancell?ed\b/i.test(productName) ||
                Object.values(row).some(value =>
                    /\bcancell?ed\b/i.test(String(value ?? ""))
                );

            const normalizedProduct =
                this.normalizePartyHeader(productName);

            const isTotalRow =
                this.isTotalRow(
                    row,
                    productName
                );

            if (isTotalRow) {
                return null as any;
            }

            /**
             * Ignore party/header rows in Sales Register.
             * Example:
             * Buyer == Particulars
             */
            if (
                type === "SALE" &&
                this.partyNamesMatch(productName, agencyName) &&
                !narrationItem &&
                (
                    this.salesHeaderHasInventoryLine(rows, index) ||
                    !this.salesRowHasBillAmount(row)
                )
            ) {
                return null as any;
            }



            /**
             * Quantity
             */
            let quantityText =
                String(
                    this.getValue(
                        row,
                        "Quantity"
                    ) || ""
                );

            let quantity =
                this.toNumber(quantityText);

            if (narrationItem?.kind === "SCRAP" && quantity <= 0) {
                quantity = narrationItem.quantity;
                quantityText = `${narrationItem.quantity} ${narrationItem.unit}`;
            }

            let value =
                this.toNumber(
                    this.getValue(
                        row,
                        "Value"
                    )
                );

            if (value <= 0 && narrationItem?.amount) {
                value = narrationItem.amount;
            }



            /**
             * Skip only completely empty rows.
             * Keep ledger/service rows because
             * they belong to the voucher.
             */
            if (
                quantity === 0 &&
                value === 0 &&
                !productName &&
                !isRcmPurchase
            ) {

                return null as any;

            }

            /**
             * Unit
             */
            let unit =
                narrationItem?.kind === "SCRAP" &&
                /^(?:NOS|NO\.?S?)$/i.test(narrationItem.unit)
                    ? "KG"
                    : narrationItem?.kind === "SCRAP"
                        ? narrationItem.unit
                        : "KG";

            if (/KLR|KL\b/i.test(quantityText)) {

                quantity *= 1000;

                unit = "LTR";

            }

            else if (/MTS?|MT/i.test(quantityText)) {

                quantity *= 1000;

                unit = "KG";

            }

            else if (/LTR|LTRS|LITRE|LITRES/i.test(quantityText)) {

                unit = "LTR";

            }

            else if (/KGS?/i.test(quantityText)) {

                unit = "KG";

            }

            /**
             * fallback from Product Name
             */

            if (
                !/KG|LTR|KLR|KL|MT/i.test(quantityText)
            ) {

                if (/LTR/i.test(productName))
                    unit = "LTR";

                if (/KG/i.test(productName))
                    unit = "KG";

            }

            /**
             * Rate
             */

            let rateText =
                String(
                    this.getValue(
                        row,
                        "Rate"
                    ) || ""
                );

            let rate =
                this.toNumber(rateText);

            if (rate <= 0 && narrationItem?.rate) {
                rate = narrationItem.rate;
                rateText = String(narrationItem.rate);
            }

            if (/\/(?:KLR|KL)\b/i.test(rateText)) {

                rate /= 1000;

            }

            else if (/\/MT/i.test(rateText)) {

                rate /= 1000;

            }

            console.log({
                voucher: this.getValue(row, "Voucher No"),
                particulars: productName,
                quantityText,
                quantity,
                rateText,
                value
            });

            /**
             * Calculate rate if Excel leaves it blank.
             * Tally Purchase/Sales Register often exports
             * Quantity + Value but no Rate.
             */
            if (
                rate === 0 &&
                quantity > 0
            ) {

                const value =
                    this.toNumber(
                        this.getValue(
                            row,
                            "Value"
                        )
                    );

                if (value > 0) {

                    rate = Number(
                        (
                            value / quantity
                        ).toFixed(2)
                    );

                }

            }

            /**
             * GST
             */

            const cgst =
                this.toNumber(
                    this.getValue(
                        row,
                        "Input CGST 9%",
                        "Output CGST 9%",
                        "Output CGST 2.5%",
                        "INPUT CGST",
                        "OUTPUT CGST",
                        "CGST ITC Not Reflected in GSTR-2B"
                    )
                );

            const sgst =
                this.toNumber(
                    this.getValue(
                        row,
                        "Input SGST 9%",
                        "Output SGST 9%",
                        "Output SGST 2.5%",
                        "INPUT SGST",
                        "OUTPUT SGST",
                        "SGST ITC Not Reflected in GSTR-2B"
                    )
                );

            const igst =
                this.toNumber(
                    this.getValue(
                        row,
                        "INPUT IGST 18%",
                        "OUTPUT IGST 18%",
                        "IGST SALES",
                        "IGST SALES @ 12%",
                        "OUTPUT IGST 12%",
                        "INPUT IGST",
                        "OUTPUT IGST"
                    )
                );

            const taxableAmount =
                this.toNumber(
                    this.getValue(
                        row,
                        "Value"
                    )
                );

            const taxableAmountWithNarration =
                taxableAmount || (narrationItem?.amount || 0);

            const gstAmount =
                cgst + sgst + igst;

            const gstPercent =
                taxableAmountWithNarration > 0
                    ? Number(
                        (
                            gstAmount /
                            taxableAmountWithNarration *
                            100
                        ).toFixed(2)
                    )
                    : 0;

            console.log({
                particulars: productName,
                taxableAmount: taxableAmountWithNarration,
                cgst,
                sgst,
                igst,
                gstAmount,
                gstPercent
            });


                const dto: ExcelRowDTO = {

                voucherDate:
                    this.toDate(
                        this.getValue(row, "Date")
                    ),

                voucherType:
                    String(
                        this.getValue(
                            row,
                            "Voucher Type"
                        ) || ""
                    ).trim(),

                voucherNo,

                invoiceNo:
                    String(
                        this.getValue(
                            row,
                            "Supplier Invoice No",
                            "Invoice No"
                        ) || ""
                    ).trim(),

                otherReferenceNo:
                    String(
                        this.getValue(
                            row,
                            "Other References"
                        ) || ""
                    ).trim(),


                invoiceDate:
                    this.toDate(
                        this.getValue(
                            row,
                            "Supplier Invoice Date",
                            "Invoice Date"
                        )
                    ),

                agencyName: agencyName,

                agencyAddress:
                    this.getValue(
                        row,
                        "Supplier Address",
                        "Buyer Address"
                    ),

                agencyGSTIN:
                    this.getValue(
                        row,
                        "GSTIN/UIN",
                        "Buyer GSTIN",
                        "GSTIN"
                    ),

                agencyPAN:
                    this.getValue(
                        row,
                        "PAN"
                    ),

                branchName:
                    this.getValue(
                        row,
                        "Consignee"
                    ),

                branchAddress:
                    this.getValue(
                        row,
                        "Consignee Address"
                    ),

                particulars: productName,

                sourceParticulars: rawParticulars,

                lineKind: narrationItem?.kind || "PRODUCT",

                hsnNo,

                quantity,

                unit,

                rate,

                taxableAmount: taxableAmountWithNarration,

                cgst,

                sgst,

                igst,

                gstPercent,

                roundOff:
                    this.parseRoundOff(
                        this.getValue(
                            row,
                            "R/OFF"
                        )
                    ),

                tcs:
                    this.parseTcs(
                        this.getValue(row, "TCS", "TCS Amount", "TCS Amt"),
                        rawParticulars
                    ),

                grandTotal:
                    this.toNumber(
                        this.getValue(
                            row,
                            "Gross Total",
                            "Grand Total"
                        )
                    ),

                isCancelled,

                isTotalRow,

                narration:
                    this.getValue(
                        row,
                        "Narration"
                    ),

                transport: {

                    purchaseOrderNo:
                        this.getValue(
                            row,
                            "Order No."
                        ),

                    purchaseOrderDate:
                        this.toDate(
                            this.getValue(
                                row,
                                "Order Date"
                            )
                        ),

                    receiptNoteNo:
                        this.getValue(
                            row,
                            "Receipt Note No."
                        ),

                    receiptNoteDate:
                        this.toDate(
                            this.getValue(
                                row,
                                "Receipt Note Date"
                            )
                        ),

                    lrNo:
                        this.getValue(
                            row,
                            "L.R. No."
                        ),

                    dispatchThrough:
                        this.getValue(
                            row,
                            "Dispatch Through"
                        ),

                    destination:
                        this.getValue(
                            row,
                            "Destination"
                        ),

                    vehicleOrFlightNo:
                        this.getValue(
                            row,
                            "Vessel/Flight No."
                        ),

                    portOfLoading:
                        this.getValue(
                            row,
                            "Port of Loading"
                        ),

                    portOfDischarge:
                        this.getValue(
                            row,
                            "Port of Discharge"
                        ),

                    countryTo:
                        this.getValue(
                            row,
                            "Country To"
                        ),

                    billOfEntryNo:
                        this.getValue(
                            row,
                            "Bill of Entry No."
                        ),

                    billOfEntryDate:
                        this.toDate(
                            this.getValue(
                                row,
                                "Bill of Entry Date"
                            )
                        ),

                    portCode:
                        this.getValue(
                            row,
                            "Port Code"
                        )

                },

                raw: row

            };

            return dto;

        })
            .filter(Boolean)

    }

    static groupAndValidateVouchers(
        rows: ExcelRowDTO[],
        type: "PURCHASE" | "SALE" = "PURCHASE",
        validationErrors: any[] = []
    ): GroupedVoucherDTO[] {

        const voucherMap =
            new Map<string, GroupedVoucherDTO>();

        for (const row of rows) {

            /**
             * Ignore empty rows
             */
            if (
                !row.voucherNo ||
                !row.voucherType
            ) {
                continue;
            }
            if (
                type === "SALE" &&
                !row.agencyName &&
                !row.isCancelled
            ) {
                validationErrors.push({
                    voucherNo: row.voucherNo,
                    invoiceNo: row.invoiceNo,
                    error: `Sale voucher ${row.voucherNo} could not be imported because the agency/customer was missing.`,
                    code: "MISSING_SALE_AGENCY",
                    meta: { particulars: row.particulars, raw: row.raw }
                });
                continue;
            }

            const isRcmPurchase =
                type === "PURCHASE" &&
                row.voucherType
                    .toUpperCase()
                    .includes("RCM PURCHASE");

            /**
             * Purchase & Tax Invoice only
             */
            if (
                !isRcmPurchase &&
                ![
                    "PURCHASE",
                    "TAX INVOICE"
                ].includes(
                    row.voucherType
                        .toUpperCase()
                )
            ) {
                continue;
            }

            const supplierKey =
                type === "PURCHASE"
                    ? (
                        row.agencyGSTIN?.trim().toUpperCase() ||
                        row.agencyName?.trim().toUpperCase() ||
                        ""
                    )
                    : "";

            const key =
                type === "PURCHASE"
                    ? `${row.voucherType.trim().toUpperCase()}_${supplierKey}_${row.voucherNo}_${row.invoiceNo || ""}`
                    : `${row.voucherType}_${row.voucherNo}`;

            if (!voucherMap.has(key)) {

                voucherMap.set(key, {

                    voucherType:
                        row.voucherType,

                    voucherNo:
                        row.voucherNo,

                    voucherDate:
                        row.voucherDate,

                    invoiceNo:
                        row.invoiceNo,

                    invoiceDate:
                        row.invoiceDate,

                    agencyName:
                        row.agencyName,

                    agencyAddress:
                        row.agencyAddress,

                    otherReferenceNo:
                        row.otherReferenceNo,

                    agencyGSTIN:
                        row.agencyGSTIN,

                    agencyPAN:
                        row.agencyPAN,

                    branchName:
                        row.branchName,

                    branchAddress:
                        row.branchAddress,

                    narration:
                        row.narration,

                    rows: [],
                    isCancelled: row.isCancelled,
                    isHiringCharge: row.lineKind === "HIRING_CHARGE",
                    isScrap: row.lineKind === "SCRAP"

                });

            }

            voucherMap
                .get(key)!
                .rows
                .push(row);

        }

        /**
         * Voucher Validation
         */
        const vouchers =
            Array.from(voucherMap.values());

        for (const voucher of vouchers) {

            const isRcmPurchase =
                type === "PURCHASE" &&
                voucher.voucherType
                    .toUpperCase()
                    .includes("RCM PURCHASE");

            /**
             * RCM Purchase does NOT contain inventory items.
             *
             * Particulars may contain the supplier/party name,
             * e.g. SANJAY ROADLINES.
             *
             * That must NOT be treated as an inventory item.
             */
            const itemRows = isRcmPurchase
                ? []
                : voucher.rows.filter(row =>
                    !row.isTotalRow &&
                    row.lineKind !== "HIRING_CHARGE" &&
                    Boolean(row.particulars?.trim())
                );

            if (type === "PURCHASE" && !isRcmPurchase && itemRows.length > 1) {
                this.distributePurchaseGst(itemRows);
            }

            /**
             * RCM Purchase is calculated from its financial values.
             * Normal Purchase uses inventory item rows.
             */
            const financialRows = isRcmPurchase || voucher.isHiringCharge
                ? voucher.rows.filter(row =>
                    !row.isTotalRow &&
                    (
                        (row.taxableAmount || 0) !== 0 ||
                        (row.cgst || 0) !== 0 ||
                        (row.sgst || 0) !== 0 ||
                        (row.igst || 0) !== 0 ||
                        (row.grandTotal || 0) !== 0
                    )
                )
                : itemRows;

            const parsedRoundOff =
                this.firstNonZeroAmount(
                    voucher.rows.map(row => row.roundOff)
                );

            const parsedTcs =
                this.firstNonZeroAmount(
                    voucher.rows.map(row => row.tcs)
                );

            const explicitGrandTotal =
                this.firstNonZeroAmount(
                    voucher.rows.map(row => row.grandTotal)
                );

            const subTotal =
                this.money(
                    financialRows.reduce(
                        (sum, row) =>
                            sum + (row.taxableAmount || 0),
                        0
                    )
                );

            const totalCGST =
                this.money(
                    financialRows.reduce(
                        (sum, row) =>
                            sum + (row.cgst || 0),
                        0
                    )
                );

            const totalSGST =
                this.money(
                    financialRows.reduce(
                        (sum, row) =>
                            sum + (row.sgst || 0),
                        0
                    )
                );

            const totalIGST =
                this.money(
                    financialRows.reduce(
                        (sum, row) =>
                            sum + (row.igst || 0),
                        0
                    )
                );

            const totalGST =
                this.money(
                    totalCGST +
                    totalSGST +
                    totalIGST
                );

            const accountingSubTotal =
                isRcmPurchase &&
                subTotal === 0 &&
                explicitGrandTotal > 0
                    ? this.money(
                        explicitGrandTotal -
                        totalGST -
                        parsedTcs -
                        parsedRoundOff
                    )
                    : subTotal;

            const effectiveRoundOff =
                explicitGrandTotal
                    ? this.money(
                        explicitGrandTotal -
                        accountingSubTotal -
                        totalGST -
                        parsedTcs
                    )
                    : parsedRoundOff;

            const computedGrandTotal =
                this.money(
                    accountingSubTotal +
                    totalGST +
                    parsedTcs +
                    effectiveRoundOff
                );

            voucher.importedTotals = {

                subTotal:
                    accountingSubTotal,

                totalCGST:
                    totalCGST,

                totalSGST:
                    totalSGST,

                totalIGST:
                    totalIGST,

                totalGST:
                    totalGST,

                roundOff:
                    effectiveRoundOff,

                tcs:
                    parsedTcs,

                grandTotal:
                    explicitGrandTotal || computedGrandTotal

            };

            if (
                explicitGrandTotal &&
                Math.abs(
                    computedGrandTotal -
                    explicitGrandTotal
                ) > 0.01
            ) {
                throw new Error(
                    `Voucher ${voucher.voucherNo} total mismatch. Items ${accountingSubTotal} + GST ${totalGST} + RoundOff ${effectiveRoundOff} = ${computedGrandTotal}, but Excel Grand Total is ${explicitGrandTotal}`
                );
            }


            if (!voucher.agencyName) {

                if (type === "SALE") {
                    if (!voucher.isCancelled) {
                        validationErrors.push({
                            voucherNo: voucher.voucherNo,
                            invoiceNo: voucher.invoiceNo,
                            error: `Sale voucher ${voucher.voucherNo} could not be imported because the agency/customer was missing.`,
                            code: "MISSING_SALE_AGENCY",
                            meta: { sourceRows: voucher.rows.map(row => row.raw) }
                        });
                    }
                    continue;
                }

            }

            if (!voucher.branchName) {

                if (type === "SALE") {
                    if (!voucher.isCancelled) {
                        validationErrors.push({
                            voucherNo: voucher.voucherNo,
                            invoiceNo: voucher.invoiceNo,
                            error: `Sale voucher ${voucher.voucherNo} could not be imported because the branch was missing.`,
                            code: "MISSING_SALE_BRANCH",
                            meta: { sourceRows: voucher.rows.map(row => row.raw) }
                        });
                    }
                    continue;
                }

            }

            if (isRcmPurchase) {

                // RCM Purchase has no inventory items.
                // Financial values are handled through financialRows.

            } else if (itemRows.length === 0 && !voucher.isHiringCharge) {

                if (type === "SALE") {

                    validationErrors.push({
                        voucherNo:
                            voucher.voucherNo,

                        invoiceNo:
                            voucher.invoiceNo,

                        error:
                            `No importable item row found in Voucher ${voucher.voucherNo}. The second row has no Particulars; the voucher was skipped.`,

                        code:
                            "MISSING_SALE_PARTICULARS",
                        meta: { sourceRows: voucher.rows.map(row => row.raw), narration: voucher.narration }
                    });

                    continue;
                }

                throw new Error(
                    `No importable item rows found in Voucher ${voucher.voucherNo}. Gross Total/Grand Total rows are ignored.`
                );
            }

            for (const item of itemRows) {

                if (!item.particulars) {

                    throw new Error(
                        `Product missing in Voucher ${voucher.voucherNo}`
                    );

                }

                if (
                    item.quantity <= 0 &&
                    item.taxableAmount > 0
                ) {
                    validationErrors.push({
                        voucherNo: voucher.voucherNo,
                        invoiceNo: voucher.invoiceNo,
                        error: `Product row "${item.particulars}" has taxable value ${item.taxableAmount} but no positive quantity.`,
                        code: "INVALID_PRODUCT_QUANTITY",
                        meta: { particulars: item.particulars, narration: item.narration, raw: item.raw }
                    });
                    continue;

                }

                if (item.quantity < 0) {

                    throw new Error(
                        `Invalid Quantity in Voucher ${voucher.voucherNo}`
                    );

                }

                if (
                    item.rate === undefined ||
                    item.rate === null
                ) {

                    throw new Error(
                        `Rate missing in Voucher ${voucher.voucherNo}`
                    );

                }

            }

        }

        return vouchers;

    }

    static parseAgencyRows(
        rows: Record<string, any>[],
        defaultType: AgencyType = AgencyType.BOTH,
        openingBalanceDate?: Date
    ): AgencyImportDTO[] {

        const agencies =
            new Map<string, AgencyImportDTO>();

        for (const row of rows) {

            const agencyName =
                this.getValue(
                    row,
                    "Agency Name",
                    "Name",
                    "Particulars"
                );


            if (!agencyName) {
                continue;
            }

            const normalizedAgencyName = agencyName
                .replace(/\s+/g, " ")
                .trim();

            if (/^(?:GRAND\s+TOTAL|TOTAL(?:\s+.*)?)$/i.test(normalizedAgencyName)) {
                continue;
            }

            const gstin =
                String(
                    this.getValue(
                        row,
                        "GSTIN",
                        "GSTIN/UIN"
                    ) || ""
                ).trim();

            const openingDebitValue = this.getValue(row, "Opening Balance (Dr)", "Opening Dr", "Opening Debit");
            const openingCreditValue = this.getValue(row, "Opening Balance (Cr)", "Opening Cr", "Opening Credit");
            const openingBalanceValue = this.getValue(
                row,
                "OpeningBalance",
                "Opening Balance",
                "Opening Balance (Dr)",
                "Opening Balance (Cr)",
                "Opening"
            );

            // A blank cell means the source supplied no opening balance. It
            // must not be converted to zero and overwrite an existing ledger.
            const openingBalance = openingBalanceValue === undefined
                ? undefined
                : this.toNumber(openingBalanceValue);
            const openingBalanceText = String(openingBalanceValue ?? "");
            const openingIsCredit = /\bCR\b/i.test(openingBalanceText);
            const openingIsDebit = /\bDR\b/i.test(openingBalanceText);
            const explicitOpeningDebit = openingDebitValue === undefined
                ? 0
                : this.toNumber(openingDebitValue);
            const explicitOpeningCredit = openingCreditValue === undefined
                ? 0
                : this.toNumber(openingCreditValue);

            const key =
                gstin.replace(/\s+/g, " ").trim().toUpperCase() ||
                normalizedAgencyName.toUpperCase();

            if (agencies.has(key)) {
                continue;
            }

            const typeText =
                String(
                    this.getValue(
                        row,
                        "Type"
                    ) || defaultType
                )
                    .trim()
                    .toUpperCase();

            let type: AgencyType;

            switch (typeText) {
                case "CLIENT":

                    type = AgencyType.CLIENT;
                    break;

                case "VENDOR":

                    type = AgencyType.VENDOR;
                    break;

                case "BOTH":

                    type = AgencyType.BOTH;
                    break;

                default:

                    throw new Error(
                        `Invalid Agency Type '${typeText}' for ${agencyName}`
                    );
            }


            const openingBalanceDebit = explicitOpeningDebit || (
                openingBalance !== undefined && type === AgencyType.CLIENT
                    ? openingIsCredit
                        ? 0
                        : openingBalance
                    : 0
            );
            const openingBalanceCredit = explicitOpeningCredit || (
                openingBalance !== undefined && type === AgencyType.VENDOR
                    ? openingIsDebit
                        ? 0
                        : openingBalance
                    : 0
            );

            // A generic opening column can contain a signed Tally display
            // value such as `3,233,918.96 Cr`. Preserve that explicit side
            // even when the agency type's normal nature is the opposite;
            // otherwise the opening is silently imported on the wrong side.
            const signedOpeningDebit = openingBalance !== undefined &&
                openingIsDebit && !explicitOpeningDebit && !explicitOpeningCredit
                ? openingBalance
                : openingBalanceDebit;
            const signedOpeningCredit = openingBalance !== undefined &&
                openingIsCredit && !explicitOpeningDebit && !explicitOpeningCredit
                ? openingBalance
                : openingBalanceCredit;

            agencies.set(key, {

                agencyName: normalizedAgencyName,

                agencyAddress:
                    String(
                        this.getValue(
                            row,
                            "Address"
                        ) || ""
                    ).trim(),

                agencyGSTIN:
                    gstin,

                agencyPAN:
                    String(
                        this.getValue(
                            row,
                            "PAN"
                        ) || ""
                    ).trim(),

                openingBalance,
                openingBalanceDebit: signedOpeningDebit,
                openingBalanceCredit: signedOpeningCredit,
                openingBalanceDate,

                type

            });

        }

        return [...agencies.values()];

    }

    static parseProductRows(
        rows: Record<string, any>[]
    ): ProductImportDTO[] {

        const products = new Map<string, ProductImportDTO>();

        for (const row of rows) {

            const productName =
                String(row.particulars || "").trim();

            if (
                !productName ||
                this.isTotalRow(row, productName)
            )
                continue;

            const openingQty =
                this.toNumber(row.openingBalanceQuantity);

            const openingRate =
                this.toNumber(row.openingBalanceRate);

            products.set(productName.toUpperCase(), {

                productName,

                openingStockKG:
                    openingQty > 0
                        ? openingQty
                        : undefined,

                sellPrice:
                    openingRate > 0
                        ? openingRate
                        : undefined,

                density: 1

            });

        }

        return [...products.values()];
    };

    static parseJournalRows(
        rows: Record<string, any>[],
        sourceSheet?: string,
        headerRow = 8
    ): JournalImportDTO[] {

        return rows

            .map((row, index) => {
                const normalizeJournalText = (value: unknown) =>
                    String(value ?? "")
                        .replace(/[\r\n]+/g, " ")
                        .replace(/\s+/g, " ")
                        .trim();

                const voucherType =
                    String(
                        this.getValue(
                            row,
                            "Vch Type",
                            "Voucher Type",
                            "Journal Name / Type"
                        ) || ""
                    )
                        .trim()
                        .toUpperCase()
                        .replace(/_/g, " ")
                        .replace(/\bRECIEPT\b/g, "RECEIPT")
                        .replace(/\s+/g, " ");

                if (/\bSTOCK\s+JOURNAL\b/i.test(voucherType)) {
                    return null;
                }

                // Skip Purchase & Tax Invoice

                const voucherNo =
                    String(
                        this.getValue(
                            row,
                            "Vch No",
                            "Voucher No",
                            "Voucher Number"
                        ) || ""
                    );
                const normalizedVoucherNo = normalizeJournalText(voucherNo);

                const isBankVoucher = ["BANK RECEIPT", "BANK PAYMENT"].includes(voucherType);

                // Keep malformed bank rows in the import pipeline so the
                // caller can report the missing voucher number instead of
                // silently dropping them.
                const isSalesInvoice = voucherType === "TAX INVOICE";

                if (!normalizedVoucherNo && voucherType !== "OPENING BALANCE" && !isBankVoucher && !isSalesInvoice)
                    return null;

                const invoiceNo =
                    String(
                        this.getValue(
                            row,
                            "Purchase Invoice No",
                            "Purchase/Sale Invoice No",
                            "Purchase/Sale Invoice Number",
                            "Source Purchase Invoice No",
                            "Supplier Invoice No",
                            "Invoice No"
                        ) || ""
                    ).trim();

                const otherReferenceNo =
                    String(
                        this.getValue(
                            row,
                            "Other References",
                            "Other Reference",
                            "Reference No"
                        ) || ""
                    ).trim();

                const particulars = this.getJournalParticulars(row);
                const sourceSerialNoValue = normalizeJournalText(this.getValue(
                    row, "Sr.No", "Sr. No", "Sr No", "Serial No", "S No"
                ));
                const rawPath = normalizeJournalText(this.getValue(
                    row, "Path", "Account Path", "Ledger Path"
                ));
                const pathParts = rawPath.split(/[\\/]/).map(value => normalizeJournalText(value)).filter(Boolean);
                const accountName = normalizeJournalText(this.getValue(
                    row, "Ledger / Account Name", "Account/Ledger", "Account / Ledger", "Ledger", "Account Name"
                ) || pathParts[pathParts.length - 1] || particulars || "");
                const normalizedVoucherType = voucherType.replace(/_/g, " ").replace(/\s+/g, " ").trim();
                const sourceSerialNo = sourceSerialNoValue || (
                    ["RCM DEBIT NOTE", "RCM CREDIT NOTE"].includes(normalizedVoucherType)
                        ? `${normalizedVoucherNo}:${index + 1}`
                        : ""
                );

                if (this.isTotalRow(row, particulars)) {
                    return null;
                }

                return {

                    importIndex:
                        index + 1,

                    sourceSheet,

                    sourceRow: index + headerRow + 1,
                    sourceSerialNo,
                    journalGroup: normalizeJournalText(this.getValue(row, "Jrn Grp", "Journal Group", "Jrn Group") || pathParts[0] || ""),
                    subGroup: normalizeJournalText(this.getValue(row, "Sub Grp", "Sub Group") || pathParts[1] || ""),
                    subGroup2: normalizeJournalText(this.getValue(row, "Sub Grp 2", "Sub Group 2", "Sub Group2") || pathParts[2] || ""),
                    subGroup3: normalizeJournalText(this.getValue(row, "Sub Grp 3", "Sub Group 3", "Sub Group3") || pathParts[3] || ""),
                    accountName,
                    narration: String(this.getValue(row, "Narration") || ""),
                    remarks: String(this.getValue(row, "Remarks", "Remark") || ""),

                    date:
                        this.toDate(
                            this.getValue(
                                row,
                                "Date"
                            )
                        ),

                    voucherNo: normalizedVoucherNo,

                    invoiceNo,

                    otherReferenceNo,

                    voucherType,

                    accountingVoucherType:
                        normalizeImportedTransactionType(
                            this.getValue(row, "Type", "Account Type", "Purchase Type")
                        ) || undefined,

                    path: rawPath || undefined,

                    particulars,

                    debitAmount:
                        this.toNumber(
                            this.getValue(
                                row,
                                "Debit Amount",
                                "Debit"
                            )
                        ),

                    creditAmount:
                        this.toNumber(
                            this.getValue(
                                row,
                                "Credit Amount",
                                "Credit"
                            )
                        ),

                    raw: row

                };

            })

            .filter(Boolean);

    }

    private static getJournalParticulars(row: Record<string, any>) {
        const directParty = this.getValue(
            row,
            "Customer",
            "Buyer",
            "Party",
            "Particular",
            "Supplier",
            "Consignee"
        );

        if (directParty) {
            return String(directParty).trim();
        }

        const particulars = String(this.getValue(row, "Particulars") || "").trim();
        if (!/^(?:BY|TO)$/i.test(particulars)) {
            return particulars;
        }

        const values = Object.values(row);
        const markerIndex = values.findIndex(value =>
            /^(?:BY|TO)$/i.test(String(value || "").trim())
        );

        if (markerIndex >= 0) {
            for (const value of values.slice(markerIndex + 1)) {
                const candidate = String(value || "").trim();
                if (
                    candidate &&
                    !/^(?:BY|TO|TAX\s+INVOICE|GST[_ ]?SALES|IGST[_ ]?SALES|SCRAP[_ ]?DRUMS?)$/i.test(candidate) &&
                    !/^[\d,.-]+$/.test(candidate)
                ) {
                    return candidate;
                }
            }
        }

        return particulars;
    }
}
