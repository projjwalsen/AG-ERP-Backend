/**
 * Places journal groups, subgroups, and category ledgers into the trial
 * balance tree: primary group, then secondary group, then ledger.
 * Amounts already on a ledger are moved, not copied, so group totals stay
 * the same except where a previously hidden chart ledger is added back.
 */

export type JournalChartHead = {
    id: string;
    name: string;
    headType: string;
    parentId: string | null;
    groupType: string | null;
    ledgerId: string;
    categories?: Array<{ id: string; name: string }>;
};

export type JournalCategorySplit = {
    categoryId: string;
    name: string;
    debit: number;
    credit: number;
};

const TYPE_PARENT_NAMES: Record<string, string[]> = {
    ASSET: ["current assets", "fixed assets", "assets"],
    LIABILITY: ["current liabilities", "loans (liability)", "liabilities"],
    EXPENSES: ["indirect expenses", "direct expenses"],
    INCOME: ["indirect income", "direct income", "sales accounts", "income"]
};

const round2 = (value: number) => Number(value.toFixed(2));

const hasActivity = (node: any) =>
    [
        node?.openingDebit,
        node?.openingCredit,
        node?.periodDebit,
        node?.periodCredit,
        node?.closingSigned
    ].some((value) => Math.abs(Number(value || 0)) > 0.001);

const recomputeClosing = (node: any) => {
    const signed = round2(
        Number(node.openingDebit || 0) -
        Number(node.openingCredit || 0) +
        Number(node.periodDebit || 0) -
        Number(node.periodCredit || 0)
    );
    node.closingSigned = signed;
    node.closingDebit = signed > 0 ? signed : 0;
    node.closingCredit = signed < 0 ? Math.abs(signed) : 0;
    node.closingBalance = Math.abs(signed);
    node.closingBalanceType = signed > 0 ? "Dr" : signed < 0 ? "Cr" : null;
};

const findHeader = (nodes: any[], name: string): any | null => {
    for (const node of nodes) {
        if (
            node?.rowType === "accountingHeader" &&
            String(node.name || "").trim().toLowerCase() === name
        ) {
            return node;
        }
    }
    for (const node of nodes) {
        if (!Array.isArray(node?.children) || node.children.length === 0) continue;
        const nested = findHeader(node.children, name);
        if (nested) return nested;
    }
    return null;
};

const findPreferredHeader = (nodes: any[], names: string[]) => {
    for (const name of names) {
        const found = findHeader(nodes, name);
        if (found) return found;
    }
    return null;
};

const detachLedger = (nodes: any[], ledgerId: string): any | null => {
    for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index];
        if (node?.ledgerId === ledgerId || node?.id === `ledger:${ledgerId}`) {
            nodes.splice(index, 1);
            return node;
        }
        if (Array.isArray(node?.children) && node.children.length > 0) {
            const nested = detachLedger(node.children, ledgerId);
            if (nested) return nested;
        }
    }
    return null;
};

const ledgerNodeFromRow = (row: any, name: string) => ({
    ...row,
    id: `ledger:${row.ledgerId}`,
    ledgerId: row.ledgerId,
    name: row.account || row.name || name,
    account: row.account || row.name || name,
    code: row.ledgerCode || row.code,
    rowType: "ledger",
    children: [],
    hasChildren: false
});

const emptyGroup = (head: JournalChartHead) => ({
    id: `jgroup:${head.id}`,
    name: head.name,
    code: head.groupType || head.headType,
    rowType: "accountingHeader",
    parentId: null as string | null,
    level: 0,
    periodDebit: 0,
    periodCredit: 0,
    openingDebit: 0,
    openingCredit: 0,
    closingDebit: 0,
    closingCredit: 0,
    closingSigned: 0,
    closingBalance: 0,
    closingBalanceType: null as string | null,
    children: [] as any[],
    hasChildren: true
});

const pruneEmptyHeaders = (nodes: any[]): any[] => {
    const kept: any[] = [];
    for (const node of nodes) {
        if (Array.isArray(node.children) && node.children.length > 0) {
            node.children = pruneEmptyHeaders(node.children);
        }
        const emptyHeader =
            node.rowType === "accountingHeader" &&
            (!node.children || node.children.length === 0) &&
            !node.isCollapsedTrialBalanceGroup &&
            !hasActivity(node);
        if (!emptyHeader) kept.push(node);
    }
    return kept;
};

const resolveGroupType = (
    head: JournalChartHead,
    byId: Map<string, JournalChartHead>
) => {
    const seen = new Set<string>();
    let current: JournalChartHead | undefined = head;
    while (current && !seen.has(current.id)) {
        if (current.groupType) return current.groupType;
        seen.add(current.id);
        current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return null;
};

const splitLedgerByCategory = (
    ledger: any,
    splits: JournalCategorySplit[]
) => {
    let debitLeft = Number(ledger.periodDebit || 0);
    let creditLeft = Number(ledger.periodCredit || 0);
    const categoryNodes: any[] = [];

    for (const split of splits) {
        const debit = round2(Math.min(Math.max(split.debit, 0), Math.max(debitLeft, 0)));
        const credit = round2(Math.min(Math.max(split.credit, 0), Math.max(creditLeft, 0)));
        if (debit <= 0 && credit <= 0) continue;
        debitLeft = round2(debitLeft - debit);
        creditLeft = round2(creditLeft - credit);
        const node = {
            id: `ledger:category:${split.categoryId}:${ledger.ledgerId}`,
            ledgerId: ledger.ledgerId,
            name: split.name,
            account: split.name,
            rowType: "ledger",
            openingDebit: 0,
            openingCredit: 0,
            periodDebit: debit,
            periodCredit: credit,
            children: [],
            hasChildren: false
        };
        recomputeClosing(node);
        categoryNodes.push(node);
    }

    ledger.periodDebit = round2(Math.max(debitLeft, 0));
    ledger.periodCredit = round2(Math.max(creditLeft, 0));
    recomputeClosing(ledger);
    return categoryNodes;
};

export const nestJournalChart = (
    roots: any[],
    flatRows: any[],
    heads: JournalChartHead[],
    splitsByHeadId: Map<string, JournalCategorySplit[]> = new Map()
) => {
    if (!heads.length) return roots;

    const byId = new Map(heads.map((head) => [head.id, head]));
    const headByLedger = new Map<string, JournalChartHead>();
    for (const head of heads) {
        const current = headByLedger.get(head.ledgerId);
        if (!current || (head.headType === "SUBHEAD" && current.headType !== "SUBHEAD")) {
            headByLedger.set(head.ledgerId, head);
        }
    }

    const groupNodes = new Map<string, any>();

    const ensureGroup = (head: JournalChartHead): any => {
        const existing = groupNodes.get(head.id);
        if (existing) return existing;

        const node = emptyGroup(head);
        groupNodes.set(head.id, node);

        if (head.parentId && byId.has(head.parentId)) {
            const parent = ensureGroup(byId.get(head.parentId)!);
            node.parentId = parent.id;
            parent.children.push(node);
            return node;
        }

        const groupType = resolveGroupType(head, byId);
        const typeParent = groupType
            ? findPreferredHeader(roots, TYPE_PARENT_NAMES[groupType] || [])
            : null;
        if (typeParent) {
            node.parentId = typeParent.id;
            typeParent.children.push(node);
        } else {
            roots.push(node);
        }
        return node;
    };

    for (const head of headByLedger.values()) {
        const group = ensureGroup(head);
        const detached = detachLedger(roots, head.ledgerId);
        const row = flatRows.find((item) => item.ledgerId === head.ledgerId);
        const ledger = detached || (row ? ledgerNodeFromRow(row, head.name) : null);
        if (!ledger) continue;

        ledger.rowType = "ledger";
        ledger.name = ledger.name || ledger.account || head.name;
        ledger.children = ledger.children || [];

        const categoryNodes = splitLedgerByCategory(
            ledger,
            splitsByHeadId.get(head.id) || []
        );
        if (hasActivity(ledger)) group.children.push(ledger);
        group.children.push(...categoryNodes);
    }

    const pruned = pruneEmptyHeaders(roots);
    roots.length = 0;
    roots.push(...pruned);
    return roots;
};
