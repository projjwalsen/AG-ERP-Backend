import test from "node:test";
import assert from "node:assert/strict";
import { readAgencyAddresses, resolveSaleAddresses } from "./agency-address";
import { SalesToInvMapper } from "../../core/utils/saleToInvMapper";

test("agency addresses are trimmed and get their GST state code", () => {
    assert.equal(readAgencyAddresses(undefined), undefined);
    assert.deepEqual(readAgencyAddresses([]), []);
    const [row] = readAgencyAddresses([
        { type: "SHIPPING", label: " ", addressLine1: " 2 Depot Rd ", state: "Gujarat", stateCode: "99", pinCode: "395001" },
    ])!;
    assert.equal(row.addressLine1, "2 Depot Rd");
    assert.equal(row.label, null);
    assert.equal(row.stateCode, "24");
});

test("invalid agency addresses are refused", () => {
    const bad = (row: unknown, message: RegExp) => assert.throws(() => readAgencyAddresses([row]), message);
    bad({ type: "OTHER", addressLine1: "x" }, /billing, shipping or both/);
    bad({ type: "BOTH", addressLine1: " " }, /line 1 is required/);
    bad({ type: "BOTH", addressLine1: "x", state: "Nowhere" }, /Invalid state/);
    bad({ type: "BOTH", addressLine1: "x", pinCode: "12" }, /Invalid PIN/);
    assert.throws(() => readAgencyAddresses("x"), /must be a list/);
});

test("a sale copies the chosen addresses and refuses others", async () => {
    const agency = { id: "a", addressLine1: "Main Rd", stateCode: "27" };
    const db = {
        agencyAddress: {
            findFirst: async ({ where }: any) => (where.id === "s1" && where.type.in.includes("SHIPPING")
                ? { addressLine1: "2 Depot Rd", label: "Depot" }
                : null),
        },
    } as any;
    const picked = await resolveSaleAddresses(db, agency, { billingAddressId: "MAIN", shippingAddressId: "s1" });
    assert.equal(picked.billingAddress?.addressLine1, "Main Rd");
    assert.equal(picked.shippingAddress?.label, "Depot");
    assert.deepEqual(await resolveSaleAddresses(db, agency, {}), { billingAddress: undefined, shippingAddress: undefined });
    await assert.rejects(resolveSaleAddresses(db, agency, { billingAddressId: "s1" }), /not available for this customer/);
});

test("the invoice prints the chosen addresses, and the old ones when none were chosen", () => {
    const sale = {
        agency: { name: "Customer", addressLine1: "Main Rd", state: "Maharashtra" },
        branch: { name: "Branch", addressLine1: "Plot 1", state: "Goa" },
        items: [],
    };
    const before = SalesToInvMapper.map(sale);
    assert.deepEqual([before.consigneeName, before.consigneeAddress], ["Branch", "Plot 1, Goa"]);
    assert.equal(before.buyerAddress, "Main Rd, Maharashtra");

    const after = SalesToInvMapper.map({
        ...sale,
        billingAddress: { addressLine1: "1 Bill St" },
        shippingAddress: { addressLine1: "2 Depot Rd", state: "Gujarat", stateCode: "24" },
    });
    assert.deepEqual([after.consigneeName, after.consigneeAddress, after.consigneeStateCode], ["Customer", "2 Depot Rd, Gujarat", "24"]);
    assert.equal(after.buyerAddress, "1 Bill St");
});
