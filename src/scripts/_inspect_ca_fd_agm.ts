import "dotenv/config";
import { prisma } from "../config/db";

const IDS = [
    "c94e3e15-4f47-44e4-967f-0310a4d0ecbe",
    "a7bca1e9-ad36-4039-8696-fb189ee00993",
    "a26060c3-f661-4cce-b4f8-cef0932cb0f4",
    "8d1b9c6e-ff82-48ce-b240-35c5cbf695fc",
    "1311e92a-d8a2-4b12-bab6-8e582882c173",
    "091b499e-6f4e-4070-ad15-9631bc09368d",
    "8a0aa009-91ff-495c-9714-903218848824",
    "12fc3291-c907-44b2-a144-c7feea9c9e36",
    "0b88b6dc-0efd-4fa1-bc05-1706687279d7",
    "a7334c2f-acce-4907-8a4a-d0fd04eab929",
    "3a0db665-b851-4ed2-a286-27c34a3045b4",
    "867f3ad8-2124-41f2-b2d3-c43431aa0e19"
];

async function main() {
    for (const id of IDS) {
        const ledger = await prisma.ledger.findUnique({
            where: { id },
            select: {
                id: true,
                name: true,
                code: true,
                isActive: true,
                openingDebit: true,
                openingCredit: true,
                group: { select: { name: true, parent: { select: { name: true, parent: { select: { name: true } } } } } },
                journalHeads: { select: { id: true, name: true, isActive: true } }
            }
        });
        if (!ledger) {
            console.log("MISSING", id);
            continue;
        }
        console.log(`\n==== ${ledger.name} ${ledger.id} active=${ledger.isActive} code=${ledger.code}`);
        console.log(`group ${ledger.group.parent?.parent?.name} -> ${ledger.group.parent?.name} -> ${ledger.group.name}`);
        console.log(`opening Dr ${ledger.openingDebit} Cr ${ledger.openingCredit} heads ${ledger.journalHeads.length}`);
        const entries = await prisma.ledgerEntry.findMany({
            where: { ledgerId: id },
            select: {
                entryType: true,
                amount: true,
                voucher: { select: { voucherNo: true, voucherType: true, voucherDate: true, narration: true } }
            },
            orderBy: { voucher: { voucherDate: "asc" } }
        });
        for (const entry of entries) {
            console.log(`  ${entry.voucher.voucherDate.toISOString().slice(0, 10)} ${entry.voucher.voucherType} ${entry.voucher.voucherNo} ${entry.entryType} ${entry.amount} | ${entry.voucher.narration || ""}`);
        }
    }
}

main().catch(err => {
    console.error(err);
    process.exit(1);
}).finally(async () => prisma.$disconnect());
