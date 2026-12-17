import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "../../core/middleware/errorHandler";
import { toAgencyGstMetadata } from "./gstin-details";

const gstin = "29AKLPM8755F1Z2";

test("saves active GSTIN metadata from the e-Way Bill response", () => {
    const metadata = toAgencyGstMetadata(
        {
            gstin,
            tradeName: "XYZ Traders",
            legalName: "NICTEST",
            address1: "SOME STREET",
            address2: "SOME CITY",
            stateCode: "29",
            pinCode: "560079",
            txpType: "REG",
            status: "ACT",
            blkStatus: "U",
            dtReg: "15/08/2017",
        },
        gstin,
        new Date("2026-12-17T06:30:00.000Z")
    );

    assert.equal(metadata.gstLegalName, "NICTEST");
    assert.equal(metadata.gstTradeName, "XYZ Traders");
    assert.equal(metadata.gstStatus, "ACT");
    assert.equal(metadata.gstTaxpayerType, "Regular");
    assert.equal(metadata.gstAddress, "SOME STREET, SOME CITY");
    assert.equal(metadata.gstStateCode, "29");
    assert.equal(metadata.gstPinCode, "560079");
    assert.equal(metadata.gstBlockStatus, "U");
    assert.equal(metadata.gstRegistrationDate?.toISOString(), "2017-08-15T00:00:00.000Z");
});

test("rejects a cancelled or blocked GSTIN", () => {
    assert.throws(
        () => toAgencyGstMetadata({ gstin, status: "CNL", stateCode: "29" }, gstin),
        (error: unknown) => error instanceof ApiError && error.statusCode === 400
    );
    assert.throws(
        () => toAgencyGstMetadata(
            { gstin, status: "ACT", blkStatus: "B", stateCode: "29" },
            gstin
        ),
        (error: unknown) =>
            error instanceof ApiError &&
            error.message === "GSTIN is blocked on the e-Way Bill system"
    );
});
