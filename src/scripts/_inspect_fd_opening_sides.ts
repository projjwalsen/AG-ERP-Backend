import "dotenv/config";
import { prisma } from "../config/db";

const NOS = [
    "OPN-2627-3b2fa26617e2",
    "OPN-2627-3060141b6d42",
    "OPN-2627-eee84a08f8fb",
    "OPN-CA25-685657FC",
    "OPN-CA25-24DC6EBF",
    "OPN-BSD-1a33d873"
];

async function main() {
    const ledgers = await prisma.ledger.findMany({
        where: {
            id: {
                in: [
                    "c94e3e15-4f47-44e4-967f-0310a4d0ecbe",
                    "a7bca1e9-ad36-4039-8696-fb189ee00993",
                    "a26060c3-f661-4cce-b4f8-cef0932cb0f4",
                    "8d1b9c6e-ff82-48ce-b240-35c5cbf695fc",
                    "091b499e-6f4e-4070-ad15-9631bc09368d",
                    "8a0aa009-91ff-495c-9714-903218848824"
                ]
            }
        },
        select: { id: true, name: true, nature: true, category: true, openingDebit: true, openingCredit: true, openingBalance: true }
    });
    console.log("LEDGERS");
    for (const row of ledgers) console.log(row);

    const vouchers = await prisma.voucher.findMany({
        where: { voucherNo: { in: NOS } },
        select: {
            voucherNo: true,
            voucherDate: true,
            voucherType: true,
            totalDebit: true,
            totalCredit: true,
            entries: {
                select: {
                    entryType: true,
                    amount: true,
                    ledger: { select: { id: true, name: true, nature: true, group: { select: { name: true } } } }
                }
            }
        }
    });
    for (const voucher of vouchers) {
        console.log(`\n${voucher.voucherNo} ${voucher.voucherDate.toISOString()} ${voucher.voucherType} Dr ${voucher.totalDebit} Cr ${voucher.totalCredit}`);
        for (const entry of voucher.entries) {
            console.log(`  ${entry.entryType} ${entry.amount} ${entry.ledger.name} nature=${entry.ledger.nature} group=${entry.ledger.group.name} ${entry.ledger.id}`);
        }
    }
}

main().catch(err => {
    console.error(err);
    process.exit(1);
}).finally(async () => prisma.$disconnect());
