import test from "node:test";
import assert from "node:assert/strict";
import { readUnit } from "./unit.service";

test("a unit is stored with a capital symbol and a stock unit", () => {
    assert.deepEqual(readUnit({ name: " Drum ", symbol: " drum", baseUnit: "KG", conversionFactor: "200" }), {
        name: "Drum", symbol: "DRUM", baseUnit: "KG", conversionFactor: 200,
    });
    assert.equal(readUnit({ name: "Box", symbol: "BOX", baseUnit: "NOS" }).conversionFactor, 1);
});

test("incomplete units are refused", () => {
    const good = { name: "Drum", symbol: "DRUM", baseUnit: "KG", conversionFactor: 200 };
    assert.throws(() => readUnit({ ...good, name: "" }), /name is required/);
    assert.throws(() => readUnit({ ...good, symbol: "" }), /symbol is required/);
    assert.throws(() => readUnit({ ...good, baseUnit: "DRUM" }), /stock unit/);
    for (const conversionFactor of [0, -1, "abc", Infinity, 0.0000001]) {
        assert.throws(() => readUnit({ ...good, conversionFactor }), /greater than zero/);
    }
});
