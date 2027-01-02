import assert from "node:assert/strict";
import test from "node:test";
import {
    isValidIndianMobileNumber,
    isValidTenDigitPhone,
} from "./loc.utils";

test("accepts a blank optional phone or mobile number", () => {
    assert.equal(isValidTenDigitPhone(""), true);
    assert.equal(isValidTenDigitPhone(undefined), true);
    assert.equal(isValidIndianMobileNumber(""), true);
});

test("accepts exactly 10 digit phone numbers", () => {
    assert.equal(isValidTenDigitPhone("9876543210"), true);
    assert.equal(isValidTenDigitPhone("98765 43210"), true);
    assert.equal(isValidIndianMobileNumber("9876543210"), true);
    assert.equal(isValidIndianMobileNumber("1234567895"), true);
    assert.equal(isValidIndianMobileNumber("12345-67895"), true);
});

test("rejects phone numbers that are not 10 digits", () => {
    assert.equal(isValidTenDigitPhone("987654321"), false);
    assert.equal(isValidTenDigitPhone("98765432101"), false);
    assert.equal(isValidTenDigitPhone("+919876543210"), false);
    assert.equal(isValidIndianMobileNumber("987654321"), false);
    assert.equal(isValidIndianMobileNumber("+919876543210"), false);
    assert.equal(isValidIndianMobileNumber("5876543210"), true);
    assert.equal(isValidIndianMobileNumber("0123456789"), true);
});
