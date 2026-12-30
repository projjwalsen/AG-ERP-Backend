import "dotenv/config";
import { prisma } from "../config/db";
import { ReportingService } from "../modules/reports/reporting.service";

const BRANCH_ID = "47fdc8aa-83ba-46f9-93ec-4517e0eb13bb";
const ACTOR_ID = "c7feaec8-d19f-480b-8bf3-036745415849";

function walk(node: any, path: string, rows: any[]) {
    const name = String(node.name || node.account || "");
    const next = path ? `${path} -> ${name}` : name;
    rows.push({
        path: next,
        od: Number(node.openingDebit || 0),
        oc: Number(node.openingCredit || 0),
        cd: Number(node.closingDebit || 0),
        cc: Number(node.closingCredit || 0),
        ledgerId: node.ledgerId || null
    });
    for (const child of node.children || []) walk(child, next, rows);
}

async function main() {
    const actor = await prisma.user.findUnique({ where: { id: ACTOR_ID } });
    const report: any = await ReportingService.getTrialBalanceReport(actor, {
        branchId: BRANCH_ID,
        startDate: "2025-04-01",
        endDate: "2026-03-31",
        includeZero: true
    });
    const rows: any[] = [];
    for (const node of report.tree || []) walk(node, "", rows);
    for (const row of rows) {
        if (
            row.path.startsWith("Current Assets -> Bank Accounts") ||
            row.path === "Current Assets" ||
            row.path.startsWith("Current Assets -> Loans & Advances (Asset) -> Advance to S. Creditors") ||
            row.path.includes("AGM ENERGY")
        ) {
            if (row.od || row.oc || row.cd || row.cc || row.path.split(" -> ").length <= 4) {
                console.log(`${row.path} | ${row.od} ${row.oc} ${row.cd} ${row.cc} ${row.ledgerId || ""}`);
            }
        }
    }

    const dates = await prisma.ledger.findMany({
        where: {
            name: { in: [
                "FD WITH BOM 60481155324",
                "FD WITH BOM 60522865556",
                "FD WITH YES BANK 024840600029570"
            ] }
        },
        select: { id: true, name: true, openingBalanceDate: true, openingDebit: true, openingCredit: true, isActive: true }
    });
    console.log("\nOPENING DATES");
    for (const row of dates) console.log(row);
}

main().catch(err => {
    console.error(err);
    process.exit(1);
}).finally(async () => prisma.$disconnect());
