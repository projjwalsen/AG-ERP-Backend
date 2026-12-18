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
    groupId?: string;
    subGroupId?: string | null;
    ledgerType?: string;
    ledgerId?: string | null;
    ledgerName?: string | null;
};

const ledgerCode = (groupId: string, name: string) => {
    const slug = name
        .replace(/[^A-Z0-9]/gi, "_")
        .replace(/_+/g, "_")
        .replace(/^_|_$/g, "")
        .toUpperCase();
    return `ASSET_${groupId.slice(0, 8)}_${slug || "LEDGER"}`.slice(0, 60);
};

export async function resolveAssetLedger(
    tx: Prisma.TransactionClient,
    input: AssetLedgerInput,
    actorId: string,
    branchId: string
) {
    if (!input.groupId) {
        throw new ApiError("Ledger group is required for an asset", 400);
    }

    const group = await tx.ledgerGroup.findUnique({
        where: { id: input.groupId }
    });
    if (!group) {
        throw new ApiError("Ledger group not found", 404);
    }
    if (group.parentId) {
        throw new ApiError("Select a main group. Put the child under sub group", 400);
    }

    let targetGroupId = group.id;
    if (input.subGroupId) {
        const subGroup = await tx.ledgerGroup.findUnique({
            where: { id: input.subGroupId }
        });
        if (!subGroup || subGroup.parentId !== group.id) {
            throw new ApiError("Sub group does not belong to the selected group", 400);
        }
        targetGroupId = subGroup.id;
    }

    const ledgerType = String(input.ledgerType || "").trim() as LedgerType;
    if (!Object.values(LedgerType).includes(ledgerType)) {
        throw new ApiError("A valid ledger type is required for an asset", 400);
    }

    if (input.ledgerId) {
        const ledger = await tx.ledger.findUnique({
            where: { id: input.ledgerId }
        });
        if (!ledger || !ledger.isActive) {
            throw new ApiError("Selected ledger was not found", 404);
        }
        if (ledger.groupId !== targetGroupId) {
            throw new ApiError("Selected ledger is not under the selected group", 400);
        }
        if (ledger.category !== ledgerType) {
            throw new ApiError("Selected ledger type does not match the ledger", 400);
        }
        return { ledger, ledgerType, groupId: group.id, subGroupId: input.subGroupId || null };
    }

    const ledgerName = input.ledgerName?.trim();
    if (!ledgerName) {
        throw new ApiError("Select a ledger or enter a new ledger name", 400);
    }

    const ledger = await LedgerService.getOrCreateLedger(tx, {
        code: ledgerCode(targetGroupId, ledgerName),
        name: ledgerName,
        category: ledgerType,
        groupId: targetGroupId,
        nature: LedgerNature.DEBIT,
        branchId,
        createdById: actorId,
    });

    return { ledger, ledgerType, groupId: group.id, subGroupId: input.subGroupId || null };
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
