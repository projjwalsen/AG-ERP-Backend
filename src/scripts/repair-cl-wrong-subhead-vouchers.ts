/**
 * Re-link FY 2025-26 vouchers that were posted to Current Liabilities copies
 * of ledgers that belong under Current Assets.
 *
 * Preview:
 *   npx tsx src/scripts/repair-cl-wrong-subhead-vouchers.ts
 * Apply:
 *   npx tsx src/scripts/repair-cl-wrong-subhead-vouchers.ts --apply
 */
import "dotenv/config";
import { LedgerNature, VoucherType } from "@prisma/client";
import { prisma } from "../config/db";
import { LedgerService } from "../modules/accounting/ledger/ledger.service";

const APPLY = process.argv.includes("--apply");
const FROM = new Date("2025-03-31T18:30:00.000Z");
const TO = new Date("2026-03-31T18:29:59.999Z");
const NEXT_OPENING = new Date("2026-03-31T18:30:00.000Z");

const MOVES: Array<{
    name: string;
    liveId: string;
    twinId: string;
    dropTwinOpeningVoucher?: string;
    openingDebit: number;
    openingCredit: number;
}> = [
    {
        name: "ANGEL TRADING FZE",
        liveId: "51fcc532-5075-4b54-91ba-9cca20596256",
        twinId: "dae01bea-3ecb-4a01-9173-23fd29b538d4",
        dropTwinOpeningVoucher: "OPN-F2-1f70efe9a6",
        openingDebit: 16748362.8,
        openingCredit: 0
    },
    {
        name: "ARKA PETROCHEM FZC",
        liveId: "360ac9df-c913-4ff1-bff0-5c2e7e4c5bc2",
        twinId: "fae50031-70d6-4aa3-9735-ea1bec68c880",
        dropTwinOpeningVoucher: "OPN-F2-ff00aa7bac",
        openingDebit: 52980798.23,
        openingCredit: 0
    },
    {
        name: "SHREE GURU KRIPA ENTERPRISES (CR)",
        liveId: "f9275344-4c92-41fb-b579-d018e37c1a9b",
        twinId: "d56d4123-ce94-4aa7-b2d4-fc5a8701a3fa",
        openingDebit: 0,
        openingCredit: 4883434
    },
    {
        name: "KOTA OIL CORPORATION CRS",
        liveId: "494632fa-2c00-4be9-8e45-bebff77d8565",
        twinId: "0813714f-584c-4de2-863c-4eaf5371e51b",
        openingDebit: 0,
        openingCredit: 0
    },
    {
        name: "MAHADEV OIL INDUSTRIES CR",
        liveId: "7e99423d-fea1-45a9-aa66-45e27ef05ece",
        twinId: "680d09ec-737f-4f67-82f9-68bc13c6f0d2",
        openingDebit: 0,
        openingCredit: 0
    },
    {
        name: "R D R LOGISTIC",
        liveId: "99eb2b44-cb7d-4b4f-988d-484df1415320",
        twinId: "f29502cb-2710-40da-8a61-1445967f787e",
        openingDebit: 0,
        openingCredit: 0
    },
    {
        name: "BHAVESH ENGINEERINGS",
        liveId: "2bbf5f08-dfd7-46b2-ae7b-e9fae6733070",
        twinId: "867f3ad8-2124-41f2-b2d3-c43431aa0e19",
        dropTwinOpeningVoucher: "OPN-F2-a98d088e2a",
        openingDebit: 0,
        openingCredit: 0
    },
    {
        name: "SAYLA ROADLINES",
        liveId: "188e310d-ad90-4acc-946a-234d29e84f20",
        twinId: "f73a66e6-4ce9-4bab-859e-63584f1b93b1",
        dropTwinOpeningVoucher: "OPN-F2-b5efe5fa2a",
        openingDebit: 0,
        openingCredit: 0
    },
    {
        name: "SHIVANI MINI FORGE",
        liveId: "043462a3-4b69-4ed8-b742-c0060596b33f",
        twinId: "adce7ec0-5536-486f-864c-c44ab08c71f4",
        openingDebit: 0,
        openingCredit: 0
    },
    {
        name: "PETROMAX ENERGY - DR",
        liveId: "5de4159e-5508-4504-8fa5-5ec7671508e2",
        twinId: "484ac8b2-d612-4115-9173-d9812da3c65a",
        openingDebit: 0,
        openingCredit: 0
    }
];

const OTHERS_GROUP_ID = "62842bfc-429d-46e9-a10f-16d35d46e17d";
const NESTED_OTHERS = [
    { name: "P G YEVALEKAR", id: "6d0f6b8c-5c2d-4845-afb2-5fbda8e0a314" },
    { name: "MADHAV LOGISTICS", id: "2351b59a-64e6-47df-b6f7-e8f00c610205" },
    { name: "SHIVAM ENTERPRISES", id: "8f593810-222f-40e8-9f6e-17bac87bdf46" },
    { name: "NEW INTERMEDIARY ( BANK OF BARODA )", id: "76549d0f-0178-4e3e-8f97-f7a57bc12b77" }
];
const EMPTY_CL_DUPLICATES = [
    { name: "PREETI CHHABRA", id: "7be06183-187a-483d-adb6-a3e3a9645507" },
    { name: "SANJIVANI PETROCHEM PRIVATE LIMITED - CR", id: "41d1f32c-f53e-47e1-b64e-7ef3d82fda37" }
];

async function fyEntries(ledgerId: string) {
    return prisma.ledgerEntry.findMany({
        where: {
            ledgerId,
            voucher: { voucherDate: { gte: FROM, lte: TO } }
        },
        select: {
            id: true,
            amount: true,
            entryType: true,
            voucher: { select: { voucherNo: true, voucherType: true } }
        }
    });
}

async function closeAfter(ledgerId: string, extra: Array<{ amount: unknown; entryType: string }> = []) {
    const entries = await fyEntries(ledgerId);
    const all = [...entries, ...extra];
    const dr = all.filter(e => e.entryType === "DEBIT").reduce((s, e) => s + Number(e.amount), 0);
    const cr = all.filter(e => e.entryType === "CREDIT").reduce((s, e) => s + Number(e.amount), 0);
    return Math.round((dr - cr) * 100) / 100;
}

async function main() {
    console.log(APPLY ? "Applying wrong-subhead repair" : "Preview only; pass --apply to write");

    for (const move of MOVES) {
        const [live, twin, liveEntries, twinFy] = await Promise.all([
            prisma.ledger.findUnique({ where: { id: move.liveId }, select: { name: true, isActive: true } }),
            prisma.ledger.findUnique({ where: { id: move.twinId }, select: { name: true, isActive: true, nature: true } }),
            fyEntries(move.liveId),
            prisma.ledgerEntry.count({
                where: {
                    ledgerId: move.twinId,
                    voucher: { voucherDate: { gte: FROM, lte: TO }, voucherType: { not: VoucherType.OPENING_BALANCE } }
                }
            })
        ]);
        if (!live || live.name !== move.name) throw new Error(`Live ledger mismatch for ${move.name}`);
        if (!twin || twin.name !== move.name) throw new Error(`Twin ledger mismatch for ${move.name}`);
        if (twinFy > 0) throw new Error(`${move.name} CA twin already has FY vouchers`);

        const dropOpening = move.dropTwinOpeningVoucher
            ? await prisma.voucher.findFirst({
                where: { voucherNo: move.dropTwinOpeningVoucher, voucherType: VoucherType.OPENING_BALANCE },
                select: { id: true, entries: { select: { amount: true, entryType: true, ledgerId: true } } }
            })
            : null;
        if (move.dropTwinOpeningVoucher && !dropOpening) {
            throw new Error(`Missing opening voucher ${move.dropTwinOpeningVoucher}`);
        }

        const projectedClose = await closeAfter(
            move.twinId,
            liveEntries.map(e => ({ amount: e.amount, entryType: e.entryType }))
        ) - (dropOpening
            ? dropOpening.entries
                .filter(e => e.ledgerId === move.twinId)
                .reduce((s, e) => s + (e.entryType === "DEBIT" ? Number(e.amount) : -Number(e.amount)), 0)
            : 0);

        const nextOpening = await prisma.ledgerEntry.findFirst({
            where: {
                ledgerId: move.twinId,
                voucher: { voucherType: VoucherType.OPENING_BALANCE, voucherDate: NEXT_OPENING }
            },
            select: { id: true, amount: true, entryType: true, voucherId: true, voucher: { select: { voucherNo: true } } }
        });

        console.log("RELINK", move.name, {
            liveEntries: liveEntries.length,
            vouchers: liveEntries.map(e => e.voucher.voucherNo),
            dropOpening: move.dropTwinOpeningVoucher || null,
            projectedClose: Math.round(projectedClose * 100) / 100,
            nextOpening: nextOpening ? `${nextOpening.voucher.voucherNo} ${nextOpening.entryType} ${nextOpening.amount}` : null
        });

        if (!APPLY) continue;

        await prisma.$transaction(async tx => {
            await tx.ledgerEntry.updateMany({
                where: { id: { in: liveEntries.map(e => e.id) } },
                data: { ledgerId: move.twinId }
            });
            await tx.journalHead.updateMany({
                where: { ledgerId: move.liveId },
                data: { ledgerId: move.twinId }
            });
            if (dropOpening) {
                await tx.voucher.delete({ where: { id: dropOpening.id } });
            }
            await tx.ledger.update({
                where: { id: move.twinId },
                data: {
                    nature: LedgerNature.DEBIT,
                    openingDebit: move.openingDebit,
                    openingCredit: move.openingCredit,
                    openingBalance: move.openingDebit - move.openingCredit,
                    openingBalanceDate: FROM
                }
            });
            if (nextOpening) {
                const signed = Math.round(projectedClose * 100) / 100;
                await tx.ledgerEntry.update({
                    where: { id: nextOpening.id },
                    data: {
                        amount: Math.abs(signed),
                        entryType: signed >= 0 ? "DEBIT" : "CREDIT"
                    }
                });
            }
            const remaining = await tx.ledgerEntry.count({ where: { ledgerId: move.liveId } });
            if (remaining === 0) {
                await tx.ledger.update({
                    where: { id: move.liveId },
                    data: { isActive: false, openingDebit: 0, openingCredit: 0, openingBalance: 0 }
                });
            }
        });

        await LedgerService.syncCachedBalance(prisma, move.liveId);
        await LedgerService.syncCachedBalance(prisma, move.twinId);
    }

    for (const item of NESTED_OTHERS) {
        const ledger = await prisma.ledger.findUnique({ where: { id: item.id }, select: { name: true, groupId: true } });
        if (!ledger || ledger.name !== item.name) throw new Error(`Nested ledger mismatch for ${item.name}`);
        console.log("NEST OTHERS", item.name, ledger.groupId, "->", OTHERS_GROUP_ID);
        if (APPLY) {
            await prisma.ledger.update({ where: { id: item.id }, data: { groupId: OTHERS_GROUP_ID } });
        }
    }

    for (const item of EMPTY_CL_DUPLICATES) {
        const [ledger, entries] = await Promise.all([
            prisma.ledger.findUnique({ where: { id: item.id }, select: { name: true } }),
            prisma.ledgerEntry.count({ where: { ledgerId: item.id } })
        ]);
        if (!ledger || ledger.name !== item.name) throw new Error(`Empty duplicate mismatch for ${item.name}`);
        if (entries > 0) {
            console.log("KEEP NONEMPTY CL DUPLICATE", item.name, entries);
            continue;
        }
        console.log("DEACTIVATE EMPTY CL DUPLICATE", item.name);
        if (APPLY) {
            await prisma.ledger.update({ where: { id: item.id }, data: { isActive: false } });
        }
    }
}

main().catch(err => {
    console.error(err);
    process.exit(1);
}).finally(async () => prisma.$disconnect());
