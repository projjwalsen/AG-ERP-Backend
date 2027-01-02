import assert from "node:assert/strict";
import test from "node:test";
import { ProductUnit } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/client";
import { ApiError } from "./errorHandler";
import { validateInputFields, validateRequestInput } from "./inputValidation";
import { parseCalendarDate } from "../utils/date.validation";
import { parseDate, parseISTDateRange } from "../utils/loc.utils";
import { assertPositiveDensity, convertKGToLTR, convertLTRToKG, getStockQuantities } from "../utils/density.utils";
import { ProductService } from "../../modules/product_master/product.service";
import { ManufacturingService } from "../../modules/manufacturing/manufacturing.service";
import { DistillationService } from "../../modules/manufacturing/distillation.service";
import { ImportResolver } from "../../modules/import/import.resolver";
import { prisma } from "../../config/db";

const isBadRequest = (error: unknown) => error instanceof ApiError && error.statusCode === 400;

test("rejects impossible calendar days before JavaScript can normalize them", () => {
    for (const value of ["2025-04-31", "2025-02-29", "1900-02-29", "2024-02-30", "2025-00-15", "2025-13-01", "2025-01-00"]) {
        assert.throws(() => parseCalendarDate(value), isBadRequest);
        assert.throws(() => parseDate(value, "invoiceDate"), isBadRequest);
        assert.throws(() => parseISTDateRange(value), isBadRequest);
        assert.throws(() => parseISTDateRange(undefined, value), isBadRequest);
    }
    assert.throws(() => parseCalendarDate("2025-04-31T08:00:00+05:30"), isBadRequest);
    assert.throws(() => parseCalendarDate("2025-04-30T24:00:00Z"), isBadRequest);
});

test("accepts real dates, leap years and ISO timestamps without changing the instant", () => {
    for (const value of ["2025-04-30", "2024-02-29", "2000-02-29", "2025-12-31T23:30:00-05:00", "2025-04-30T00:00:00+05:30"]) {
        assert.equal(parseCalendarDate(value).getTime(), new Date(value).getTime());
    }
    const range = parseISTDateRange("2025-04-30", "2025-04-30");
    assert.equal(range.fromDate?.toISOString(), "2025-04-29T18:30:00.000Z");
    assert.equal(range.toDate?.toISOString(), "2025-04-30T18:29:59.999Z");
    assert.throws(() => parseISTDateRange("2025-05-01", "2025-04-30"), isBadRequest);
});

test("rejects ambiguous dates, malformed values and collections in date fields", () => {
    for (const value of ["31/04/2025", "04/05/2025", "tomorrow", "2025-04", "2025-4-30", 1746057600000, true, [], {}, new Date(NaN)]) {
        assert.throws(() => parseCalendarDate(value), isBadRequest);
    }
});

test("rejects negative, zero and non-finite densities in conversions and count stock", () => {
    for (const value of [-0.85, "-0.85", 0, "", " ", NaN, Infinity, -Infinity, "Infinity", "invalid", true, [], {}]) {
        assert.throws(() => assertPositiveDensity(value), isBadRequest);
        assert.throws(() => convertKGToLTR(100, value as any), isBadRequest);
        assert.throws(() => convertLTRToKG(100, value as any), isBadRequest);
        assert.throws(() => getStockQuantities(100, ProductUnit.NOS, value as any), isBadRequest);
    }
    assert.equal(assertPositiveDensity(new Decimal("0.85")), 0.85);
    assert.equal(assertPositiveDensity("0.85"), 0.85);
    assert.equal(convertLTRToKG(100, 0.85), 85);
    assert.deepEqual(getStockQuantities(85, ProductUnit.KG, 0.85), { quantityKG: 85, quantityLTR: 100 });
});

test("validates nested density and transport dates with a useful field path", () => {
    assert.throws(() => validateInputFields({ items: [{ density: -1 }] }), /items\.0\.density/);
    assert.throws(() => validateInputFields({ outputDensity: -1 }), /outputDensity/);
    assert.throws(() => validateInputFields({ transport: { lrDate: "2025-04-31" } }), /transport\.lrDate/);
    assert.doesNotThrow(() => validateInputFields({ density: null, invoiceDate: "", transport: { lrDate: null }, items: [{ density: 0.85 }], remarks: "31 April 2025" }));
});

test("request middleware blocks invalid bodies and query filters before the handler", () => {
    for (const req of [
        { body: { density: -1 }, query: {} },
        { body: { invoiceDate: "2025-04-31" }, query: {} },
        { body: {}, query: { fromDate: "2025-04-31" } },
        { body: {}, query: { toDate: ["2025-04-30", "2025-05-01"] } }
    ]) {
        let error: unknown;
        validateRequestInput(req as any, {} as any, (value?: unknown) => { error = value; });
        assert.ok(isBadRequest(error));
    }
    let calls = 0;
    validateRequestInput({ body: { density: 0.85, invoiceDate: "2025-04-30" }, query: {} } as any, {} as any, (error?: unknown) => {
        assert.equal(error, undefined);
        calls++;
    });
    assert.equal(calls, 1);
});

test("services reject invalid density even when called outside HTTP middleware", async (t) => {
    const actor = { id: "admin", branchAccessType: "ALL" };
    const productPayload = {
        name: "Oil", category: "Oil", baseUnit: ProductUnit.KG,
        operationalUnit: ProductUnit.LTR, sellPricePerUnit: 10
    };
    const originalFindUnique = prisma.product.findUnique;
    const findProduct = t.mock.fn(async (_args: any) => ({
        ...productPayload, id: "product", density: new Decimal("0.85")
    }));
    (prisma.product as any).findUnique = findProduct;
    t.after(() => { (prisma.product as any).findUnique = originalFindUnique; });
    const originalTransaction = prisma.$transaction;
    const writes = t.mock.fn(async () => {
        throw new Error("Invalid density must be rejected before a write transaction");
    });
    (prisma as any).$transaction = writes;
    t.after(() => { (prisma as any).$transaction = originalTransaction; });
    for (const density of [-0.85, 0, NaN, Infinity]) {
        await assert.rejects(ProductService.createProduct(actor, { ...productPayload, density }), isBadRequest);
        await assert.rejects(ProductService.updateProduct(actor, "product", { density }), isBadRequest);
        const blend = {
            branchId: "branch", outputProductId: "output", outputQuantity: 100, outputUnit: ProductUnit.KG,
            items: [{ productId: "input", batchId: "batch", quantity: 100, unit: ProductUnit.KG, density }]
        };
        await assert.rejects(ManufacturingService.previewManufacture(actor, blend), isBadRequest);
        await assert.rejects(ManufacturingService.createManufacture(actor, blend), isBadRequest);
        await assert.rejects(DistillationService.approve(actor, "distillation", { outputDensity: density } as any), isBadRequest);
        await assert.rejects(ImportResolver.resolveOrCreateProductMaster("branch", { productName: "Oil", density }), isBadRequest);
    }
    assert.equal(findProduct.mock.callCount(), 4);
    assert.equal(writes.mock.callCount(), 0);
});
