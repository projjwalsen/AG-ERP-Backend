import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "../../core/middleware/errorHandler";
import { resolveAgencyCreditTerms } from "./agency-credit";

test("saves credit period days and credit limit only when each switch is on", () => {
    const terms = resolveAgencyCreditTerms({
        creditPeriodEnabled: true,
        creditPeriodDays: 30,
        creditLimitEnabled: true,
        creditLimit: 150000.5,
    }, { defaults: true });

    assert.deepEqual(terms, {
        creditPeriodEnabled: true,
        creditPeriodDays: 30,
        creditLimitEnabled: true,
        creditLimit: 150000.5,
    });
});

test("clears the stored days and amount when the switches are off", () => {
    const terms = resolveAgencyCreditTerms({
        creditPeriodEnabled: false,
        creditPeriodDays: 15,
        creditLimitEnabled: false,
        creditLimit: 1000,
    }, { defaults: true });

    assert.deepEqual(terms, {
        creditPeriodEnabled: false,
        creditPeriodDays: null,
        creditLimitEnabled: false,
        creditLimit: null,
    });
});

test("requires the days and the amount when the matching switch is on", () => {
    assert.throws(
        () => resolveAgencyCreditTerms({ creditPeriodEnabled: true }, { defaults: true }),
        (error: unknown) => error instanceof ApiError && error.statusCode === 400
    );
    assert.throws(
        () => resolveAgencyCreditTerms({ creditLimitEnabled: true, creditLimit: 0 }, { defaults: true }),
        (error: unknown) =>
            error instanceof ApiError &&
            error.message === "Credit limit must be greater than 0"
    );
});

test("leaves credit terms unchanged when an update omits them", () => {
    assert.equal(resolveAgencyCreditTerms({}, { defaults: false }), undefined);
});
