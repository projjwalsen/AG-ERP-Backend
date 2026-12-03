import { prisma } from "../src/config/db";
import { LedgerService } from "../src/modules/accounting/ledger/ledger.service";

async function show(label: string, ledgerId: string, startDate: string, endDate: string) {
    const actor: any = { id: "verify-readonly", branchAccessType: "ALL" };
    const stmt: any = await LedgerService.getLedgerStatement(actor, ledgerId, { startDate, endDate, page: 1, limit: 1000 });
    console.log(`\n=== ${label} ${startDate}..${endDate} ===`);
    console.log(` summary opening=${stmt.summary.openingBalance}${stmt.summary.openingBalanceType} totalDr=${stmt.summary.totalDebit} totalCr=${stmt.summary.totalCredit} closing=${stmt.summary.closingBalance}${stmt.summary.closingBalanceType} entries=${stmt.entries.length}`);
    for (const e of stmt.entries.slice(0, 4)) console.log(`  ${new Date(e.date).toISOString().slice(0, 10)} vno=${e.voucherNo} type=${e.voucherType} dr=${e.debit} cr=${e.credit} ${String(e.narration || "").slice(0, 35)}`);
}

async function main() {
    const raj = await prisma.ledger.findFirst({ where: { code: "JRNIMP-108a20d65da52cbef9be489e" }, select: { id: true } });
    const interest = await prisma.ledger.findFirst({ where: { code: "JRNIMP-27b7d42f2ed92ee0c7a2c657" }, select: { id: true } });
    if (raj) await show("RAJASTHAN (no OPN voucher)", raj.id, "2026-04-01", "2027-03-31");
    if (interest) await show("INTEREST FD BOM (no OPN voucher)", interest.id, "2026-04-01", "2026-12-31");

    // find a ledger that DOES have a prior OPENING_BALANCE voucher and verify row is kept
    const opn = await prisma.ledgerEntry.findFirst({
        where: { voucher: { voucherType: "OPENING_BALANCE", voucherDate: { lt: new Date("2026-04-01T00:00:00Z") } } },
        select: { ledgerId: true, ledger: { select: { name: true, code: true } } }
    });
    console.log(`\nledger with prior OPN voucher: ${opn?.ledger.name} (${opn?.ledger.code})`);
    if (opn) await show("WITH prior OPN voucher", opn.ledgerId, "2026-04-01", "2027-03-31");
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); });
