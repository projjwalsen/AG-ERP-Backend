import "dotenv/config";
import { prisma } from "../config/db";

const BRANCH_ID = "47fdc8aa-83ba-46f9-93ec-4517e0eb13bb";

function pathOf(id: string | null, byId: Map<string, { id: string; name: string; parentId: string | null }>) {
    const parts: string[] = [];
    let cur = id;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
        seen.add(cur);
        const g = byId.get(cur);
        if (!g) break;
        parts.unshift(g.name);
        cur = g.parentId;
    }
    return parts.join(" -> ");
}

async function main() {
    const groups = await prisma.ledgerGroup.findMany({
        select: { id: true, name: true, parentId: true, code: true }
    });
    const byId = new Map(groups.map(g => [g.id, g]));
    const currentAssets = groups.filter(g => g.name.trim().toLowerCase() === "current assets" && !g.parentId);
    const caIds = new Set<string>();
    const walk = (id: string) => {
        caIds.add(id);
        for (const child of groups.filter(g => g.parentId === id)) walk(child.id);
    };
    for (const root of currentAssets) walk(root.id);

    const ledgers = await prisma.ledger.findMany({
        where: {
            groupId: { in: [...caIds] },
            OR: [{ branchId: BRANCH_ID }, { branchId: null }]
        },
        select: {
            id: true,
            name: true,
            code: true,
            category: true,
            groupId: true,
            isActive: true,
            openingDebit: true,
            openingCredit: true,
            _count: { select: { entries: true, journalHeads: true } }
        },
        orderBy: { name: "asc" }
    });

    const byName = new Map<string, typeof ledgers>();
    for (const ledger of ledgers) {
        const key = ledger.name.trim().toUpperCase().replace(/\s+/g, " ");
        const list = byName.get(key) || [];
        list.push(ledger);
        byName.set(key, list);
    }

    console.log("CA ledgers", ledgers.length);
    console.log("\n===== DUPLICATE NAMES UNDER CURRENT ASSETS =====");
    for (const [name, rows] of [...byName.entries()].sort()) {
        if (rows.length < 2) continue;
        console.log(`\n${name} x${rows.length}`);
        for (const row of rows) {
            console.log(`  ${row.id.slice(0, 8)} active=${row.isActive} cat=${row.category} entries=${row._count.entries} heads=${row._count.journalHeads} opnDr=${row.openingDebit} opnCr=${row.openingCredit} | ${pathOf(row.groupId, byId)}`);
        }
    }

    const watch = [
        "FD WITH BOM 60481155324",
        "FD WITH YES BANK 024840600029570",
        "FD WITH BOM 60522865556",
        "BHAVESH ENGINEERINGS",
        "AGM ENERGY DRS",
        "AGM ENERGY DRS - Sundry Debtor",
        "GLOBAL PLASTO CHEM",
        "INDIAIDEAS.COM",
        "ROYAL AUTOCRYSTAL SERVICES PRIVATE LIMITED",
        "AINUMPUDI SURESH VARMA",
        "AML MOTORS PVT LTD",
        "DREAMZZ MAKERS EVENTS AN",
        "SANDEEPDADA THAKUR FOUNDATION",
        "ROYAL ENTERPRISES",
        "CHINTAMANI ENTERPRISES DRS",
        "JAYPEE PETRO PRODUCTS",
        "KRISH IMPEX",
        "VAISHNAVI PETRO ENERGY",
        "ADVANCE SALARY"
    ];
    console.log("\n===== WATCH LEDGERS ANY GROUP =====");
    const watchLedgers = await prisma.ledger.findMany({
        where: {
            OR: watch.flatMap(name => [
                { name: { equals: name, mode: "insensitive" } },
                { name: { equals: `${name} - Sundry Debtor`, mode: "insensitive" } }
            ])
        },
        select: {
            id: true,
            name: true,
            category: true,
            groupId: true,
            isActive: true,
            branchId: true,
            openingDebit: true,
            openingCredit: true,
            _count: { select: { entries: true } }
        }
    });
    for (const row of watchLedgers) {
        console.log(`${row.id} active=${row.isActive} branch=${row.branchId || "null"} entries=${row._count.entries} opnDr=${row.openingDebit} opnCr=${row.openingCredit} | ${row.name} | ${pathOf(row.groupId, byId)}`);
    }
}

main().catch(err => {
    console.error(err);
    process.exit(1);
}).finally(async () => prisma.$disconnect());
