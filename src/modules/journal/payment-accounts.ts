import { LedgerType, PaymentType } from "@prisma/client";
import { prisma } from "../../config/db";
import { ApiError } from "../../core/middleware/errorHandler";
import { LedgerService } from "../accounting/ledger/ledger.service";
import {
    normalizeTallyBankAccountName,
    TALLY_BANK_ACCOUNT_ALLOWLIST,
    TALLY_BANK_ACCOUNT_BRANCH_ID
} from "../reports/tally-bank-accounts.allowlist";
import {
    bankAccountNumberKey,
    keepBankAccountTrialBalanceRow,
    ledgerNameMatchesBankAccount
} from "../reports/trial-balance.utils";

export type PaymentAccountKind = "CASH" | "BANK";

export interface PaymentAccount {
    /** A ledger id, or "cash" / "bank:<id>" when the account has no ledger yet. */
    id: string;
    name: string;
    kind: PaymentAccountKind;
    group: string;
}

const key = (name: string) => String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const GROUP_ORDER = ["Cash-in-hand", "Bank Accounts", "Bank OD A/c & CC A/c"];

/** Same sections as the Bank Book and the Cash Book. */
async function fundGroups() {
    const groups = await prisma.ledgerGroup.findMany({
        select: { id: true, code: true, name: true, parentId: true }
    });
    const byId = new Map(groups.map((group) => [group.id, group]));
    const result = new Map<string, { kind: PaymentAccountKind; label: string; bankAccounts: boolean }>();

    for (const group of groups) {
        const keys: string[] = [];
        const seen = new Set<string>();
        for (
            let current: (typeof groups)[number] | undefined = group;
            current && !seen.has(current.id);
            current = current.parentId ? byId.get(current.parentId) : undefined
        ) {
            seen.add(current.id);
            keys.push(key(current.name), key(current.code));
        }
        if (keys.some((value) => value.includes("bankod") || value.includes("bankocc"))) {
            result.set(group.id, { kind: "BANK", label: GROUP_ORDER[2], bankAccounts: false });
        } else if (keys.includes("bankaccounts") || keys.includes("bankaccount")) {
            const own = ["bankaccounts", "bankaccount"].includes(key(group.name));
            const numbered = bankAccountNumberKey(group.name) !== "";
            result.set(group.id, {
                kind: "BANK",
                label: own || numbered ? GROUP_ORDER[1] : group.name,
                bankAccounts: true
            });
        } else if (keys.includes("cashinhand") || key(group.name) === "cash") {
            result.set(group.id, { kind: "CASH", label: GROUP_ORDER[0], bankAccounts: false });
        }
    }
    return result;
}

/**
 * Accounts a journal can be paid from or received into: the ones the Bank Book,
 * the Cash Book and the Trial Balance of the branch show, so the entry is always
 * visible there. Ledgers of the same name are one account in those reports, and
 * the one already in use represents them here.
 */
export async function listPaymentAccounts(branchId: string): Promise<(PaymentAccount & { ledgerIds: string[] })[]> {
    const groups = await fundGroups();
    const [ledgers, bankAccounts] = await Promise.all([
        prisma.ledger.findMany({
            where: { branchId, isActive: true, groupId: { in: [...groups.keys()] } },
            select: { id: true, name: true, code: true, category: true, groupId: true, _count: { select: { entries: true } } },
            orderBy: { code: "asc" }
        }),
        prisma.bankAccount.findMany({
            where: { branchId, isActive: true },
            select: { id: true, bankName: true, accountNumber: true }
        })
    ]);
    const numbers = bankAccounts.map((account) => account.accountNumber);

    const visible = ledgers.filter((ledger) => {
        const group = groups.get(ledger.groupId)!;
        return !(
            group.bankAccounts &&
            branchId === TALLY_BANK_ACCOUNT_BRANCH_ID &&
            !TALLY_BANK_ACCOUNT_ALLOWLIST.has(normalizeTallyBankAccountName(ledger.name)) &&
            !keepBankAccountTrialBalanceRow({ account: ledger.name, ledgerCode: ledger.code }, numbers)
        );
    });

    const byName = new Map<string, typeof visible>();
    for (const ledger of visible) {
        const group = groups.get(ledger.groupId)!;
        const name = `${group.kind}|${key(ledger.name)}`;
        byName.set(name, [...(byName.get(name) ?? []), ledger]);
    }

    const accounts: (PaymentAccount & { ledgerIds: string[] })[] = [];
    const automatic = new Set<string>();
    for (const same of byName.values()) {
        const ledger = same.reduce((best, row) => (row._count.entries > best._count.entries ? row : best));
        // A heading such as "Deposits with Bank" has neither an account number nor entries.
        if (!ledger._count.entries && !bankAccountNumberKey(ledger.name)) continue;
        const group = groups.get(ledger.groupId)!;
        if (ledger.category === LedgerType.CASH) automatic.add(ledger.id);
        accounts.push({
            id: ledger.id,
            name: ledger.name,
            kind: group.kind,
            group: group.label,
            ledgerIds: same.map((row) => row.id)
        });
    }

    // The Cash Book is the branch's own Cash ledger. The ones the system once
    // created for automatic entries are offered only when there is no other.
    const cash = accounts.filter((account) => account.kind === "CASH");
    const own = cash.filter((account) => !automatic.has(account.id));
    if (own.length) {
        for (const account of cash) {
            if (automatic.has(account.id)) accounts.splice(accounts.indexOf(account), 1);
        }
    } else if (!cash.length) {
        accounts.push({ id: "cash", name: "Cash-in-Hand", kind: "CASH", group: GROUP_ORDER[0], ledgerIds: [] });
    }

    for (const account of bankAccounts) {
        if (!bankAccountNumberKey(account.accountNumber)) continue;
        if (ledgers.some((ledger) => ledgerNameMatchesBankAccount(ledger.name, account.accountNumber))) continue;
        accounts.push({
            id: `bank:${account.id}`,
            name: `${account.bankName} - ${account.accountNumber}`,
            kind: "BANK",
            group: GROUP_ORDER[1],
            ledgerIds: []
        });
    }

    const order = (group: string) => (GROUP_ORDER.indexOf(group) + 1) || GROUP_ORDER.length + 1;
    return accounts.sort((a, b) => order(a.group) - order(b.group) || a.name.localeCompare(b.name));
}

/** Checks the chosen account and returns its ledger. */
export async function resolvePaymentLedgerId(
    branchId: string,
    paymentThrough: PaymentType | null | undefined,
    accountId: string,
    headLedgerId?: string | null
) {
    const kind: PaymentAccountKind = paymentThrough === PaymentType.CASH ? "CASH" : "BANK";
    const account = (await listPaymentAccounts(branchId)).find(
        (row) => row.id === accountId || row.ledgerIds.includes(accountId)
    );
    if (!account) throw new ApiError("The selected bank or cash account is not available for this branch.", 400);
    if (account.kind !== kind) {
        throw new ApiError(
            kind === "CASH" ? "Select a cash account for a cash journal." : "Select a bank account for this payment type.",
            400
        );
    }
    if (headLedgerId && account.ledgerIds.includes(headLedgerId)) {
        throw new ApiError("The journal head and the bank or cash account are the same account.", 400);
    }
    if (account.ledgerIds.length) return account.ledgerIds.includes(accountId) ? accountId : account.id;

    // First use of an account without a ledger: the same ledger receipts and payments use.
    const bankAccount = account.id.startsWith("bank:")
        ? await prisma.bankAccount.findUnique({ where: { id: account.id.slice(5) } })
        : null;
    const ledger = await LedgerService.getPaymentLedger(
        prisma,
        branchId,
        kind === "CASH" ? PaymentType.CASH : PaymentType.BANK_DEPOSIT,
        bankAccount
    );
    return ledger.id as string;
}
