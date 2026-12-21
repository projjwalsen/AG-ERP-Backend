import assert from "node:assert/strict";
import crypto from "crypto";
import test from "node:test";
import {
    decryptSek,
    encryptAesFromBytes,
    encryptAuthData,
    readGstinData,
} from "./ewaybill.crypto";

test("encrypts the e-Way Bill auth payload for the NIC public key", () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
        modulusLength: 2048,
    });
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const appKey = crypto.randomBytes(32).toString("base64");
    const encrypted = encryptAuthData(
        {
            action: "ACCESSTOKEN",
            username: "api-user",
            password: "secret",
            app_key: appKey,
        },
        pem
    );

    const decrypted = crypto.privateDecrypt(
        { key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING },
        Buffer.from(encrypted, "base64")
    );
    const payload = JSON.parse(Buffer.from(decrypted.toString("utf8"), "base64").toString("utf8"));
    assert.equal(payload.username, "api-user");
    assert.equal(payload.app_key, appKey);
});

test("decrypts the session key and GSTIN envelope", () => {
    const appKey = crypto.randomBytes(32);
    const sek = crypto.randomBytes(32);
    const rek = crypto.randomBytes(32);
    const details = {
        gstin: "29AKLPM8755F1Z2",
        tradeName: "XYZ Traders",
        legalName: "NICTEST",
        address1: "SOME STREET",
        address2: "SOME CITY",
        stateCode: "29",
        pinCode: "560079",
        txpType: "REG",
        status: "ACT",
        blkStatus: "U",
    };

    const parsed = readGstinData(
        {
            status: "1",
            data: encryptAesFromBytes(Buffer.from(JSON.stringify(details), "utf8"), rek),
            rek: encryptAesFromBytes(rek, sek),
        },
        decryptSek(encryptAesFromBytes(sek, appKey), appKey)
    );

    assert.equal(parsed.legalName, "NICTEST");
    assert.equal(parsed.status, "ACT");
});
