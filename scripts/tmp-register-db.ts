import * as fs from "fs";
import { prisma } from "../src/config/db";
import { ExcelImportService } from "../src/modules/import/excelImport.service";

const norm = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim().toUpperCase();

async function load(path: string, type: "PURCHASE" | "SALE") {
    const workbook = ExcelImportService.readExcel(fs.readFileSync(path));
    const worksheet = ExcelImportService.getWorkSheet(workbook);
    const headerRow = ExcelImportService.detectHeaderRow(worksheet, type);
    const rawRows = ExcelImportService.readRows(worksheet, { headerRow });
    const errors: any[] = [];
    const parsed = ExcelImportService.parseRows(rawRows, type, errors);
    const vouchers = ExcelImportService.groupAndValidateVouchers(parsed, type, []);
    return { parsed, vouchers };
}

async function main() {
    const purchase = await load("C:\\Users\\razon\\Downloads\\Purchase Import 12-08-2026.xlsx", "PURCHASE");
    const sale = await load("C:\\Users\\razon\\Downloads\\Sales120826.xlsx", "SALE");

    for (const [label, data] of [["PURCHASE", purchase], ["SALE", sale]] as const) {
        const kinds: Record<string, number> = {};
        data.parsed.forEach((r: any) => { kinds[r.lineKind] = (kinds[r.lineKind] || 0) + 1; });
        console.log(`\n== ${label} line kinds:`, kinds);

        const productLines = data.parsed.filter((r: any) => r.lineKind === "PRODUCT");
        const productNames = [...new Set(productLines.map((r: any) => norm(r.particulars)))];
        const dbProducts = await prisma.product.findMany({ select: { name: true } });
        const dbProductSet = new Set(dbProducts.map(p => norm(p.name)));
        const missingProducts = productNames.filter(n => n && !dbProductSet.has(n));
        console.log(`${label} distinct product names: ${productNames.length}, missing in DB: ${missingProducts.length}`);
        console.log("  missing sample:", missingProducts.slice(0, 25));

        const agencyKey = (r: any) => label === "PURCHASE" ? norm(r.agencyName) : norm(r.agencyName);
        const agencyNames = [...new Set(data.vouchers.map((v: any) => norm(v.agencyName)))].filter(Boolean);
        const dbAgencies = await prisma.agency.findMany({ select: { name: true, gstin: true } });
        const dbAgencySet = new Set(dbAgencies.map(a => norm(a.name)));
        const missingAgencies = agencyNames.filter(n => !dbAgencySet.has(n));
        console.log(`${label} distinct agencies: ${agencyNames.length}, missing by name in DB: ${missingAgencies.length}`);
        console.log("  missing sample:", missingAgencies.slice(0, 25));
        void agencyKey;

        const invoiceNos = data.vouchers.map((v: any) => v.invoiceNo).filter(Boolean);
        const voucherNos = data.vouchers.map((v: any) => v.voucherNo);
        const existingVoucher = label === "PURCHASE"
            ? await prisma.purchase.count({ where: { invoiceNo: { in: invoiceNos } } })
            : await prisma.sale.count({ where: { invoiceNo: { in: voucherNos } } });
        console.log(`${label} vouchers already in DB by number: ${existingVoucher}`);
    }

    console.log("\nDB totals: purchases", await prisma.purchase.count(), "| sales", await prisma.sale.count(), "| agencies", await prisma.agency.count());
}

main()
    .catch(error => { console.error(error); process.exitCode = 1; })
    .finally(async () => { await prisma.$disconnect(); });
