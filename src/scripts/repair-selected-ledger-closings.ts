/**
 * Fix FY 2025-26 closings for selected nested Current Liabilities ledgers
 * using only C:\Users\RAZONOVA\Downloads\selectedledgers.xlsx.
 *
 * Preview:
 *   npx tsx src/scripts/repair-selected-ledger-closings.ts
 * Apply:
 *   npx tsx src/scripts/repair-selected-ledger-closings.ts --apply
 */
import "dotenv/config";
import {
    EntryType,
    JournalDirection,
    JournalStatus,
    PaymentMode,
    VoucherType
} from "@prisma/client";
import { prisma } from "../config/db";
import { LedgerService } from "../modules/accounting/ledger/ledger.service";

const APPLY = process.argv.includes("--apply");
const BRANCH_ID = "47fdc8aa-83ba-46f9-93ec-4517e0eb13bb";
const ACTOR_ID = "c7feaec8-d19f-480b-8bf3-036745415849";
const FROM = new Date("2025-03-31T18:30:00.000Z");
const TO = new Date("2026-03-31T18:29:59.999Z");

const LEDGER = {
    incomeTax: "1129d44b-7561-442b-914f-1a5bdfaaa856",
    gratuity: "cee56c6a-b9c4-4156-aa31-f5dac7ccb87d",
    intermediary: "76549d0f-0178-4e3e-8f97-f7a57bc12b77",
    cgst: "8ecdd1a6-0718-4591-9937-c67cc47d6b07",
    sgst: "b69a056e-ce6f-45d1-b93e-7904f109662c",
    igst: "d2be997d-96e5-417a-9b58-097be4caa3f6",
    aadvik: "0fd2d19c-a21e-4b3a-9548-a00b21d524ba",
    audit: "c8c01f09-e57d-4ea5-a404-346bbeafd786",
    freight: "85a5511e-fa3f-40d7-984f-7e6af8c4dd5e",
    salary: "8ea5c0d7-7d08-4af9-8b09-a26bf8597a99",
    mohit: "de11713e-5831-4eba-a316-0fc1f8564967",
    preet: "c219a777-62c4-414b-94a5-a147412ad55c",
    cctv: "cbdac59d-3cde-43fb-9501-395104d246de",
    csr: "9ead751d-643f-46a7-894a-58e0bee6cb69",
    automjet: "aaf6eebb-7a22-4f81-85c6-da97ff02d1a5",
    rajesh: "6c8d3d87-0e41-4712-ba39-c63a0da8cc0c",
    byti: "de80db41-0d6c-47bb-99e3-b81515da4d9d",
    openfin: "5df4054b-4adf-4563-8e00-080c9ae42a54"
} as const;

type Side = "DEBIT" | "CREDIT";

const money = (value: unknown) => Math.round(Number(value || 0) * 100) / 100;

async function ensureHead(ledgerId: string, ledgerName: string) {
    const existing = await prisma.journalHead.findFirst({
        where: { ledgerId },
        select: { id: true }
    });
    if (existing) return existing.id;
    const created = await prisma.journalHead.create({
        data: { name: ledgerName, ledgerId, isActive: true },
        select: { id: true }
    });
    return created.id;
}

async function findFyEntry(ledgerId: string, voucherNo: string, side?: Side, amount?: number, narrationHint?: string) {
    return prisma.ledgerEntry.findFirst({
        where: {
            ledgerId,
            ...(side ? { entryType: side } : {}),
            ...(amount !== undefined ? { amount } : {}),
            voucher: {
                voucherNo,
                voucherDate: { gte: FROM, lte: TO },
                ...(narrationHint ? { narration: { contains: narrationHint } } : {})
            }
        },
        select: {
            id: true,
            amount: true,
            entryType: true,
            voucherId: true,
            voucher: { select: { id: true, voucherDate: true, voucherType: true, narration: true, sourceId: true } }
        }
    });
}

async function siblingDate(voucherNo: string, narrationHint?: string) {
    const voucher = await prisma.voucher.findFirst({
        where: {
            voucherNo,
            voucherDate: { gte: FROM, lte: TO },
            ...(narrationHint ? { narration: { contains: narrationHint } } : {})
        },
        select: { voucherDate: true, voucherType: true, narration: true },
        orderBy: { voucherDate: "asc" }
    });
    if (!voucher) throw new Error(`No FY sibling voucher ${voucherNo}`);
    return voucher;
}

async function updateEntryAmount(entryId: string, amount: number) {
    const entry = await prisma.ledgerEntry.findUnique({
        where: { id: entryId },
        select: { id: true, voucherId: true, entryType: true, ledgerId: true }
    });
    if (!entry) throw new Error(`Missing entry ${entryId}`);
    await prisma.ledgerEntry.update({ where: { id: entryId }, data: { amount } });
    await prisma.voucher.update({
        where: { id: entry.voucherId },
        data: entry.entryType === EntryType.DEBIT ? { totalDebit: amount } : { totalCredit: amount }
    });
    await prisma.journal.updateMany({
        where: { voucherId: entry.voucherId },
        data: { amount }
    });
    return entry.ledgerId;
}

async function createLine(opts: {
    ledgerId: string;
    ledgerName: string;
    voucherNo: string;
    date: Date;
    side: Side;
    amount: number;
    narration: string;
    allowAdditional?: boolean;
}) {
    const existingSame = await prisma.ledgerEntry.findFirst({
        where: {
            ledgerId: opts.ledgerId,
            entryType: opts.side,
            voucher: { voucherNo: opts.voucherNo, voucherDate: { gte: FROM, lte: TO } }
        },
        select: { amount: true, voucherId: true }
    }).then(async () => {
        const rows = await prisma.ledgerEntry.findMany({
            where: {
                ledgerId: opts.ledgerId,
                entryType: opts.side,
                voucher: { voucherNo: opts.voucherNo, voucherDate: { gte: FROM, lte: TO } }
            },
            select: { amount: true, voucherId: true }
        });
        return rows.find(row => Math.abs(money(row.amount) - opts.amount) < 0.001) || null;
    });
    if (existingSame) return { action: "exists", voucherId: existingSame.voucherId };
    const existing = await findFyEntry(opts.ledgerId, opts.voucherNo, opts.side);
    if (existing && !opts.allowAdditional) throw new Error(`${opts.ledgerName} ${opts.voucherNo} already has ${existing.amount}`);
    if (!APPLY) return { action: "create", voucherId: null };

    const headId = await ensureHead(opts.ledgerId, opts.ledgerName);
    const importKey = `CLSELFIX:${opts.voucherNo}:${opts.ledgerId}:${opts.side}:${opts.amount}`;
    const journal = await prisma.journal.create({
        data: {
            branchId: BRANCH_ID,
            journalHeadId: headId,
            importKey,
            voucherNo: opts.voucherNo,
            amount: opts.amount,
            direction: opts.side === "CREDIT" ? JournalDirection.INWARD : JournalDirection.OUTWARD,
            paymentMode: PaymentMode.OFFLINE,
            remarks: opts.narration,
            journalDate: opts.date,
            status: JournalStatus.APPROVED,
            createdById: ACTOR_ID,
            approvedById: ACTOR_ID,
            approvedAt: new Date()
        }
    });
    const voucher = await prisma.voucher.create({
        data: {
            voucherNo: opts.voucherNo,
            voucherType: VoucherType.JOURNAL,
            sourceId: journal.id,
            branchId: BRANCH_ID,
            narration: opts.narration,
            voucherDate: opts.date,
            totalDebit: opts.side === "DEBIT" ? opts.amount : 0,
            totalCredit: opts.side === "CREDIT" ? opts.amount : 0,
            entries: {
                create: {
                    ledgerId: opts.ledgerId,
                    branchId: BRANCH_ID,
                    entryType: opts.side === "DEBIT" ? EntryType.DEBIT : EntryType.CREDIT,
                    amount: opts.amount,
                    narration: opts.narration
                }
            }
        }
    });
    await prisma.journal.update({ where: { id: journal.id }, data: { voucherId: voucher.id } });
    return { action: "create", voucherId: voucher.id };
}

async function deleteVoucher(voucherId: string) {
    const voucher = await prisma.voucher.findUnique({
        where: { id: voucherId },
        select: {
            id: true,
            entries: { select: { ledgerId: true } },
            journals: { select: { id: true } },
            transaction: { select: { id: true } },
            debitCreditNotes: { select: { id: true } },
            manufactures: { select: { id: true } }
        }
    });
    if (!voucher) return [] as string[];
    if (voucher.transaction.length || voucher.debitCreditNotes.length || voucher.manufactures.length) {
        throw new Error(`Voucher ${voucherId} has operational links`);
    }
    const ledgerIds = [...new Set(voucher.entries.map(entry => entry.ledgerId))];
    if (!APPLY) return ledgerIds;
    await prisma.ledgerEntry.deleteMany({ where: { voucherId } });
    if (voucher.journals.length) {
        await prisma.journal.updateMany({
            where: { id: { in: voucher.journals.map(journal => journal.id) } },
            data: { voucherId: null }
        });
        await prisma.journal.deleteMany({
            where: { id: { in: voucher.journals.map(journal => journal.id) } }
        });
    }
    await prisma.voucher.delete({ where: { id: voucherId } });
    return ledgerIds;
}

async function main() {
    const log: string[] = [];
    const touched = new Set<string>(Object.values(LEDGER));

    const updates: Array<{ label: string; ledgerId: string; voucherNo: string; side: Side; from: number; to: number }> = [
        { label: "IGST 5382 credit", ledgerId: LEDGER.igst, voucherNo: "5382", side: "CREDIT", from: 158994, to: 5379 },
        { label: "CSR 6147 credit", ledgerId: LEDGER.csr, voucherNo: "6147", side: "CREDIT", from: 1354733, to: 1357960 },
        { label: "Rajesh 1791 credit", ledgerId: LEDGER.rajesh, voucherNo: "1791", side: "CREDIT", from: 4599, to: 3907 },
        { label: "Salary journal 10", ledgerId: LEDGER.salary, voucherNo: "10", side: "CREDIT", from: 1345244, to: 1320444 },
        { label: "Salary journal 14", ledgerId: LEDGER.salary, voucherNo: "14", side: "CREDIT", from: 1545613, to: 1500813 },
        { label: "Salary journal 23", ledgerId: LEDGER.salary, voucherNo: "23", side: "CREDIT", from: 1584994, to: 1540194 },
        { label: "Salary journal 30", ledgerId: LEDGER.salary, voucherNo: "30", side: "CREDIT", from: 1751043, to: 1706243 },
        { label: "Salary journal 36", ledgerId: LEDGER.salary, voucherNo: "36", side: "CREDIT", from: 1678041, to: 1633241 }
    ];

    for (const row of updates) {
        const hint = row.ledgerId === LEDGER.salary ? "HEAD OFFICE SALARY PAYABLE" : undefined;
        const entry = await findFyEntry(row.ledgerId, row.voucherNo, row.side, row.from, hint)
            || await findFyEntry(row.ledgerId, row.voucherNo, row.side, row.to, hint);
        if (!entry) throw new Error(`Missing ${row.label}`);
        const current = money(entry.amount);
        if (Math.abs(current - row.to) < 0.001) {
            log.push(`UNCHANGED ${row.label}`);
            continue;
        }
        if (Math.abs(current - row.from) >= 0.001) {
            throw new Error(`${row.label} expected ${row.from} found ${current}`);
        }
        log.push(`UPDATE ${row.label} ${row.from} -> ${row.to}`);
        if (APPLY) await updateEntryAmount(entry.id, row.to);
    }

    const creates: Array<{ ledgerId: string; ledgerName: string; voucherNo: string; side: Side; amount: number; hint?: string; narration: string; date?: Date; allowAdditional?: boolean }> = [
        { ledgerId: LEDGER.incomeTax, ledgerName: "Provision for Income Tax A.Y. 25-26", voucherNo: "7474", side: "DEBIT", amount: 2466971.59, hint: "TDS & TCS", narration: "BEING ADVANCE TAX & TDS & TCS INPU CLAIMED", allowAdditional: true },
        { ledgerId: LEDGER.incomeTax, ledgerName: "Provision for Income Tax A.Y. 25-26", voucherNo: "7476", side: "DEBIT", amount: 154902.22, hint: "TDS INPUT KARNATAKA", narration: "TDS INPUT KARNATAKA FY 2024-25" },
        { ledgerId: LEDGER.incomeTax, ledgerName: "Provision for Income Tax A.Y. 25-26", voucherNo: "7478", side: "CREDIT", amount: 5462854.81, hint: "SHORT PROVISION", narration: "BEING SHORT PROVISION MADE IN FY 2024-25 AY 2025-26 NOW EXPENSE OUT" },
        { ledgerId: LEDGER.gratuity, ledgerName: "Provision for Gratuity", voucherNo: "7325", side: "CREDIT", amount: 1182300, hint: "GRATUITY", narration: "BEING PROVISION FOR GRATUITY" },
        { ledgerId: LEDGER.audit, ledgerName: "Audit Fees Payable", voucherNo: "7392", side: "CREDIT", amount: 30000, hint: "AUDIT FEE", narration: "BEING AUDIT FEE PAYABLE FOR F.Y 2025-26" },
        { ledgerId: LEDGER.intermediary, ledgerName: "NEW INTERMEDIARY ( BANK OF BARODA )", voucherNo: "7358", side: "CREDIT", amount: 900000, hint: "STAMP DUTY", narration: "BEING STAMP DUTY PAID FOR BANK OF BARODA REFUNDABLE" },
        { ledgerId: LEDGER.cgst, ledgerName: "CGST CASH LEDGER", voucherNo: "7389", side: "CREDIT", amount: 1515, hint: "DC2706250008610", narration: "BEING AMOUNT PAID AS PER NOTICE OF DISCREPENCY ISSUED FOR AUDIT PERIOD APR 2022 TO MAR 2023" },
        { ledgerId: LEDGER.sgst, ledgerName: "SGST CASH LEDGER", voucherNo: "7389", side: "CREDIT", amount: 52247, hint: "DC2706250008610", narration: "BEING AMOUNT PAID AS PER NOTICE OF DISCREPENCY ISSUED FOR AUDIT PERIOD APR 2022 TO MAR 2023" },
        { ledgerId: LEDGER.igst, ledgerName: "IGST CASH LEDGER", voucherNo: "7388", side: "CREDIT", amount: 55040, hint: "AD270326091129V", narration: "BEING AMOUNT PAID AS PER NOTICE OF DISCREPENCY ISSUED FOR AUDIT PERIOD APR 2023 TO MAR 2024" },
        { ledgerId: LEDGER.aadvik, ledgerName: "AADVIK ENTERPRISES", voucherNo: "7355", side: "DEBIT", amount: 50999, narration: "AADVIK ENTERPRISES 7355" },
        { ledgerId: LEDGER.freight, ledgerName: "S R FREIGHT CARRIER", voucherNo: "7344", side: "DEBIT", amount: 27819, narration: "S R FREIGHT CARRIER 7344" },
        { ledgerId: LEDGER.mohit, ledgerName: "MOHIT TRANSPORT", voucherNo: "7341", side: "DEBIT", amount: 17500, narration: "MOHIT TRANSPORT 7341" },
        { ledgerId: LEDGER.cctv, ledgerName: "SIDDHIVINAYAK CCTV SERVICES", voucherNo: "7343", side: "DEBIT", amount: 3535, narration: "SIDDHIVINAYAK CCTV SERVICES 7343" },
        { ledgerId: LEDGER.openfin, ledgerName: "OPEN FINANCIAL TECHNOLOGIES PRIVATE LIMITED", voucherNo: "7342", side: "DEBIT", amount: 171.2, narration: "OPEN FINANCIAL TECHNOLOGIES 7342" },
        { ledgerId: LEDGER.automjet, ledgerName: "Automjet Automobiles Private Limited", voucherNo: "7192", side: "CREDIT", amount: 926.26, hint: "Written Off", narration: "Written Off" },
        { ledgerId: LEDGER.byti, ledgerName: "BYTI HOLIDAYS LLP", voucherNo: "7193", side: "CREDIT", amount: 349, hint: "Written Off", narration: "Written Off" },
        { ledgerId: LEDGER.cgst, ledgerName: "CGST CASH LEDGER", voucherNo: "7391", side: "DEBIT", amount: 72952, narration: "BEING BALANCE TRANSFER", date: new Date("2025-07-31T18:30:00.000Z") },
        { ledgerId: LEDGER.sgst, ledgerName: "SGST CASH LEDGER", voucherNo: "7391", side: "DEBIT", amount: 72876, narration: "BEING BALANCE TRANSFER", date: new Date("2025-07-31T18:30:00.000Z") },
        { ledgerId: LEDGER.igst, ledgerName: "IGST CASH LEDGER", voucherNo: "7391", side: "CREDIT", amount: 145828, narration: "BEING BALANCE TRANSFER", date: new Date("2025-07-31T18:30:00.000Z") }
    ];

    for (const row of creates) {
        const sibling = row.date ? { voucherDate: row.date } : await siblingDate(row.voucherNo, row.hint);
        const result = await createLine({
            ledgerId: row.ledgerId,
            ledgerName: row.ledgerName,
            voucherNo: row.voucherNo,
            date: sibling.voucherDate,
            side: row.side,
            amount: row.amount,
            narration: row.narration,
            allowAdditional: row.allowAdditional
        });
        log.push(`${result.action.toUpperCase()} ${row.ledgerName} ${row.voucherNo} ${row.side} ${row.amount}`);
    }

    const deleteVoucherIds = [
        "be0a7b35-33b7-4edb-9918-ca540e8c940d", // PREET 5837 extra credit
        "6524c81b-d7e0-4848-89f4-c22a4f2b0526", // Salary 26 debit 44800
        "e3a5ba10-fb70-492a-823e-628cb78b9f84", // Advance Salary 26 credit 44800
        "cbababc0-4f4a-4858-9f32-561be2448459", // Salary 33 debit 44800
        "4701a509-4294-4f2a-be34-394a36821685", // Advance Salary 33 credit 44800
        "52e71046-6b13-4008-9470-da23c4e4f856", // Salary payment 14 24800
        "cc1b9458-24aa-49bc-9a59-f48548ed5b66", // Salary payment 88 24800
        "1cb7fba7-793a-4b45-8888-f2ad3ef967bc", // Salary payment 151 44800
        "fe55a9ad-b91f-4997-8df2-c7f74ab732ed"  // Salary payment 334 44800
    ];

    for (const voucherId of deleteVoucherIds) {
        const voucher = await prisma.voucher.findUnique({
            where: { id: voucherId },
            select: { voucherNo: true, narration: true, entries: { select: { ledgerId: true, ledger: { select: { name: true } }, amount: true, entryType: true } } }
        });
        if (!voucher) {
            log.push(`ALREADY GONE ${voucherId}`);
            continue;
        }
        log.push(`DELETE ${voucher.voucherNo} ${voucher.entries.map(e => `${e.entryType} ${Number(e.amount)} ${e.ledger.name}`).join(" | ")}`);
        const ids = await deleteVoucher(voucherId);
        ids.forEach(id => touched.add(id));
    }

    if (APPLY) {
        for (const ledgerId of touched) {
            await LedgerService.syncCachedBalance(prisma, ledgerId);
        }
    }

    console.log(JSON.stringify({ apply: APPLY, steps: log, touched: [...touched] }, null, 2));
}

main().catch(err => {
    console.error(err);
    process.exit(1);
}).finally(async () => prisma.$disconnect());
