import assert from "node:assert/strict";
import test from "node:test";
import { Writable } from "node:stream";
import ExcelJS from "exceljs";
import { ApiError } from "../../core/middleware/errorHandler";
import { prisma } from "../../config/db";
import { purchaseExportColumns } from "./purchase.export";
import { salesExportColumns } from "./sales.export";
import { exportColumnOptions, exportTotalLabelColumn, selectExportColumns } from "./export-column-selection";
import { PurchaseService } from "../purchase/purchase.service";
import { SalesService } from "../sales/sales.service";
import { getAllPurchases, getPurchaseExportColumns } from "../purchase/purchase.controller";
import { getAllSales, getSalesExportColumns } from "../sales/sales.controller";
import { swaggerSpec } from "../../core/docs/swagger";

const registers = [
    { name: "Purchase", columns: purchaseExportColumns, service: PurchaseService, method: "getAllPurchases", handler: getAllPurchases, options: getPurchaseExportColumns },
    { name: "Sale", columns: salesExportColumns, service: SalesService, method: "getAllSales", handler: getAllSales, options: getSalesExportColumns }
];

function workbookResponse() {
    const chunks: Buffer[] = [];
    const headers: Record<string, unknown> = {};
    const res = new Writable({ write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); } }) as any;
    res.status = (status: number) => { assert.equal(status, 200); return res; };
    res.setHeader = (name: string, value: unknown) => { headers[name] = value; return res; };
    return { res, headers, buffer: () => Buffer.concat(chunks) };
}

const rows = [
    { invoiceNo: "INV-1", grandTotal: 123.45, totalCGSTAmount: 1.23, invoiceDate: new Date("2025-04-30T00:00:00Z"), items: [] },
    { invoiceNo: "INV-2", grandTotal: 210, totalCGSTAmount: 2.34, invoiceDate: new Date("2025-05-01T00:00:00Z"), items: [] }
];

for (const register of registers) {
    test(`${register.name} catalog exposes unique stable IDs and keeps all default columns`, () => {
        const options = exportColumnOptions(register.columns);
        assert.equal(new Set(options.defaultColumns).size, register.columns.length);
        assert.deepEqual(options.columns.map(column => column.label), register.columns.map(column => column.header));
        assert.deepEqual(selectExportColumns(register.columns, undefined), register.columns);
        assert.equal(exportTotalLabelColumn(register.columns), 1);
        let body: any;
        register.options({} as any, { status: () => ({ json: (value: unknown) => { body = value; } }) } as any);
        assert.deepEqual(body, { success: true, data: options });
    });

    test(`${register.name} selection accepts ordered IDs and rejects invalid selections`, () => {
        for (const value of ["grandTotal,invoiceNo,cgstAmount", ["grandTotal", "invoiceNo,cgstAmount"]]) {
            assert.deepEqual(selectExportColumns(register.columns, value).map(column => column.id), ["grandTotal", "invoiceNo", "cgstAmount"]);
        }
        for (const value of ["", " ", [], null, {}, 1, ["invoiceNo", 1], "invoiceNo,", ",invoiceNo", "invoiceNo,invoiceNo", "unknown", "__proto__", "agency.password"]) {
            assert.throws(() => selectExportColumns(register.columns, value), (error: unknown) => error instanceof ApiError && error.statusCode === 400);
        }
    });

    test(`${register.name} controller writes exactly the selected XLSX columns, order and totals`, async (t) => {
        const service = t.mock.method(register.service as any, register.method, async (_actor: any, _query: any) => ({ data: rows }));
        const originalFindFirst = prisma.branch.findFirst;
        (prisma.branch as any).findFirst = async () => ({ name: "Test Company" });
        t.after(() => { (prisma.branch as any).findFirst = originalFindFirst; });
        const cases = [
            { selection: "grandTotal,invoiceNo,cgstAmount", data: rows },
            { selection: "grandTotal,cgstAmount", data: rows },
            { selection: "grandTotal", data: rows },
            { selection: "invoiceNo", data: rows },
            { selection: undefined, data: rows },
            { selection: "grandTotal,cgstAmount", data: [] }
        ];
        for (const { selection, data } of cases) {
            service.mock.mockImplementation(async () => ({ data }));
            const response = workbookResponse();
            const query = {
                export: "true", ...(selection === undefined ? {} : { columns: selection }),
                branchId: "branch-a", fromDate: "2025-04-01", toDate: "2025-05-01", search: "INV", status: "APPROVED"
            };
            let error: unknown;
            await register.handler({ user: { id: "admin" }, query } as any, response.res, (value?: unknown) => { error = value; });
            assert.equal(error, undefined);
            const args = service.mock.calls[service.mock.calls.length - 1].arguments[1] as any;
            assert.equal(args.export, true);
            assert.equal(args.branchId, "branch-a");
            assert.equal(args.search, "INV");
            assert.equal(args.status, "APPROVED");
            assert.equal(args.fromDate.toISOString(), "2025-03-31T18:30:00.000Z");
            assert.match(String(response.headers["Content-Disposition"]), /\.xlsx/);
            const workbook = new ExcelJS.Workbook();
            await workbook.xlsx.load(response.buffer() as any);
            const sheet = workbook.worksheets[0];
            const selected = selectExportColumns(register.columns, selection);
            const expectedHeaders = selected.map(column => column.header);
            let headerRow = 0;
            sheet.eachRow((row, number) => {
                if (JSON.stringify((row.values as any[]).slice(1)) === JSON.stringify(expectedHeaders)) headerRow = number;
            });
            assert.ok(headerRow > 0);
            assert.equal(sheet.columnCount, selected.length);
            for (const [index, column] of selected.entries()) {
                const footer = sheet.lastRow!.getCell(index + 1);
                if (column.id === "grandTotal") {
                    assert.equal(footer.value, data.length ? 333.45 : 0);
                    if (data.length) {
                        assert.equal(sheet.getCell(headerRow + 1, index + 1).value, 123.45);
                        assert.equal(sheet.getCell(headerRow + 1, index + 1).numFmt, column.numFmt);
                    }
                }
                if (column.id === "cgstAmount") assert.equal(footer.value, data.length ? 3.57 : 0);
                if (column.id === "invoiceNo" && data.length) assert.equal(sheet.getCell(headerRow + 1, index + 1).value, "INV-1");
            }
        }
    });

    test(`${register.name} rejects bad export columns before reading data and leaves normal lists unchanged`, async (t) => {
        const service = t.mock.method(register.service as any, register.method, async () => ({ data: rows }));
        let error: unknown;
        await register.handler({ user: { id: "admin" }, query: { export: "true", columns: "unknown" } } as any, {} as any, (value?: unknown) => { error = value; });
        assert.ok(error instanceof ApiError && error.statusCode === 400);
        assert.equal(service.mock.callCount(), 0);
        let body: any;
        await register.handler({ user: { id: "admin" }, query: { columns: "unknown" } } as any, {
            status: () => ({ json: (value: unknown) => { body = value; } })
        } as any, (value?: unknown) => { throw value; });
        assert.deepEqual(body.data, { data: rows });
    });
}

test("column IDs are validated against the requested register", () => {
    assert.throws(() => selectExportColumns(purchaseExportColumns, "buyer"), /Unknown export column/);
    assert.throws(() => selectExportColumns(salesExportColumns, "supplier"), /Unknown export column/);
});

test("Purchase and Sale document the column catalogs and custom export query", () => {
    const spec = swaggerSpec as any;
    for (const module of ["purchases", "sales"]) {
        assert.ok(spec.paths[`/api/${module}/export-columns`]?.get);
        const parameters = spec.paths[`/api/${module}/get-all`]?.get.parameters;
        assert.ok(parameters?.some((parameter: any) => parameter.name === "columns"));
        assert.ok(parameters?.some((parameter: any) => parameter.name === "export"));
    }
});
