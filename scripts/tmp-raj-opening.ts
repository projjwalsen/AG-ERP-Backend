import { prisma } from "../src/config/db";

async function main() {
    const ledgers = await prisma.ledger.findMany({
        where: { name: { equals: "A G ASHTAVINAYAKA PETROCHEM PVT LTD-RAJASTHAN", mode: "insensitive" } },
        include: { group: true, branch: true }
    });
    console.log(`ledgers=${ledgers.length}`);
    for (const l of ledgers) {
        console.log(`\nLEDGER ${l.id} code=${l.code} nature=${l.nature} masterOpening=${l.openingBalance} group=${l.group?.name} branch=${l.branch?.name}`);
        const entries = await prisma.ledgerEntry.findMany({ where: { ledgerId: l.id }, include: { voucher: true }, orderBy: { voucher: { voucherDate: "asc" } } });
        const before = entries.filter(e => e.voucher.voucherDate < new Date("2026-04-01T00:00:00Z"));
        const opn = entries.filter(e => e.voucher.voucherType === "OPENING_BALANCE");
        console.log(` total entries=${entries.length} before 2026-04-01=${before.length} OPENING_BALANCE entries=${opn.length}`);
        const sum = (arr: typeof entries, t: string) => arr.filter(e => e.entryType === t).reduce((s, e) => s + Number(e.amount), 0);
        console.log(` prior debit=${sum(before, "DEBIT")} prior credit=${sum(before, "CREDIT")} net=${sum(before, "DEBIT") - sum(before, "CREDIT")}`);
        for (const e of before.slice(0, 8)) console.log(`  prior ${e.voucher.voucherDate.toISOString()} ${e.voucher.voucherNo} ${e.voucher.voucherType} ${e.entryType} ${e.amount}`);
        for (const e of opn) console.log(`  OPN ${e.voucher.voucherDate.toISOString()} ${e.voucher.voucherNo} ${e.entryType} ${e.amount}`);
    }
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); });
