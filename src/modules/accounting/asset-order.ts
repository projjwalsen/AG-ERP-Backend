import {
    EntryType,
    JournalDirection,
    JournalGroupType,
    JournalHeadKind,
    JournalHeadType,
    JournalStatus,
    LedgerNature,
    LedgerType,
    PaymentMode,
    Prisma,
    VoucherType,
} from "@prisma/client";
import { ApiError } from "../../core/middleware/errorHandler";
import { LedgerService } from "./ledger/ledger.service";

export type AssetLedgerInput = {
    assetName: string;
    groupId?: string;
    subGroupId?: string | null;
};

const ledgerCode = (groupId: string, name: string) => {
    const slug = name
        .replace(/[^A-Z0-9]/gi, "_")
        .replace(/_+/g, "_")
        .replace(/^_|_$/g, "")
        .toUpperCase();
    return `ASSET_${groupId.slice(0, 8)}_${slug || "LEDGER"}`.slice(0, 60);
};

async function groupPath(tx: Prisma.TransactionClient, groupId: string) {
    const names: string[] = [];
    let currentId: string | null = groupId;
    const seen = new Set<string>();
    while (currentId && !seen.has(currentId)) {
        seen.add(currentId);
        const row: { name: string; parentId: string | null } | null = await tx.ledgerGroup.findUnique({
            where: { id: currentId },
            select: { name: true, parentId: true }
        });
        if (!row) break;
        names.unshift(row.name);
        currentId = row.parentId;
    }
    return names.join(" / ");
}

export async function resolveAssetLedger(
    tx: Prisma.TransactionClient,
    input: AssetLedgerInput,
    actorId: string,
    branchId: string
) {
    const selectedId = input.subGroupId || input.groupId;
    if (!selectedId) {
        throw new ApiError("Select a sub group such as Fixed Assets / Computers", 400);
    }

    const subGroup = await tx.ledgerGroup.findUnique({
        where: { id: selectedId }
    });
    if (!subGroup) {
        throw new ApiError("Sub group not found", 404);
    }
    if (!subGroup.parentId) {
        throw new ApiError("Select a sub group such as Fixed Assets / Computers", 400);
    }

    const path = await groupPath(tx, subGroup.id);
    const assetName = input.assetName.trim();
    if (!assetName) {
        throw new ApiError("Asset name is required", 400);
    }

    const existing = await tx.ledger.findFirst({
        where: {
            groupId: subGroup.id,
            name: { equals: assetName, mode: "insensitive" },
            isActive: true
        }
    });
    const ledger = existing || await LedgerService.getOrCreateLedger(tx, {
        code: ledgerCode(subGroup.id, assetName),
        name: assetName,
        category: LedgerType.JOURNAL,
        groupId: subGroup.id,
        nature: LedgerNature.DEBIT,
        branchId,
        createdById: actorId,
    });

    return {
        ledger,
        ledgerType: LedgerType.JOURNAL,
        groupId: subGroup.parentId,
        subGroupId: subGroup.id,
        groupPath: path
    };
}

export async function postApprovedAssetJournal(
    tx: Prisma.TransactionClient,
    input: {
        branchId: string;
        agencyId: string;
        actorId: string;
        assetLedgerId: string;
        assetLedgerName: string;
        counterLedgerId: string;
        amount: number;
        direction: JournalDirection;
        remarks: string;
    }
) {
    let head = await tx.journalHead.findFirst({
        where: { ledgerId: input.assetLedgerId, isActive: true }
    });
    if (!head) {
        head = await tx.journalHead.create({
            data: {
                name: input.assetLedgerName,
                headType: JournalHeadKind.PARENT,
                type: input.direction === JournalDirection.OUTWARD
                    ? JournalHeadType.OUTWARD
                    : JournalHeadType.INWARD,
                groupType: JournalGroupType.ASSET,
                ledgerId: input.assetLedgerId,
                isActive: true,
            }
        });
    }

    const journal = await tx.journal.create({
        data: {
            branchId: input.branchId,
            agencyId: input.agencyId,
            journalHeadId: head.id,
            amount: input.amount,
            direction: input.direction,
            paymentMode: PaymentMode.OFFLINE,
            remarks: input.remarks,
            journalDate: new Date(),
            status: JournalStatus.PENDING,
            createdById: input.actorId,
        }
    });

    const debitLedgerId = input.direction === JournalDirection.OUTWARD
        ? input.assetLedgerId
        : input.counterLedgerId;
    const creditLedgerId = input.direction === JournalDirection.OUTWARD
        ? input.counterLedgerId
        : input.assetLedgerId;

    const voucher = await LedgerService.createVoucher({
        voucherType: VoucherType.JOURNAL,
        sourceId: journal.id,
        branchId: input.branchId,
        narration: input.remarks,
        voucherDate: journal.journalDate,
        entries: [
            {
                ledgerId: debitLedgerId,
                entryType: EntryType.DEBIT,
                amount: input.amount,
                branchId: input.branchId,
            },
            {
                ledgerId: creditLedgerId,
                entryType: EntryType.CREDIT,
                amount: input.amount,
                branchId: input.branchId,
            }
        ]
    }, tx);

    return tx.journal.update({
        where: { id: journal.id },
        data: {
            status: JournalStatus.APPROVED,
            approvedById: input.actorId,
            approvedAt: new Date(),
            voucherId: voucher.id,
        }
    });
}
