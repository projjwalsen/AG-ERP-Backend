import assert from "node:assert/strict";
import test from "node:test";
import { nestJournalChart } from "./journal-chart-trial-balance";

test("nests a primary group, subgroup, and category ledger without double counting", () => {
    const roots = [
        {
            id: "group:assets",
            name: "Current Assets",
            rowType: "accountingHeader",
            periodDebit: 0,
            children: [
                {
                    id: "ledger:gold",
                    ledgerId: "gold",
                    name: "Gold",
                    account: "Gold",
                    rowType: "ledger",
                    openingDebit: 0,
                    openingCredit: 0,
                    periodDebit: 100,
                    periodCredit: 0,
                    closingDebit: 100,
                    closingCredit: 0,
                    closingSigned: 100,
                    children: []
                }
            ]
        },
        {
            id: "group:exp",
            name: "Indirect Expenses",
            rowType: "accountingHeader",
            periodDebit: 0,
            children: [
                {
                    id: "ledger:orn",
                    ledgerId: "orn",
                    name: "Ornaments",
                    account: "Ornaments",
                    rowType: "ledger",
                    openingDebit: 0,
                    openingCredit: 0,
                    periodDebit: 40,
                    periodCredit: 0,
                    closingDebit: 40,
                    closingCredit: 0,
                    closingSigned: 40,
                    children: []
                }
            ]
        }
    ];

    nestJournalChart(
        roots,
        [],
        [
            {
                id: "h1",
                name: "Gold",
                headType: "PARENT",
                parentId: null,
                groupType: "ASSET",
                ledgerId: "gold",
                categories: [{ id: "c1", name: "Bullion" }]
            },
            {
                id: "h2",
                name: "Ornaments",
                headType: "SUBHEAD",
                parentId: "h1",
                groupType: null,
                ledgerId: "orn",
                categories: []
            }
        ],
        new Map([
            ["h1", [{ categoryId: "c1", name: "Bullion", debit: 60, credit: 0 }]]
        ])
    );

    assert.equal(roots.length, 1);
    assert.equal(roots[0].name, "Current Assets");
    const gold = roots[0].children.find((node: any) => node.name === "Gold");
    assert.equal(gold.rowType, "accountingHeader");
    const names = gold.children.map((node: any) => node.name);
    assert.deepEqual(names, ["Gold", "Bullion", "Ornaments"]);
    const remainder = gold.children.find((node: any) => node.id === "ledger:gold");
    const bullion = gold.children.find((node: any) => node.name === "Bullion");
    const ornaments = gold.children.find((node: any) => node.name === "Ornaments");
    assert.equal(remainder.periodDebit, 40);
    assert.equal(bullion.periodDebit, 60);
    assert.equal(ornaments.rowType, "accountingHeader");
    assert.equal(ornaments.children[0].name, "Ornaments");
    assert.equal(ornaments.children[0].periodDebit, 40);
});

test("adds a liability chart ledger that was missing from the visible tree", () => {
    const roots = [
        {
            id: "group:cl",
            name: "Current Liabilities",
            rowType: "accountingHeader",
            children: []
        }
    ];

    nestJournalChart(
        roots,
        [
            {
                ledgerId: "loan",
                account: "Partner Loan",
                ledgerCode: "PARTNER-LOAN",
                openingDebit: 0,
                openingCredit: 0,
                periodDebit: 0,
                periodCredit: 200,
                closingDebit: 0,
                closingCredit: 200,
                closingSigned: -200
            }
        ],
        [
            {
                id: "h-loan",
                name: "Partner Loan",
                headType: "PARENT",
                parentId: null,
                groupType: "LIABILITY",
                ledgerId: "loan"
            }
        ]
    );

    const loanGroup = roots[0].children[0];
    assert.equal(loanGroup.name, "Partner Loan");
    assert.equal(loanGroup.rowType, "accountingHeader");
    assert.equal(loanGroup.children[0].ledgerId, "loan");
    assert.equal(loanGroup.children[0].periodCredit, 200);
});
