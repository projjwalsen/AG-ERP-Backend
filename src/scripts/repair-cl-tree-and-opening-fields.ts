/**
 * Finish Current Liabilities Trial Balance repair:
 * - clear leftover FY25-26 field opening on NEW INTERMEDIARY (BANK OF BARODA)
 * - move asset heads that were imported under Current Liabilities to Current Assets
 * - deactivate duplicate JOURNAL copies of those asset ledgers when Current Assets
 *   already has the live ledger
 *
 * Preview:
 *   npx tsx src/scripts/repair-cl-tree-and-opening-fields.ts
 * Apply:
 *   npx tsx src/scripts/repair-cl-tree-and-opening-fields.ts --apply
 */
import "dotenv/config";
import { prisma } from "../config/db";
import { LedgerService } from "../modules/accounting/ledger/ledger.service";

const APPLY = process.argv.includes("--apply");
const ASSET_HEADS = [
    "Bank Accounts",
    "Cash-in-hand",
    "Deposits (Asset)",
    "Income Tax Credit",
    "Loans & Advances (Asset)",
    "Prepaid Exp",
    "Sundry Debtors",
    "TDS RECEIVABLE ON UNSECURED LOAN"
];

const norm = (value: unknown) =>
    String(value || "")
        .replace(/\s+/g, " ")
        .trim()
        .toUpperCase();

async function descendantIds(
    groups: Array<{ id: string; parentId: string | null }>,
    rootIds: string[]
) {
    const ids = new Set(rootIds);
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
    return ids;
}

async function main() {
    console.log(APPLY ? "Applying CL tree/opening repair" : "Preview only; pass --apply to write");

    const intermediary = await prisma.ledger.findMany({
        where: {
            name: { equals: "NEW INTERMEDIARY ( BANK OF BARODA )", mode: "insensitive" },
            group: { name: "Sundry Creditors", parent: { name: "Current Liabilities" } }
        },
        select: {
            id: true,
            name: true,
            openingDebit: true,
            openingCredit: true,
            openingBalance: true,
            openingBalanceDate: true
        }
    });
    for (const ledger of intermediary) {
        console.log(
            "CLEAR FIELD OPENING",
            ledger.name,
            Number(ledger.openingDebit || 0),
            Number(ledger.openingCredit || 0),
            ledger.openingBalanceDate?.toISOString() || null
        );
        if (APPLY) {
            await prisma.ledger.update({
                where: { id: ledger.id },
                data: {
                    openingDebit: 0,
                    openingCredit: 0,
                    openingBalance: 0
                }
            });
            await LedgerService.syncCachedBalance(prisma, ledger.id);
        }
    }

    const groups = await prisma.ledgerGroup.findMany({
        select: { id: true, name: true, parentId: true, code: true }
    });
    const currentLiabilities = groups.find(group => !group.parentId && group.name === "Current Liabilities");
    const currentAssets = groups.find(group => !group.parentId && group.name === "Current Assets");
    if (!currentLiabilities || !currentAssets) {
        throw new Error("Current Liabilities or Current Assets root group was not found");
    }

    const movedHeads = groups.filter(group =>
        group.parentId === currentLiabilities.id &&
        ASSET_HEADS.some(name => norm(name) === norm(group.name))
    );
    for (const head of movedHeads) {
        const twin = groups.find(group =>
            group.parentId === currentAssets.id &&
            norm(group.name) === norm(head.name)
        );
        console.log(
            "REPARENT",
            head.name,
            head.code,
            "-> Current Assets",
            twin ? `(twin ${twin.code})` : "(no twin)"
        );
        if (APPLY) {
            await prisma.ledgerGroup.update({
                where: { id: head.id },
                data: { parentId: currentAssets.id }
            });
        }
    }

    const movedGroupIds = await descendantIds(groups, movedHeads.map(head => head.id));
    const caGroupIds = await descendantIds(
        groups,
        groups.filter(group => group.parentId === currentAssets.id).map(group => group.id)
    );
    caGroupIds.add(currentAssets.id);

    const movedLedgers = await prisma.ledger.findMany({
        where: { groupId: { in: [...movedGroupIds] }, isActive: true },
        select: { id: true, name: true, category: true, groupId: true }
    });
    const caLedgers = await prisma.ledger.findMany({
        where: {
            isActive: true,
            groupId: { in: [...caGroupIds] },
            id: { notIn: movedLedgers.map(ledger => ledger.id) }
        },
        select: { id: true, name: true, category: true }
    });
    const caNames = new Set(caLedgers.map(ledger => norm(ledger.name)));

    let deactivated = 0;
    for (const ledger of movedLedgers) {
        if (!caNames.has(norm(ledger.name))) {
            console.log("KEEP UNIQUE", ledger.category, ledger.name);
            continue;
        }
        const [entryCount, journalCount] = await Promise.all([
            prisma.ledgerEntry.count({ where: { ledgerId: ledger.id } }),
            prisma.journal.count({ where: { journalHead: { ledgerId: ledger.id } } })
        ]);
        console.log(
            "DEACTIVATE DUPLICATE",
            ledger.category,
            ledger.name,
            "entries",
            entryCount,
            "journals",
            journalCount
        );
        if (APPLY) {
            await prisma.ledger.update({
                where: { id: ledger.id },
                data: { isActive: false }
            });
        }
        deactivated += 1;
    }

    console.log({
        clearedOpenings: intermediary.length,
        reparentedHeads: movedHeads.length,
        deactivatedDuplicates: deactivated
    });
}

main().catch(error => {
    console.error(error);
    process.exit(1);
}).finally(async () => {
    await prisma.$disconnect();
});
