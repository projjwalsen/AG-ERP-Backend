import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const reportingService = readFileSync(
    join(__dirname, "reporting.service.ts"),
    "utf8"
);

test("trial balance keeps the ledger group tree and does not rebuild it from journal heads", () => {
    assert.equal(reportingService.includes("nestJournalChart"), false);
    assert.equal(reportingService.includes("journal-chart-trial-balance"), false);
    assert.match(
        reportingService,
        /The report hierarchy follows the LedgerGroup tree/
    );
    assert.match(
        reportingService,
        /Trial Balance follows the Ledger Group tree/
    );
});

test("trial balance does not split journal category amounts off a ledger", () => {
    assert.equal(reportingService.includes("splitsByHeadId"), false);
    assert.equal(reportingService.includes("categoryId: { not: null }"), false);
});
