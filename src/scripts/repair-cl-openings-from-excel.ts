/**
 * Rebuild Current Liabilities opening vouchers from the two Excel opening files.
 *
 * Preview:
 *   npx tsx src/scripts/repair-cl-openings-from-excel.ts
 * Apply:
 *   npx tsx src/scripts/repair-cl-openings-from-excel.ts --apply
 */
import "dotenv/config";
import { createHash } from "crypto";
import * as XLSX from "xlsx";
import {
    EntryType,
    JournalDirection,
    JournalStatus,
    LedgerNature,
    LedgerType,
    PaymentMode,
    VoucherType
} from "@prisma/client";
import { prisma } from "../config/db";
import { LedgerService } from "../modules/accounting/ledger/ledger.service";

const APPLY = process.argv.includes("--apply");
const BRANCH_ID = "47fdc8aa-83ba-46f9-93ec-4517e0eb13bb";
const ACTOR_ID = "c7feaec8-d19f-480b-8bf3-036745415849";

const YEARS = [
    {
        label: "FY25-26",
        file: "C:\\Users\\RAZONOVA\\Downloads\\Openingbalance25-26.xlsx",
        date: new Date("2025-03-31T18:30:00.000Z"),
        windowFrom: new Date("2025-03-31T18:30:00.000Z"),
        windowTo: new Date("2025-04-01T00:00:00.000Z")
    },
    {
        label: "FY26-27",
        file: "C:\\Users\\RAZONOVA\\Downloads\\OPENING BALANCE 25-26 LEDGERS.xls",
        date: new Date("2026-03-31T18:30:00.000Z"),
        windowFrom: new Date("2026-03-31T18:30:00.000Z"),
        windowTo: new Date("2026-03-31T18:30:00.000Z")
    }
] as const;

type ObRow = {
    name: string;
    sub: string;
    sub2: string;
    od: number;
    oc: number;
};

const money = (value: unknown) => Math.round(Number(value || 0) * 100) / 100;
const norm = (value: unknown) =>
    String(value || "")
        .replace(/_x000D_/gi, " ")
        .replace(/\r?\n/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .toUpperCase();

function loadClRows(file: string): ObRow[] {
    const workbook = XLSX.readFile(file);
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
        workbook.Sheets[workbook.SheetNames[0]],
        { defval: "" }
    );
    return rows
        .filter(row => String(row["Journal Group"] || "").trim().toLowerCase() === "current liabilities")
        .map(row => ({
            name: String(row["Ledger / Account Name"] || "").replace(/_x000D_/gi, " ").replace(/\s+/g, " ").trim(),
            sub: String(row["Sub Group"] || "").trim() || "Current Liabilities",
            sub2: String(row["Sub Group 2"] || "").trim(),
            od: money(row["Opening Debit Amount"]),
            oc: money(row["Opening Credit Amount"])
        }))
        .filter(row => row.name);
}

async function clTree() {
    const groups = await prisma.ledgerGroup.findMany({
        select: { id: true, name: true, parentId: true }
    });
    const byId = new Map(groups.map(group => [group.id, group]));
    const pathOf = (id: string | null) => {
        const parts: string[] = [];
        let current = id;
        const seen = new Set<string>();
        while (current && !seen.has(current)) {
            seen.add(current);
            const group = byId.get(current);
            if (!group) break;
            parts.unshift(group.name);
            current = group.parentId;
        }
        return parts.join(" / ");
    };
    const root = groups.find(group => !group.parentId && group.name === "Current Liabilities");
    if (!root) throw new Error("Current Liabilities root group was not found");
    const ids = new Set([root.id]);
    let growing = true;
    while (growing) {
        growing = false;
        for (const group of groups) {
            if (group.parentId && ids.has(group.parentId) && !ids.has(group.id)) {
                ids.add(group.id);
                growing = true;
            }
        }
    }
    return { groups, pathOf, ids, root };
}

async function openingOnLedger(ledgerId: string, from: Date, to: Date) {
    const entries = await prisma.ledgerEntry.findMany({
        where: {
            ledgerId,
            voucher: {
                voucherType: VoucherType.OPENING_BALANCE,
                voucherDate: { gte: from, lte: to }
            }
        },
        select: {
            id: true,
            voucherId: true,
            entryType: true,
            amount: true
        }
    });
    let od = 0;
    let oc = 0;
    for (const entry of entries) {
        if (entry.entryType === EntryType.DEBIT) od += Number(entry.amount || 0);
        else oc += Number(entry.amount || 0);
    }
    return { entries, od: money(od), oc: money(oc) };
}

async function deleteOpeningVoucher(voucherId: string) {
    const journals = await prisma.journal.findMany({
        where: { voucherId },
        select: { id: true }
    });
    await prisma.ledgerEntry.deleteMany({ where: { voucherId } });
    if (journals.length) {
        await prisma.journal.updateMany({
            where: { id: { in: journals.map(journal => journal.id) } },
            data: { voucherId: null }
        });
        await prisma.journal.deleteMany({
            where: { id: { in: journals.map(journal => journal.id) } }
        });
    }
    await prisma.voucher.delete({ where: { id: voucherId } });
}

async function ensureHead(ledgerId: string, ledgerName: string) {
    const existing = await prisma.journalHead.findFirst({
        where: { ledgerId },
        select: { id: true }
    });
    if (existing) return existing.id;
    const created = await prisma.journalHead.create({
        data: {
            name: ledgerName,
            ledgerId,
            isActive: true
        },
        select: { id: true }
    });
    return created.id;
}

async function setLedgerOpening(
    ledger: { id: string; name: string },
    year: typeof YEARS[number],
    od: number,
    oc: number
) {
    const current = await openingOnLedger(ledger.id, year.windowFrom, year.windowTo);
    if (Math.abs(current.od - od) < 0.02 && Math.abs(current.oc - oc) < 0.02) {
        return "unchanged" as const;
    }
    if (!APPLY) return current.entries.length ? "update" as const : (od || oc ? "create" as const : "unchanged" as const);

    const voucherIds = [...new Set(current.entries.map(entry => entry.voucherId))];
    if (!(od || oc)) {
        for (const voucherId of voucherIds) await deleteOpeningVoucher(voucherId);
        await LedgerService.syncCachedBalance(prisma, ledger.id);
        return "cleared" as const;
    }

    const amount = od || oc;
    const entryType = od ? EntryType.DEBIT : EntryType.CREDIT;
    const direction = od ? JournalDirection.OUTWARD : JournalDirection.INWARD;
    const remark = `Opening balance repair ${year.label}: ${ledger.name}`;

    if (voucherIds.length === 1 && current.entries.length === 1) {
        const voucherId = voucherIds[0];
        await prisma.ledgerEntry.updateMany({
            where: { voucherId, ledgerId: ledger.id },
            data: { entryType, amount, narration: remark }
        });
        await prisma.voucher.update({
            where: { id: voucherId },
            data: {
                voucherDate: year.date,
                totalDebit: od,
                totalCredit: oc,
                narration: remark
            }
        });
        await prisma.journal.updateMany({
            where: { voucherId },
            data: { amount, direction, journalDate: year.date, remarks: remark }
        });
        await LedgerService.syncCachedBalance(prisma, ledger.id);
        return "update" as const;
    }

    for (const voucherId of voucherIds) await deleteOpeningVoucher(voucherId);

    const headId = await ensureHead(ledger.id, ledger.name);
    const importKey = `OPENING_BALANCE:${BRANCH_ID}:CLFIX:${year.label}:${createHash("sha1").update(ledger.id).digest("hex").slice(0, 20)}`;
    const journal = await prisma.journal.create({
        data: {
            branchId: BRANCH_ID,
            journalHeadId: headId,
            importKey,
            amount,
            direction,
            paymentMode: PaymentMode.OFFLINE,
            remarks: remark,
            journalDate: year.date,
            status: JournalStatus.APPROVED,
            createdById: ACTOR_ID,
            approvedById: ACTOR_ID,
            approvedAt: new Date()
        }
    });
    const voucher = await prisma.voucher.create({
        data: {
            voucherNo: `OPN-CLFIX-${year.label}-${ledger.id.slice(0, 8).toUpperCase()}`,
            voucherType: VoucherType.OPENING_BALANCE,
            sourceId: journal.id,
            branchId: BRANCH_ID,
            narration: remark,
            voucherDate: year.date,
            totalDebit: od,
            totalCredit: oc,
            entries: {
                create: {
                    ledgerId: ledger.id,
                    branchId: BRANCH_ID,
                    entryType,
                    amount,
                    narration: remark
                }
            }
        }
    });
    await prisma.journal.update({
        where: { id: journal.id },
        data: { voucherId: voucher.id }
    });
    await LedgerService.syncCachedBalance(prisma, ledger.id);
    return "create" as const;
}

async function findOrCreateLedger(
    row: ObRow,
    ledgers: Array<{ id: string; name: string; groupId: string }>,
    pathOf: (id: string | null) => string,
    rootId: string,
    groups: Array<{ id: string; name: string; parentId: string | null }>
) {
    const hits = ledgers.filter(ledger => norm(ledger.name) === norm(row.name));
    if (hits.length) return hits;
    if (!APPLY) return [];

    const parentName = row.sub2 || row.sub;
    const parent = groups.find(group =>
        norm(group.name) === norm(parentName) &&
        pathOf(group.id).toUpperCase().startsWith("CURRENT LIABILITIES")
    ) || groups.find(group => group.id === rootId);
    const created = await prisma.ledger.create({
        data: {
            code: `CLFIX-${createHash("sha1").update(`${row.name}|${parent!.id}`).digest("hex").slice(0, 16)}`,
            name: row.name,
            category: LedgerType.JOURNAL,
            nature: row.od ? LedgerNature.DEBIT : LedgerNature.CREDIT,
            groupId: parent!.id,
            branchId: BRANCH_ID,
            isActive: true
        },
        select: { id: true, name: true, groupId: true }
    });
    ledgers.push(created);
    return [created];
}

async function chooseCanonical(
    hits: Array<{ id: string; name: string; groupId: string }>,
    row: ObRow,
    pathOf: (id: string | null) => string,
    year: typeof YEARS[number]
) {
    const scored = [];
    for (const hit of hits) {
        const opening = await openingOnLedger(hit.id, year.windowFrom, year.windowTo);
        const path = pathOf(hit.groupId).toUpperCase();
        const entries = await prisma.ledgerEntry.count({ where: { ledgerId: hit.id } });
        let score = entries;
        if (opening.od || opening.oc) score += 10000;
        if (row.sub2 && path.includes(norm(row.sub2))) score += 500;
        if (row.sub && path.includes(norm(row.sub))) score += 200;
        if (path.endsWith(`/ ${norm(hit.name)}`)) score -= 50;
        scored.push({ hit, score });
    }
    scored.sort((a, b) => b.score - a.score || a.hit.id.localeCompare(b.hit.id));
    return scored[0].hit;
}

async function repairYear(year: typeof YEARS[number]) {
    const excel = loadClRows(year.file);
    const { groups, pathOf, ids, root } = await clTree();
    const ledgers = await prisma.ledger.findMany({
        where: { groupId: { in: [...ids] }, isActive: true },
        select: { id: true, name: true, groupId: true }
    });

    const stats = {
        unchanged: 0,
        update: 0,
        create: 0,
        cleared: 0,
        missing: 0,
        extraCleared: 0
    };
    const touched = new Set<string>();

    for (const row of excel) {
        const hits = await findOrCreateLedger(row, ledgers, pathOf, root.id, groups);
        if (!hits.length) {
            if (row.od || row.oc) {
                stats.missing++;
                console.log("MISSING", year.label, row.name, row.od, row.oc);
            }
            continue;
        }
        const canonical = hits.length === 1
            ? hits[0]
            : await chooseCanonical(hits, row, pathOf, year);
        const result = await setLedgerOpening(canonical, year, row.od, row.oc);
        stats[result] += 1;
        touched.add(canonical.id);

        for (const hit of hits) {
            if (hit.id === canonical.id) continue;
            const extra = await openingOnLedger(hit.id, year.windowFrom, year.windowTo);
            if (extra.od || extra.oc) {
                await setLedgerOpening(hit, year, 0, 0);
                stats.extraCleared += 1;
                touched.add(hit.id);
            }
        }
    }

    const excelNames = new Set(excel.map(row => norm(row.name)));
    for (const ledger of ledgers) {
        if (touched.has(ledger.id)) continue;
        const opening = await openingOnLedger(ledger.id, year.windowFrom, year.windowTo);
        if (!(opening.od || opening.oc)) continue;
        if (excelNames.has(norm(ledger.name))) continue;
        console.log("CLEAR EXTRA", year.label, ledger.name, opening.od, opening.oc);
        await setLedgerOpening(ledger, year, 0, 0);
        stats.extraCleared += 1;
    }

    if (year.label === "FY26-27" && APPLY) {
        const dummy = await prisma.ledger.findMany({
            where: { name: { startsWith: "Tally " }, groupId: { in: [...ids] } },
            select: { id: true, name: true }
        });
        for (const ledger of dummy) {
            await setLedgerOpening(ledger, year, 0, 0);
            await prisma.ledger.update({
                where: { id: ledger.id },
                data: {
                    openingDebit: 0,
                    openingCredit: 0,
                    openingBalance: 0,
                    isActive: false
                }
            });
        }

        for (const row of excel.filter(item => item.od || item.oc)) {
            const hits = ledgers.filter(ledger => norm(ledger.name) === norm(row.name));
            if (!hits.length) continue;
            const canonical = hits.length === 1
                ? hits[0]
                : await chooseCanonical(hits, row, pathOf, year);
            await prisma.ledger.update({
                where: { id: canonical.id },
                data: {
                    openingDebit: row.od,
                    openingCredit: row.oc,
                    openingBalance: row.od - row.oc,
                    openingBalanceDate: year.date
                }
            });
        }
    }

    const after = await prisma.ledgerEntry.findMany({
        where: {
            ledger: { groupId: { in: [...ids] }, isActive: true },
            voucher: {
                voucherType: VoucherType.OPENING_BALANCE,
                voucherDate: { gte: year.windowFrom, lte: year.windowTo }
            }
        },
        select: { entryType: true, amount: true }
    });
    let od = 0;
    let oc = 0;
    for (const entry of after) {
        if (entry.entryType === EntryType.DEBIT) od += Number(entry.amount || 0);
        else oc += Number(entry.amount || 0);
    }
    const excelOd = money(excel.reduce((sum, row) => sum + row.od, 0));
    const excelOc = money(excel.reduce((sum, row) => sum + row.oc, 0));
    console.log(year.label, APPLY ? "APPLIED" : "PREVIEW", stats);
    console.log(year.label, "Excel Dr", excelOd, "Cr", excelOc, "DB Dr", money(od), "Cr", money(oc));
}

async function main() {
    console.log(APPLY ? "Applying Current Liabilities opening repair" : "Preview only; pass --apply to write");
    for (const year of YEARS) await repairYear(year);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
}).finally(async () => {
    await prisma.$disconnect();
});
