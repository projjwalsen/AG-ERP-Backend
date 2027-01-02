import {
    EntryType,
    JournalDirection,
    JournalStatus,
    PaymentMode,
    Prisma,
    PrismaClient,
    VoucherType
} from "@prisma/client";
import { ApiError } from "../../core/middleware/errorHandler";
import { LedgerService } from "../accounting/ledger/ledger.service";

type Client = Prisma.TransactionClient | PrismaClient;

/** The document the reverse charge was marked on. */
export type RcmSource = { type: "PURCHASE" | "SALE" | "JOURNAL"; id: string };

const SIDES = ["INPUT", "OUTPUT"] as const;
const TAXES = ["CGST", "SGST", "IGST"] as const;
type Side = (typeof SIDES)[number];
type Tax = (typeof TAXES)[number];

const accountName = (side: Side, tax: Tax) => `${side} RCM ${tax}`;
const ACCOUNT_NAMES = SIDES.flatMap((side) => TAXES.map((tax) => accountName(side, tax)));

const money = (value: unknown) => Math.round(Number(value || 0) * 100) / 100;

export const readFlag = (value: unknown) =>
    value === true || value === "true" || value === 1 || value === "1";

/**
 * Reverse charge. The party is charged only the taxable value. For the GST, every
 * marked purchase, sale or journal gets a balanced set of automatic journals:
 *
 *   Dr INPUT RCM CGST / SGST / IGST
 *     Cr OUTPUT RCM CGST / SGST / IGST
 *
 * They stay pending with the document, and are posted or rejected together with it.
 *
 * The rows carry no agency and no category path on purpose: both are used to pull
 * whole ledgers into the agency ledger and the statements.
 */
export class RcmService {
    /** Current Liabilities > Duties & Taxes > GST > RCM > INPUT/OUTPUT RCM ... */
    private static async accounts(client: Client) {
        const heads = await client.journalHead.findMany({
            where: {
                name: { in: ACCOUNT_NAMES },
                parent: {
                    name: "RCM",
                    parent: {
                        name: "GST",
                        parent: {
                            name: "Duties & Taxes",
                            parent: { name: "Current Liabilities" }
                        }
                    }
                }
            },
            include: {
                ledger: true,
                categories: { where: { isActive: true }, orderBy: { createdAt: "asc" }, take: 1 }
            },
            orderBy: { createdAt: "asc" }
        });

        const byName = new Map<string, (typeof heads)[number]>();
        for (const head of heads) {
            if (!byName.has(head.name)) byName.set(head.name, head);
        }
        return byName;
    }

    /** Call before saving an RCM document, so nothing is saved without its accounts. */
    static async assertAccountsExist(client: Client) {
        const accounts = await this.accounts(client);
        const missing = ACCOUNT_NAMES.filter((name) => !accounts.has(name));
        if (missing.length) {
            throw new ApiError(
                `${missing.join(", ")} not found under Current Liabilities > Duties & Taxes > GST > RCM`,
                404
            );
        }
    }

    private static async readSource(client: Client, source: RcmSource) {
        if (source.type === "PURCHASE") {
            const row = await client.purchase.findUnique({ where: { id: source.id } });
            if (!row) throw new ApiError("Purchase not found", 404);
            return {
                isRcm: row.isRcm || row.voucherType === VoucherType.RCM_PURCHASE,
                branchId: row.branchId,
                date: row.invoiceDate ?? row.createdAt,
                label: row.invoiceNo,
                referencePurchaseId: row.id as string | null,
                referenceSaleId: null as string | null,
                taxes: { CGST: row.totalCGSTAmount, SGST: row.totalSGSTAmount, IGST: row.totalIGSTAmount }
            };
        }

        if (source.type === "SALE") {
            const row = await client.sale.findUnique({ where: { id: source.id } });
            if (!row) throw new ApiError("Sale not found", 404);
            return {
                isRcm: row.isRcm,
                branchId: row.branchId,
                date: row.invoiceDate,
                label: row.invoiceNo,
                referencePurchaseId: null,
                referenceSaleId: row.id,
                taxes: { CGST: row.totalCGSTAmount, SGST: row.totalSGSTAmount, IGST: row.totalIGSTAmount }
            };
        }

        const row = await client.journal.findUnique({
            where: { id: source.id },
            include: {
                referencePurchase: { select: { invoiceNo: true } },
                referenceSale: { select: { invoiceNo: true } }
            }
        });
        if (!row) throw new ApiError("Journal not found", 404);
        const invoiceNo = row.referencePurchase?.invoiceNo ?? row.referenceSale?.invoiceNo;
        return {
            isRcm: row.isRcm,
            branchId: row.branchId,
            date: row.journalDate,
            // The first part of the id is also printed in the journal's voucher number.
            label: `journal ${row.id.slice(0, 8).toUpperCase()}${invoiceNo ? ` (${invoiceNo})` : ""}`,
            referencePurchaseId: row.referencePurchaseId,
            referenceSaleId: row.referenceSaleId,
            taxes: { CGST: row.cgstAmount, SGST: row.sgstAmount, IGST: row.igstAmount }
        };
    }

    private static entriesWhere(source: RcmSource): Prisma.JournalWhereInput {
        if (source.type === "JOURNAL") return { rcmAccount: { not: null }, rcmSourceJournalId: source.id };
        return {
            rcmAccount: { not: null },
            rcmSourceJournalId: null,
            ...(source.type === "PURCHASE"
                ? { referencePurchaseId: source.id }
                : { referenceSaleId: source.id })
        };
    }

    /**
     * Makes the pending automatic journals match the document. Safe to repeat.
     * Entries that are already posted are never changed.
     */
    static async sync(client: Client, source: RcmSource, actorId: string) {
        const where = this.entriesWhere(source);
        const [doc, existing] = await Promise.all([
            this.readSource(client, source),
            client.journal.findMany({ where })
        ]);

        const posted = existing.filter((row) => row.status === JournalStatus.APPROVED);
        if (posted.length) return posted;

        const pending = existing.filter((row) => row.status === JournalStatus.PENDING);
        const wanted = doc.isRcm
            ? TAXES.flatMap((tax) => {
                const amount = money(doc.taxes[tax]);
                return amount > 0 ? SIDES.map((side) => ({ side, name: accountName(side, tax), amount })) : [];
            })
            : [];

        const unchanged =
            wanted.length === pending.length &&
            wanted.every((entry) => pending.some((row) =>
                row.rcmAccount === entry.name &&
                money(row.amount) === entry.amount &&
                row.branchId === doc.branchId &&
                row.journalDate.getTime() === doc.date.getTime() &&
                row.referencePurchaseId === doc.referencePurchaseId &&
                row.referenceSaleId === doc.referenceSaleId
            ));
        if (unchanged) return pending;

        if (pending.length) {
            await client.journal.deleteMany({ where: { AND: [where, { status: JournalStatus.PENDING }] } });
        }
        if (!wanted.length) return [];

        const accounts = await this.accounts(client);
        await client.journal.createMany({
            data: wanted.map((entry) => {
                const head = accounts.get(entry.name);
                if (!head) {
                    throw new ApiError(
                        `${entry.name} not found under Current Liabilities > Duties & Taxes > GST > RCM`,
                        404
                    );
                }
                return {
                    branchId: doc.branchId,
                    journalHeadId: head.id,
                    categoryId: head.categories[0]?.id ?? null,
                    amount: entry.amount,
                    direction: entry.side === "INPUT" ? JournalDirection.OUTWARD : JournalDirection.INWARD,
                    paymentMode: PaymentMode.OFFLINE,
                    remarks: `${entry.name} for ${doc.label}`,
                    journalDate: doc.date,
                    status: JournalStatus.PENDING,
                    createdById: actorId,
                    rcmAccount: entry.name,
                    rcmSourceJournalId: source.type === "JOURNAL" ? source.id : null,
                    referencePurchaseId: doc.referencePurchaseId,
                    referenceSaleId: doc.referenceSaleId
                };
            })
        });
        return client.journal.findMany({ where });
    }

    /** Posts the automatic journals as one voucher. Call when the document is approved. */
    static async approve(tx: Prisma.TransactionClient, source: RcmSource, actorId: string) {
        if (source.type === "PURCHASE") await this.dropOldFormat(tx, source.id);

        const rows = (await this.sync(tx, source, actorId))
            .filter((row) => row.status === JournalStatus.PENDING)
            .sort((a, b) => ACCOUNT_NAMES.indexOf(a.rcmAccount!) - ACCOUNT_NAMES.indexOf(b.rcmAccount!));
        if (!rows.length) return null;

        const accounts = await this.accounts(tx);
        const entries = [];
        for (const row of rows) {
            const ledger = accounts.get(row.rcmAccount!)!.ledger;
            // Every branch keeps its own ledger of the same name in the same group.
            const branchLedger = ledger.branchId && ledger.branchId !== row.branchId
                ? await LedgerService.getOrCreateImportedJournalLedger(
                    tx, row.branchId, ledger.name, ledger.groupId, ledger.nature
                )
                : ledger;
            entries.push({
                ledgerId: branchLedger!.id,
                entryType: row.direction === JournalDirection.OUTWARD ? EntryType.DEBIT : EntryType.CREDIT,
                amount: money(row.amount),
                branchId: row.branchId,
                narration: row.remarks || undefined
            });
        }

        const voucher = await LedgerService.createVoucher({
            voucherType: VoucherType.JOURNAL,
            sourceId: rows[0].id,
            branchId: rows[0].branchId,
            voucherDate: rows[0].journalDate,
            narration: String(rows[0].remarks || "").replace(/^(INPUT|OUTPUT) RCM \w+/, "Reverse charge GST"),
            entries
        }, tx);

        await tx.journal.updateMany({
            where: { id: { in: rows.map((row) => row.id) } },
            data: {
                status: JournalStatus.APPROVED,
                approvedById: actorId,
                approvedAt: new Date(),
                voucherId: voucher.id
            }
        });
        return voucher;
    }

    static async reject(client: Client, source: RcmSource, actorId: string) {
        if (source.type === "PURCHASE") await this.dropOldFormat(client, source.id);
        await client.journal.updateMany({
            where: { AND: [this.entriesWhere(source), { status: JournalStatus.PENDING }] },
            data: { status: JournalStatus.REJECTED, approvedById: actorId, approvedAt: new Date() }
        });
    }

    /**
     * An earlier version saved only a one-sided "RCM OUTPUT ..." journal for a purchase.
     * A purchase still pending from that version is given the full set instead.
     */
    private static async dropOldFormat(client: Client, purchaseId: string) {
        const purchase = await client.purchase.findUnique({
            where: { id: purchaseId },
            select: { invoiceNo: true, branchId: true }
        });
        if (!purchase) return;
        await client.journal.deleteMany({
            where: {
                branchId: purchase.branchId,
                status: JournalStatus.PENDING,
                rcmAccount: null,
                remarks: { in: TAXES.map((tax) => `RCM OUTPUT ${tax} for ${purchase.invoiceNo}`) }
            }
        });
    }
}
