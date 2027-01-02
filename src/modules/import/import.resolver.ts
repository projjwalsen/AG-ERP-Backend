import { restrictedBranchId, restrictedBranchIds, restrictedBranchWhere } from "../../core/branchScope";
import { branchIdFilter } from "../../core/branchAccess.util";
import { DebitCreditNoteSourceType, DebitCreditNoteStatus, DebitCreditNoteType, EntryType, JournalDirection, JournalStatus, LedgerNature, LedgerType, OutstandingType, PaymentMode, PaymentType, ProductUnit, PurchaseStatus, SalesStatus, SettlementType, TransactionDirection, TransactionStatus, VoucherType } from "@prisma/client";
import { prisma } from "../../config/db";
import { ApiError } from "../../core/middleware/errorHandler";
import { assertPositiveDensity } from "../../core/utils/density.utils";
import { AgencyImportDTO, ExcelRowDTO, GroupedVoucherDTO, JournalImportDTO, ParsedAddressDTO, ProductImportDTO } from "../../core/dto/dto";
import { AgencyType } from "@prisma/client";
import { LocationService } from "../meta/meta.loc.service";
import { City, State } from "country-state-city";
import { ExcelImportService } from "./excelImport.service";
import { JournalService } from "../journal/journal.service";
import { TransactionService } from "../transaction/transac.service";
import { LedgerService } from "../accounting/ledger/ledger.service";
import { InventoryService } from "../inventory/inventory.service";
import { DebitCreditNoteService } from "../debitCreditNote/debitCreditNote.service";
import { SalesService } from "../sales/sales.service";
import { randomUUID } from "crypto";
import {
    buildTransactionImportKey,
    deriveImportedPurchaseType,
    importedPurchaseNotePosting,
    importedTransactionTypeFromPath,
    normalizeImportedTransactionPath,
    normalizeImportedPartyName,
    normalizeImportedTransactionType,
    singleSidedImportAmount
} from "./transaction-import.utils";
import { assignImportedAgency, assignImportedProduct } from "../branch/master-branch";

export type JournalImportCache = {
    groups: Map<string, Promise<any>>;
    ledgers: Map<string, Promise<any>>;
    heads: Map<string, Promise<any>>;
    categories: Map<string, Promise<any>>;
};

export class ImportResolver {

    static createJournalImportCache(): JournalImportCache {
        return {
            groups: new Map(),
            ledgers: new Map(),
            heads: new Map(),
            categories: new Map()
        };
    }

    private static async cachedImportLookup<T>(
        cache: Map<string, Promise<T>> | undefined,
        key: string,
        load: () => Promise<T>
    ) {
        if (!cache) return load();
        const existing = cache.get(key);
        if (existing) return existing;
        const pending = load();
        cache.set(key, pending);
        try {
            return await pending;
        } catch (error) {
            cache.delete(key);
            throw error;
        }
    }

    private static journalRegisterImportKey(
        branchId: string,
        dto: JournalImportDTO,
        amount: number,
        direction: JournalDirection
    ) {
        const part = (value: unknown) => encodeURIComponent(String(value || "").trim());
        return [
            "JOURNAL_REGISTER",
            branchId,
            part(dto.voucherNo),
            part(dto.sourceSheet),
            String(dto.sourceRow ?? ""),
            part(dto.accountName || dto.particulars),
            amount.toFixed(2),
            direction
        ].join(":");
    }

    private static async uniqueJournalSerialNo(
        client: any,
        branchId: string,
        dto: JournalImportDTO
    ) {
        const base = String(dto.sourceSerialNo || "").trim();
        const existing = await client.journal.findFirst({
            where: { branchId, serialNo: base },
            select: { id: true }
        });
        if (!existing) return base;

        const suffix = [
            dto.voucherNo,
            dto.sourceSheet,
            dto.sourceRow
        ]
            .map(value => String(value ?? "").trim())
            .filter(Boolean)
            .join("|");
        let candidate = `${base}|${suffix}`;
        let counter = 2;
        while (await client.journal.findFirst({
            where: { branchId, serialNo: candidate },
            select: { id: true }
        })) {
            candidate = `${base}|${suffix}|${counter++}`;
        }
        return candidate;
    }

    private static importedRemarks(dto: JournalImportDTO) {
        const values = [
            ["Particulars", dto.particulars],
            ["Narration", dto.narration],
            ["Remarks", dto.remarks]
        ]
            .map(([label, value]) => [label, String(value || "").trim()] as const)
            .filter(([, value]) => value.length > 0)
            .map(([label, value]) => `${label}: ${value}`);

        return values.join(" | ") || "Imported journal entry";
    }

    static isJournalRegisterRow(dto: JournalImportDTO) {
        if (this.isStockJournalImportRow(dto)) {
            return false;
        }
        // Ledger extracts (Duties & Taxes, etc.) identify every posting by
        // Sr.No + Journal Group hierarchy + Ledger / Account Name. That
        // includes Opening Balance and Purchase/Tax Invoice sides that must
        // land under the named trial-balance head rather than the invoice
        // importer.
        return Boolean(dto.sourceSerialNo && dto.accountName && dto.journalGroup);
    }

    private static journalRegisterVoucherType(normalizedVoucherType: string): VoucherType {
        switch (normalizedVoucherType) {
            case "OPENING BALANCE":
                return VoucherType.OPENING_BALANCE;
            case "RCM PURCHASE":
                return VoucherType.RCM_PURCHASE;
            case "RCM DEBIT NOTE":
            case "INWARD DEBIT NOTE":
            case "OUTWARD DEBIT NOTE":
                return VoucherType.DEBIT_NOTE;
            case "RCM CREDIT NOTE":
            case "INWARD CREDIT NOTE":
            case "OUTWARD CREDIT NOTE":
                return VoucherType.CREDIT_NOTE;
            case "PURCHASE":
                return VoucherType.PURCHASE;
            case "TAX INVOICE":
                return VoucherType.SALE;
            case "PAYMENT":
                return VoucherType.PAYMENT;
            case "RECEIPT":
                return VoucherType.RECEIPT;
            case "CASH PAYMENT":
                return VoucherType.CASH_PAYMENT;
            case "CASH RECEIPT":
                return VoucherType.CASH_RECEIPT;
            case "BANK PAYMENT":
                return VoucherType.BANK_PAYMENT;
            case "BANK RECEIPT":
                return VoucherType.BANK_RECEIPT;
            case "IGST PURCHASE":
                return VoucherType.IGST_PURCHASE;
            case "GST PURCHASE":
                return VoucherType.GST_PURCHASE;
            case "CST PURCHASE":
                return VoucherType.CST_PURCHASE;
            case "DISCOUNT PURCHASE":
                return VoucherType.DISCOUNT_PURCHASE;
            case "HIGH SEAS PURCHASE":
                return VoucherType.HIGH_SEAS_PURCHASE;
            case "IMPORT PURCHASE":
                return VoucherType.IMPORT_PURCHASE;
            case "VAT PURCHASE":
                return VoucherType.VAT_PURCHASE;
            case "INTEREST SAUNDRY CREDITORS":
                return VoucherType.INTEREST_SAUNDRY_CREDITORS;
            default:
                return VoucherType.JOURNAL;
        }
    }

    static async importJournalRegisterRow(
        actor: any,
        dto: JournalImportDTO,
        options?: { skipBalanceSync?: boolean; cache?: JournalImportCache }
    ) {
        if (!dto.sourceSerialNo) throw new ApiError("Journal Register Sr No is required", 400);
        const debit = Number(dto.debitAmount || 0);
        const credit = Number(dto.creditAmount || 0);
        if ((debit > 0) === (credit > 0)) throw new ApiError("Journal Register row must contain exactly one positive Debit or Credit amount", 400);
        const normalizedVoucherType = String(dto.voucherType || "")
            .replace(/_/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .toUpperCase();

        const branch = await prisma.branch.findFirst({
            where: { ...restrictedBranchWhere(), isActive: true },
            orderBy: { createdAt: "asc" }
        });
        if (!branch) throw new ApiError("No active branch found", 400);

        return prisma.$transaction(async tx => {
            const direction = debit > 0
                    ? JournalDirection.OUTWARD
                    : JournalDirection.INWARD;
            const amount = debit > 0 ? debit : credit;
            const importKey = this.journalRegisterImportKey(branch.id, dto, amount, direction);
            const existingByImportKey = await tx.journal.findUnique({ where: { importKey } });
            if (existingByImportKey) {
                return { ...existingByImportKey, __importStatus: "skipped" as const };
            }

            // Legacy imports used only Sr.No. Keep those imports idempotent
            // when the complete source row matches, but never let a reused
            // Sr.No suppress a different voucher.
            const legacyExisting = await tx.journal.findFirst({
                where: { branchId: branch.id, serialNo: dto.sourceSerialNo }
            });
            if (
                legacyExisting &&
                String(legacyExisting.voucherNo || "") === String(dto.voucherNo || "") &&
                String(legacyExisting.sourceSheet || "") === String(dto.sourceSheet || "") &&
                Number(legacyExisting.sourceRow || 0) === Number(dto.sourceRow || 0)
            ) {
                return { ...legacyExisting, __importStatus: "skipped" as const };
            }

            const serialNo = await this.uniqueJournalSerialNo(tx, branch.id, dto);

            const hierarchy = [dto.journalGroup, dto.subGroup, dto.subGroup2, dto.subGroup3].map(x => String(x || "").trim()).filter(Boolean);
            let parentId: string | null = null;
            let parentHeadId: string | null = null;
            const nature = /LIABIL|CREDIT|INCOME|CAPITAL|DUTI|TAX|CREDITOR/i.test(hierarchy[0] || "") ? LedgerNature.CREDIT : LedgerNature.DEBIT;
            for (const name of hierarchy) {
                const groupKey = `${parentId || "ROOT"}|${name.toUpperCase()}|${nature}`;
                const group = await this.cachedImportLookup(
                    options?.cache?.groups,
                    groupKey,
                    () => LedgerService.getOrCreateImportedJournalGroup(tx, name, parentId, nature)
                );
                parentId = group.id;

                // Mirror the manual JournalHead tree.  Every imported
                // hierarchy level owns a ledger-backed head and points to
                // its immediate parent; imported heads remain directionless.
                const nodeLedgerKey = `${branch.id}|${group.id}|${name.toUpperCase()}`;
                const nodeLedger = await this.cachedImportLookup(
                    options?.cache?.ledgers,
                    nodeLedgerKey,
                    () => LedgerService.getOrCreateImportedJournalLedger(
                        tx,
                        branch.id,
                        name,
                        group.id,
                        nature
                    )
                );
                const nodeHeadKey = `${nodeLedger.id}|${parentHeadId || "ROOT"}|${name.toUpperCase()}`;
                const nodeHead = await this.cachedImportLookup(
                    options?.cache?.heads,
                    nodeHeadKey,
                    async () => {
                        let head = await tx.journalHead.findFirst({
                            where: {
                                ledgerId: nodeLedger.id,
                                name: { equals: name, mode: "insensitive" },
                                parentId: parentHeadId,
                                headType: parentHeadId ? "SUBHEAD" : "PARENT"
                            }
                        });
                        if (!head) {
                            head = await tx.journalHead.create({
                                data: {
                                    name,
                                    headType: parentHeadId ? "SUBHEAD" : "PARENT",
                                    parentId: parentHeadId,
                                    type: null,
                                    ledgerId: nodeLedger.id
                                }
                            });
                        } else if (head.type !== null) {
                            head = await tx.journalHead.update({
                                where: { id: head.id },
                                data: { type: null }
                            });
                        }
                        return head;
                    }
                );
                parentHeadId = nodeHead.id;
            }
            if (!parentId) throw new ApiError("Journal Register hierarchy is empty", 400);
            const accountName = dto.accountName!;
            const ledgerKey = `${branch.id}|${parentId}|${accountName.toUpperCase()}`;
            const ledger = await this.cachedImportLookup(
                options?.cache?.ledgers,
                ledgerKey,
                () => LedgerService.getOrCreateImportedJournalLedger(tx, branch.id, accountName, parentId!, nature)
            );
            const headKey = `${ledger.id}|${parentHeadId || "ROOT"}|${accountName.toUpperCase()}`;
            const head = await this.cachedImportLookup(
                options?.cache?.heads,
                headKey,
                async () => {
                    let value = await tx.journalHead.findFirst({
                        where: {
                            ledgerId: ledger.id,
                            name: { equals: accountName, mode: "insensitive" },
                            parentId: parentHeadId,
                            headType: "SUBHEAD"
                        }
                    });
                    if (!value) {
                        value = await tx.journalHead.create({
                            data: {
                                name: accountName,
                                headType: "SUBHEAD",
                                parentId: parentHeadId,
                                type: null,
                                ledgerId: ledger.id
                            }
                        });
                    } else if (value.type !== null) {
                        value = await tx.journalHead.update({ where: { id: value.id }, data: { type: null } });
                    }
                    return value;
                }
            );
            const categoryKey = `${head.id}|${accountName.toUpperCase()}`;
            const category = await this.cachedImportLookup(
                options?.cache?.categories,
                categoryKey,
                async () => await tx.journalCategory.findFirst({
                    where: {
                        name: { equals: accountName, mode: "insensitive" },
                        journalHeadId: head.id
                    }
                }) || await tx.journalCategory.create({
                    data: {
                        name: accountName,
                        journalHeadId: head.id,
                        isActive: true
                    }
                })
            );
            const journal = await tx.journal.create({
                data: {
                    branchId: branch.id,
                    journalHeadId: head.id,
                    categoryId: category.id,
                    serialNo,
                    voucherNo: dto.voucherNo || null,
                    sourceSheet: dto.sourceSheet,
                    sourceRow: dto.sourceRow,
                    // Keep the source hierarchy on the journal as well as on
                    // the generated ledger group. RCM purchase/debit-note
                    // registers use Path instead of a normal account field,
                    // and reporting/reconciliation needs the original path
                    // to remain available after import.
                    categoryPath: dto.path
                        ? normalizeImportedTransactionPath(dto.path)
                        : null,
                    importKey,
                    amount: debit > 0 ? debit : credit,
                    // Preserve the Excel side on the Journal as well as on
                    // the voucher LedgerEntry. This is the same convention
                    // used by the manual journal flow: a debit on the
                    // journal ledger is OUTWARD and a credit is INWARD. The importer still posts directly
                    // to the selected ledger and never creates a cash/bank
                    // counterpart for these register rows.
                    direction: debit > 0
                        ? JournalDirection.OUTWARD
                        : JournalDirection.INWARD,
                    paymentMode: PaymentMode.OFFLINE,
                    paymentThrough: null,
                    remarks: this.importedRemarks(dto),
                    journalDate: dto.date || new Date(),
                    status: JournalStatus.APPROVED,
                    createdById: actor?.id || null,
                    approvedById: actor?.id || null,
                    approvedAt: new Date()
                }
            });
            const voucher = await tx.voucher.create({
                data: {
                    voucherNo: dto.voucherNo || "",
                    // Retain the source voucher type (Opening Balance,
                    // Purchase, Tax Invoice, RCM, etc.) so day-book, ledger
                    // and Trial Balance can distinguish register sides from
                    // ordinary journals while still posting under the
                    // Journal Group / Account hierarchy from the Excel.
                    voucherType: this.journalRegisterVoucherType(normalizedVoucherType),
                    sourceId: journal.id,
                    branchId: branch.id,
                    narration: this.importedRemarks(dto),
                    totalDebit: debit,
                    totalCredit: credit,
                    voucherDate: dto.date || new Date(),
                    entries: { create: { ledgerId: ledger.id, branchId: branch.id, entryType: debit > 0 ? EntryType.DEBIT : EntryType.CREDIT, amount: debit > 0 ? debit : credit, narration: this.importedRemarks(dto) } }
                }
            });
            const result = await tx.journal.update({ where: { id: journal.id }, data: { voucherId: voucher.id } });
            if (!options?.skipBalanceSync) {
                await LedgerService.syncCachedBalance(tx, ledger.id);
            }
            return { ...result, ledgerId: ledger.id };
        });
    }

    /**
     * Import plain RECEIPT/PAYMENT rows as balanced settlement vouchers.
     * The generic Journal Register path intentionally creates a single-sided
     * Journal ledger posting; that is not sufficient for party settlements.
     */
    private static async importReceiptPaymentRegisterRow(
        actor: any,
        dto: JournalImportDTO,
        isReceipt: boolean
    ) {
        const amount = Number(dto.debitAmount || dto.creditAmount || 0);
        if (!Number.isFinite(amount) || amount <= 0) {
            throw new ApiError("Receipt/Payment amount must be positive", 400);
        }

        const branch = await prisma.branch.findFirst({
            where: actor?.branchId
                ? { ...restrictedBranchWhere(), isActive: true }
                : { isActive: true },
            orderBy: { createdAt: "asc" }
        });
        if (!branch) throw new ApiError("No active branch found", 400);

        const partyNames = Array.from(new Set([
            String(dto.particulars || "").trim(),
            String(dto.accountName || "").trim(),
            String(dto.particulars || "")
                .replace(/\s*[-\u2013\u2014]?\s*\(?[DC]R\)?\s*$/i, "")
                .trim(),
            String(dto.accountName || "")
                .replace(/\s*[-\u2013\u2014]?\s*\(?[DC]R\)?\s*$/i, "")
                .trim()
        ].filter(Boolean)));

        let agency: { id: string; name: string; type: AgencyType } | null = await prisma.agency.findFirst({
            select: { id: true, name: true, type: true },
            where: {
                OR: partyNames.map(name => ({
                    name: { equals: name, mode: "insensitive" as const }
                }))
            }
        });
        if (!agency) {
            const normalizedNames = new Set(partyNames.map(normalizeImportedPartyName));
            const agencies = await prisma.agency.findMany({
                select: { id: true, name: true, type: true }
            });
            agency = agencies.find(item => normalizedNames.has(normalizeImportedPartyName(item.name)));
        }
        if (!agency) {
            throw new ApiError(
                `${isReceipt ? "Receipt" : "Payment"} party not found as an Agency: ${dto.particulars || dto.accountName}`,
                400
            );
        }

        const paymentThrough = this.paymentThroughFromRow(dto.particulars, dto.raw);
        return prisma.$transaction(async tx => {
            const voucherType = isReceipt
                ? VoucherType.RECEIPT
                : VoucherType.PAYMENT;
            const paymentLedger = await this.getImportedPaymentLedger(
                tx,
                branch.id,
                paymentThrough
            );
            if (!paymentLedger) {
                throw new ApiError(
                    `No active ${paymentThrough === PaymentType.CASH ? "Cash" : "Bank"} ledger found for branch`,
                    400
                );
            }

            const legacyExisting = await tx.journal.findFirst({
                where: { branchId: branch.id, serialNo: dto.sourceSerialNo },
                include: { voucher: true }
            });

            const partyLedger = isReceipt
                ? await LedgerService.getOrCreateCustomerLedger(tx, branch.id, agency.id)
                : await LedgerService.getOrCreateVendorLedger(tx, branch.id, agency.id);
            const journalDirection = isReceipt
                ? JournalDirection.INWARD
                : JournalDirection.OUTWARD;
            const importKey = this.journalRegisterImportKey(
                branch.id,
                dto,
                amount,
                journalDirection
            );
            const existingByImportKey = await tx.journal.findUnique({
                where: { importKey },
                include: { voucher: true }
            });
            if (existingByImportKey?.voucher?.voucherType === voucherType) {
                return { ...existingByImportKey, __importStatus: "skipped" as const };
            }

            // Do not reuse a legacy row merely because its Sr.No matches.
            // Sr.No values are reused between exported registers.
            const existing = legacyExisting &&
                String(legacyExisting.voucherNo || "") === String(dto.voucherNo || "") &&
                String(legacyExisting.sourceSheet || "") === String(dto.sourceSheet || "") &&
                Number(legacyExisting.sourceRow || 0) === Number(dto.sourceRow || 0)
                ? legacyExisting
                : null;
            const serialNo = existing
                ? existing.serialNo
                : await this.uniqueJournalSerialNo(tx, branch.id, dto);
            const partyHeadType = isReceipt ? "INWARD" : "OUTWARD";

            let partyHead = await tx.journalHead.findFirst({
                where: {
                    ledgerId: partyLedger.id,
                    name: { equals: agency.name, mode: "insensitive" },
                    type: partyHeadType
                }
            });
            if (!partyHead) {
                partyHead = await tx.journalHead.create({
                    data: {
                        name: agency.name,
                        headType: "SUBHEAD",
                        type: partyHeadType,
                        ledgerId: partyLedger.id
                    }
                });
            }

            const category = await tx.journalCategory.findFirst({
                where: {
                    name: { equals: agency.name, mode: "insensitive" },
                    journalHeadId: partyHead.id
                }
            }) || await tx.journalCategory.create({
                data: {
                    name: agency.name,
                    journalHeadId: partyHead.id,
                    isActive: true
                }
            });

            const journalData = {
                    branchId: branch.id,
                    agencyId: agency.id,
                    journalHeadId: partyHead.id,
                    categoryId: category.id,
                    serialNo,
                    voucherNo: dto.voucherNo || null,
                    sourceSheet: dto.sourceSheet,
                    sourceRow: dto.sourceRow,
                    importKey,
                    amount,
                    direction: journalDirection,
                    paymentMode: paymentThrough === PaymentType.CASH
                        ? PaymentMode.OFFLINE
                        : PaymentMode.ONLINE,
                    paymentThrough,
                    remarks: this.importedRemarks(dto),
                    journalDate: dto.date || new Date(),
                    status: JournalStatus.APPROVED,
                    createdById: actor?.id || null,
                    approvedById: actor?.id || null,
                    approvedAt: new Date()
            };
            const journal = existing
                ? await tx.journal.update({
                    where: { id: existing.id },
                    data: journalData
                })
                : await tx.journal.create({ data: journalData });

            const entries = isReceipt
                ? [
                    { ledgerId: paymentLedger.id, entryType: EntryType.DEBIT },
                    { ledgerId: partyLedger.id, entryType: EntryType.CREDIT }
                ]
                : [
                    { ledgerId: partyLedger.id, entryType: EntryType.DEBIT },
                    { ledgerId: paymentLedger.id, entryType: EntryType.CREDIT }
                ];

            const voucherData = {
                    voucherNo: dto.voucherNo || `IMP-${dto.sourceSerialNo}`,
                    voucherType,
                    sourceId: journal.id,
                    branchId: branch.id,
                    narration: this.importedRemarks(dto),
                    totalDebit: amount,
                    totalCredit: amount,
                    voucherDate: dto.date || new Date(),
                    entries: {
                        create: entries.map(entry => ({
                            ledgerId: entry.ledgerId,
                            branchId: branch.id,
                            entryType: entry.entryType,
                            amount,
                            narration: this.importedRemarks(dto)
                        }))
                    }
            };
            const voucher = existing?.voucher
                ? await tx.voucher.update({
                    where: { id: existing.voucher.id },
                    data: {
                        ...voucherData,
                        entries: {
                            deleteMany: {},
                            create: voucherData.entries.create
                        }
                    }
                })
                : await tx.voucher.create({ data: { ...voucherData, sourceId: journal.id } });

            await tx.journal.update({
                where: { id: journal.id },
                data: { voucherId: voucher.id }
            });

            await TransactionService.updatePersistentOutstanding(
                tx,
                agency.id,
                branch.id,
                amount,
                isReceipt ? OutstandingType.CREDIT : OutstandingType.DEBIT,
                "ADD"
            );

            await LedgerService.syncCachedBalance(tx, paymentLedger.id);
            await LedgerService.syncCachedBalance(tx, partyLedger.id);
            return tx.journal.findUnique({ where: { id: journal.id } });
        });
    }

    private static async getImportedPaymentLedger(
        client: any,
        branchId: string,
        paymentThrough: PaymentType
    ) {
        const category = paymentThrough === PaymentType.CASH
            ? LedgerType.CASH
            : LedgerType.BANK;
        const existing = await client.ledger.findFirst({
            where: { branchId, category, isActive: true },
            orderBy: { createdAt: "asc" }
        });
        if (existing) return existing;

        return LedgerService.getOrCreateLedger(client, {
            code: `${category === LedgerType.CASH ? "CASH" : "BANK"}-JOURNAL-${branchId.slice(0, 8).toUpperCase()}`,
            name: category === LedgerType.CASH ? "Cash-in-Hand" : "Bank Accounts",
            category,
            groupCode: category === LedgerType.CASH ? "CASH_IN_HAND" : "BANK_ACCOUNTS",
            nature: LedgerNature.DEBIT,
            branchId
        });
    }

    static isDebitCreditNoteImportRow(dto: JournalImportDTO) {
        const voucherType = this.normalizeDebitCreditNoteVoucherType(dto.voucherType);

        return [
            "INWARD DEBIT NOTE",
            "INWARD CREDIT NOTE",
            "OUTWARD DEBIT NOTE",
            "OUTWARD CREDIT NOTE"
        ].includes(voucherType);
    }

    private static normalizeDebitCreditNoteVoucherType(value: unknown) {
        const voucherType = String(value || "")
            .replace(/_/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .toUpperCase();

        // RCM debit notes are purchase-side inward debit notes in the
        // imported RCM register format.
        return voucherType === "RCM DEBIT NOTE"
            ? "INWARD DEBIT NOTE"
            : voucherType;
    }

    static isInwardDebitCreditNoteImportRow(dto: JournalImportDTO) {
        const voucherType = this.normalizeDebitCreditNoteVoucherType(dto.voucherType);

        return ["INWARD DEBIT NOTE", "INWARD CREDIT NOTE"].includes(voucherType);
    }

    static isCancelledTransactionImportRow(dto: JournalImportDTO) {
        return ["TAX INVOICE", "OUTWARD CREDIT NOTE"].includes(
            (dto.voucherType || "").trim().toUpperCase()
        ) &&
            /\bcancell?ed\b/i.test(dto.particulars || "");
    }

    static isCancelledOutwardCreditNoteImportRow(dto: JournalImportDTO) {
        return (dto.voucherType || "").trim().toUpperCase() === "OUTWARD CREDIT NOTE" &&
            /\bcancell?ed\b/i.test(dto.particulars || "");
    }

    static isStockJournalImportRow(dto: JournalImportDTO) {
        return /\bSTOCK\s+JOURNAL\b/i.test(String(dto.voucherType || ""));
    }

    static importJournalHeadName(dto: JournalImportDTO) {
        const particulars = String(dto.particulars || "")
            .replace(/\s+/g, " ")
            .trim()
            .toUpperCase();
        const accountName = String(dto.accountName || "")
            .replace(/\s+/g, " ")
            .trim()
            .toUpperCase();

        // Prefer Particulars, then Ledger / Account Name from hierarchical
        // extracts. Voucher type is only a fallback for malformed rows.
        return particulars || accountName || String(dto.voucherType || "JOURNAL")
            .replace(/\s+/g, " ")
            .trim()
            .toUpperCase();
    }

    static importJournalAmount(dto: JournalImportDTO) {
        const voucherType = String(dto.voucherType || "")
            .replace(/_/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .toUpperCase();

        // Payment vouchers credit the payment ledger, so use the imported
        // credit column as the voucher amount. Receipt vouchers use debit.
        if (["CASH PAYMENT", "BANK PAYMENT"].includes(voucherType)) {
            if (dto.creditAmount <= 0 || dto.debitAmount > 0) {
                throw new ApiError(
                    `${voucherType} must have only a positive Credit amount`,
                    400
                );
            }
            return dto.creditAmount;
        }

        if (["CASH RECEIPT", "BANK RECEIPT"].includes(voucherType)) {
            if (dto.debitAmount <= 0 || dto.creditAmount > 0) {
                throw new ApiError(
                    `${voucherType} must have only a positive Debit amount`,
                    400
                );
            }
            return dto.debitAmount;
        }

        return dto.debitAmount > 0
            ? dto.debitAmount
            : dto.creditAmount;
    }

    private static paymentThroughFromRow(
        particulars?: string,
        raw?: Record<string, any>
    ): PaymentType {
        const text = [
            particulars,
            ...Object.entries(raw || {})
                .filter(([key]) => /payment|mode|through|account|cash|bank/i.test(key))
                .map(([, value]) => String(value || ""))
        ].join(" ");

        const explicitlyBank = /\b(?:BANK|CHEQUE|CHQ|NEFT|RTGS|IMPS)\b/i.test(text);

        return /\bCASH\b/i.test(text) && !explicitlyBank
            ? PaymentType.CASH
            : PaymentType.BANK_DEPOSIT;
    }

    private static agencyCache =
        new Map<string, any>();

    private static branchCache =
        new Map<string, any>();

    private static productCache =
        new Map<string, any>();

    private static journalHeadCache =
        new Map<string, any>();

    private static productLocks =
        new Map<string, Promise<any>>();

    static clearCache() {

        this.agencyCache.clear();

        this.branchCache.clear();

        this.productCache.clear();

        this.journalHeadCache.clear();

    }

    /**
     * Sales-import-only product bootstrap for scrap rows.
     * The lookup is intentionally case-insensitive and idempotent so a
     * repeated import reuses the same product instead of creating another.
     */
    static async ensureScrapDrumsProduct(branchId?: string) {
        const cacheKey = "SCRAP DRUM";

        if (this.productCache.has(cacheKey)) {
            return this.productCache.get(cacheKey);
        }

        const existing = await prisma.product.findFirst({
            where: {
                OR: [
                    { name: { equals: "SCRAP DRUM", mode: "insensitive" } },
                    { name: { equals: "SCRAP DRUMS", mode: "insensitive" } }
                ],
                isActive: true
            }
        });

        const product = existing
            ? await prisma.product.update({
                where: { id: existing.id },
                data: {
                    baseUnit: ProductUnit.NOS,
                    operationalUnit: ProductUnit.NOS,
                    density: 1
                }
            })
            : await prisma.product.create({
            data: {
                name: "SCRAP DRUM",
                density: 1,
                baseUnit: ProductUnit.NOS,
                operationalUnit: ProductUnit.NOS,
                sellPricePerUnit: 0,
                sellPriceLTR: null,
                minimumStockKG: null,
                openingStockKG: 0,
                applicableGST: 0,
                isActive: true
            }
        });

        await assignImportedProduct(prisma, product.id, branchId);
        this.productCache.set(cacheKey, product);
        return product;
    }

    private static isScrapDrumsProduct(name?: string) {
        return /\bSCRAP\s+DRUMS?\b/i.test(String(name || ""));
    }

    private static async ensureScrapDrumsStock(
        branchId: string,
        productId: string,
        quantity: number,
        invoiceNo: string,
        transactionDate?: Date
    ) {
        const batchNo = `SCRAP-SALE-IMPORT-${invoiceNo || "UNKNOWN"}`
            .replace(/[^A-Z0-9-]/gi, "-");
        const existing = await prisma.inventoryBatch.findUnique({
            where: { branchId_productId_batchNo: { branchId, productId, batchNo } }
        });
        const available = Number(existing?.availableQtyKG || 0);
        const shortage = Math.max(Number(quantity || 0) - available, 0);

        if (shortage > 0) {
            await InventoryService.addStock(prisma, {
                branchId,
                productId,
                batchNo,
                quantity: shortage,
                unit: ProductUnit.NOS,
                purchasePrice: 0,
                transactionDate
            });
        }
    }

    private static normalizeProductName(name: string): string {

        const hsn =
            name.match(/\((\d{4,8})\)/)?.[1]
            ?? name.match(/\b(\d{4,8})\b/)?.[1];

        let normalized =
            String(name ?? "")

                .toUpperCase()

                .replace(/\(\d{4,8}\)/g, "")

                .replace(/\s*[-–]\s*(KG|KGS|LTR|LTRS|MT|MTS)\b/gi, "")

                .replace(/\b(KG|KGS|LTR|LTRS|MT|MTS)\b/gi, "")

                .replace(/\s+/g, " ")

                .trim();

        if (hsn && !normalized.endsWith(hsn)) {

            normalized += ` - ${hsn}`;

        }

        return normalized;

    }

    private static normalizeProductBaseName(name: string): string {

        return String(name ?? "")
            .toUpperCase()
            .replace(/\(\d{4,8}\)/g, "")
            .replace(/\b\d{4,8}\b/g, "")
            .replace(/\s*[-–]\s*(KG|KGS|LTR|LTRS|LITER|LITERS|LITRE|LITRES|MT|MTS)\b/gi, "")
            .replace(/\b(KG|KGS|LTR|LTRS|LITER|LITERS|LITRE|LITRES|MT|MTS)\b/gi, "")
            .replace(/\s*-\s*$/g, "")
            .replace(/\s+/g, " ")
            .trim();

    }

    /**
     * Product-master rows represent distinct catalog products even when
     * their names differ only by unit or HSN text. Keep the source label
     * intact for product-master imports; the sales-import normalizer above is
     * intentionally not used here.
     */
    private static normalizeProductMasterName(name: string): string {
        return String(name ?? "")
            .replace(/\s+/g, " ")
            .trim();
    }

    private static canonicalizeProductName(name: string): string {

        const hsn =
            String(name ?? "").match(/\((\d{4,8})\)/)?.[1]
            ?? String(name ?? "").match(/\b(\d{4,8})\b/)?.[1];

        let canonical = String(name ?? "")
            .toUpperCase()
            .replace(/[–—−]/g, "-")
            .replace(/\(\d{4,8}\)/g, "")
            .replace(/\b(LTRS?|LITERS?|LITRES?)\b/gi, "LITER")
            .replace(/\s*-\s*/g, " - ")
            .replace(/\s+/g, " ")
            .replace(/\s*-\s*$/g, "")
            .trim();

        if (hsn && !canonical.endsWith(hsn)) {
            canonical += ` - ${hsn}`;
        }

        return canonical;

    }

    // for agency master import only 
    static async resolveOrCreateAgencyMaster(
        dto: AgencyImportDTO
    ) {

        const cacheKey =
            dto.agencyName
                .trim()
                .toLowerCase();

        if (this.agencyCache.has(cacheKey)) {

            return this.agencyCache.get(cacheKey);

        }

        const agency =
            await prisma.agency.findFirst({

                where: {

                    name: {

                        equals: dto.agencyName.trim(),

                        mode: "insensitive"

                    }

                }

            });

        const resolvedAgency = agency
            ? agency.type === AgencyType.BOTH || agency.type === dto.type
                ? agency
                : await prisma.agency.update({
                    where: { id: agency.id },
                    data: { type: AgencyType.BOTH }
                })
            : await prisma.agency.create({
                data: {
                    name: dto.agencyName.trim(),
                    type: dto.type
                }
            });
        await assignImportedAgency(prisma, resolvedAgency);

        if (dto.openingBalance != null || dto.openingBalanceDebit != null || dto.openingBalanceCredit != null) {
            const ledgerCategories = dto.type === AgencyType.VENDOR
                ? [LedgerType.VENDOR]
                : dto.type === AgencyType.CLIENT
                    ? [LedgerType.CUSTOMER]
                    : [LedgerType.CUSTOMER, LedgerType.VENDOR];

            let ledgers = await prisma.ledger.findMany({
                where: {
                    agencyId: resolvedAgency.id,
                    category: { in: ledgerCategories }
                }
            });

            // Agency-master imports do not carry a branch column. A new
            // party ledger can be created safely only for a single branch.
            if (ledgers.length === 0) {
                const activeBranches = await prisma.branch.findMany({
                    where: { isActive: true },
                    select: { id: true },
                    take: 2
                });

                if (activeBranches.length !== 1) {
                    throw new ApiError(
                        `Cannot assign opening balance for '${dto.agencyName}' without a branch-specific ledger`,
                        400
                    );
                }

                await prisma.$transaction(tx =>
                    LedgerService.ensureAgencyLedgers(
                        tx,
                        resolvedAgency.id,
                        [activeBranches[0].id],
                        dto.type
                    )
                );

                ledgers = await prisma.ledger.findMany({
                    where: {
                        agencyId: resolvedAgency.id,
                        category: { in: ledgerCategories }
                    }
                });
            }

            const explicitOpeningDebit = Number(dto.openingBalanceDebit || 0);
            const explicitOpeningCredit = Number(dto.openingBalanceCredit || 0);
            const hasExplicitOpeningSide = explicitOpeningDebit !== 0 || explicitOpeningCredit !== 0;
            const genericOpening = Number(dto.openingBalance || 0);
            await Promise.all(ledgers.map(ledger => {
                const openingDebit = hasExplicitOpeningSide
                    ? explicitOpeningDebit
                    : ledger.nature === LedgerNature.DEBIT ? genericOpening : 0;
                const openingCredit = hasExplicitOpeningSide
                    ? explicitOpeningCredit
                    : ledger.nature === LedgerNature.CREDIT ? genericOpening : 0;

                return prisma.ledger.update({
                    where: { id: ledger.id },
                    data: {
                        openingBalance: Math.abs(openingDebit - openingCredit),
                        openingDebit,
                        openingCredit,
                        openingBalanceDate: dto.openingBalanceDate
                            ? new Date(dto.openingBalanceDate)
                            : undefined
                    }
                });
            }));

            // `currentBalance` is a cache of opening plus posted entries.
            // Recalculate it after changing the opening rather than replacing
            // it with the opening value alone.
            await Promise.all(ledgers.map(async ledger => {
                const balance = await LedgerService.calculateLedgerBalance(ledger.id);
                await prisma.ledger.update({
                    where: { id: ledger.id },
                    data: { currentBalance: balance.closingBalance }
                });
            }));
        }

        this.agencyCache.set(cacheKey, resolvedAgency);

        return resolvedAgency;

    }

    static async resolveOrCreateAgency(dto: GroupedVoucherDTO, type: AgencyType, branchId?: string) {

        const cacheKey =
            dto.agencyGSTIN?.trim()
            || dto.agencyName?.trim().toLowerCase();

        if (
            cacheKey &&
            this.agencyCache.has(cacheKey)
        ) {

            return this.agencyCache.get(cacheKey);

        }

        if (dto.agencyGSTIN?.trim()) {

            const agency = await prisma.agency.findFirst({
                where: {
                    gstin: dto.agencyGSTIN.trim()
                }
            });

            if (agency) {

                const updateData: any = {};

                // Upgrade type if needed
                if (
                    agency.type !== AgencyType.BOTH &&
                    agency.type !== type
                ) {
                    updateData.type = AgencyType.BOTH;
                }

                // Fill missing GST/PAN
                if (!agency.gstin && dto.agencyGSTIN) {
                    updateData.gstin = dto.agencyGSTIN;
                }

                if (!agency.panNo && dto.agencyPAN) {
                    updateData.panNo = dto.agencyPAN;
                }

                if (Object.keys(updateData).length > 0) {

                    const updated = await prisma.agency.update({
                        where: {
                            id: agency.id
                        },
                        data: updateData
                    });

                    this.agencyCache.set(cacheKey!, updated);

                    return updated;
                }

                this.agencyCache.set(cacheKey!, agency);

                return agency;
            }
        }
        const address =
            await this.parseAddress(
                dto.agencyAddress
            );

        if (
            !address.stateCode &&
            dto.agencyGSTIN?.length >= 2
        ) {

            address.stateCode =
                dto.agencyGSTIN.substring(0,2);

        }

        if (
            !address.state &&
            address.stateCode
        ) {

            const states =
                await LocationService.getIndianStates();

            const state =
                states.find(
                    x =>
                        x.stateCode ===
                        address.stateCode
                );

            if(state){

                address.state =
                    state.name;

            }

        }

        if (dto.agencyName?.trim()) {

            const agency = await prisma.agency.findFirst({
                where: {
                    name: {
                        equals: dto.agencyName.trim(),
                        mode: "insensitive"
                    }
                }
            });

            if (agency) {

                const updateData: any = {};

                if (
                    agency.type !== AgencyType.BOTH &&
                    agency.type !== type
                ) {
                    updateData.type = AgencyType.BOTH;
                }

                if (!agency.gstin && dto.agencyGSTIN) {
                    updateData.gstin = dto.agencyGSTIN;
                }

                if (!agency.panNo && dto.agencyPAN) {
                    updateData.panNo = dto.agencyPAN;
                }

                if (
                    !agency.addressLine1 &&
                    dto.agencyAddress
                ) {
                    updateData.addressLine1 = address.addressLine1;
                    updateData.addressLine2 = address.addressLine2;
                    updateData.city = address.city;
                    updateData.state = address.state;
                    updateData.stateCode = address.stateCode;
                    updateData.pinCode = address.pinCode;
                    updateData.email = address.email;
                }


                if (Object.keys(updateData).length > 0) {

                    const updated = await prisma.agency.update({
                        where: {
                            id: agency.id
                        },
                        data: updateData
                    });

                    this.agencyCache.set(cacheKey!, updated);

                    return updated;
                }

                this.agencyCache.set(cacheKey!, agency);

                return agency;
            }
        }

        let created;

        try {

            created = await prisma.agency.create({

                data: {

                    name: dto.agencyName!,

                    gstin: dto.agencyGSTIN,

                    panNo: dto.agencyPAN,

                    addressLine1: address.addressLine1,
                    addressLine2: address.addressLine2,
                    city: address.city,
                    state: address.state,
                    stateCode: address.stateCode,
                    pinCode: address.pinCode,
                    email: address.email,

                    type

                }

            });

        }
        catch {

            created = await prisma.agency.findFirst({

                where: {

                    gstin: dto.agencyGSTIN

                }

            });

        }

        if (created) {
            await assignImportedAgency(prisma, created, branchId);
        }

        this.agencyCache.set(
            cacheKey!,
            created
        );

        return created;

    }


    static async resolveOrCreateBranch(
        dto: GroupedVoucherDTO,
        createIfMissing = true
    ) {
        // A single-branch user always imports into their own branch.
        const ownBranchId = restrictedBranchId();
        if (ownBranchId) {
            return prisma.branch.findUniqueOrThrow({ where: { id: ownBranchId } });
        }
        const ownBranchIds = restrictedBranchIds();
        if (ownBranchIds.length > 1) {
            if (!dto.branchName?.trim()) {
                throw new ApiError("Branch missing in Excel.", 400);
            }
            const branch = await prisma.branch.findFirst({
                where: {
                    id: { in: ownBranchIds },
                    isActive: true,
                    name: { equals: dto.branchName.trim(), mode: "insensitive" },
                },
            });
            if (!branch) throw new ApiError("You do not have access to this branch", 403);
            return branch;
        }

        if (!dto.branchName?.trim()) {
            throw new ApiError(
                "Branch missing in Excel.",
                400
            );
        }

        const branchName = dto.branchName
            .trim()
            .replace(
                /\s*\(from\s+\d{1,2}-[A-Za-z]{3}-\d{2,4}\)\s*$/i,
                ""
            )
            .replace(
                /\s*-\s*\d{2,4}\s*-\s*\d{2,4}\s*$/i,
                ""
            )
            .replace(/\s+/g, " ")
            .trim();

        const cacheKey = branchName.toLowerCase();

        if (
            this.branchCache.has(cacheKey)
        ) {

            return this.branchCache.get(cacheKey);

        }

        if (!branchName) {
            throw new ApiError(
                "Branch missing in Excel.",
                400
            );
        }

        const address =
            await this.parseAddress(
                dto.branchAddress
            );

        const existing =
            await prisma.branch.findFirst({

                where: {

                    name: {

                        equals: branchName,

                        mode: "insensitive"

                    }

                }

            });

        if (existing) {

            const updateData: any = {};

            if (
                !existing.addressLine1 &&
                dto.branchAddress
            ) {

                updateData.addressLine1 =
                    updateData.addressLine1 = address.addressLine1;
                    updateData.addressLine2 = address.addressLine2;
                    updateData.city = address.city;
                    updateData.state = address.state;
                    updateData.stateCode = address.stateCode;
                    updateData.pinCode = address.pinCode;

            }

            if (Object.keys(updateData).length > 0) {

                const updated = await prisma.branch.update({

                    where: {
                        id: existing.id
                    },

                    data: updateData

                });

                this.branchCache.set(cacheKey, updated);

                return updated;

            }
            this.branchCache.set(cacheKey, existing);

            return existing;

        }

        if (!createIfMissing) {
            throw new ApiError(
                `Branch not found in master: ${branchName}`,
                404
            );
        }

        let created;

        try {

            created = await prisma.branch.create({

                data: {

                    name: branchName,

                    code: branchName
                        .replace(/\s+/g, "_")
                        .toUpperCase(),

                    addressLine1: address.addressLine1,
                    addressLine2: address.addressLine2,
                    city: address.city,
                    state: address.state,
                    stateCode: address.stateCode,
                    pinCode: address.pinCode

                }

            });

        }
        catch {

            created = await prisma.branch.findFirst({

                where: {

                    code: branchName
                        .replace(/\s+/g, "_")
                        .toUpperCase()

                }

            });

        }

        this.branchCache.set(
            cacheKey,
            created
        );

        return created;


    }

    static async resolveProduct(
        dto: ExcelRowDTO,
        branchId?: string
    ) {

        if (this.isScrapDrumsProduct(dto.particulars)) {
            return this.ensureScrapDrumsProduct(branchId);
        }

        const normalizedName =
            this.normalizeProductName(dto.particulars!);

        const cacheKey =
            dto.hsnNo
                ? `${dto.hsnNo}_${normalizedName}`
                : normalizedName;

        const canonicalName =
            this.canonicalizeProductName(dto.particulars!);

        if (this.productCache.has(cacheKey)) {

            console.log("[IMPORT_PRODUCT_CACHE]", {
                voucherNo: dto.voucherNo,
                particulars: dto.particulars,
                rawQuantity: dto.raw?.quantity,
                quantity: dto.quantity,
                rawRate: dto.raw?.rate,
                unit: dto.unit,
                cacheKey,
                productId: this.productCache.get(cacheKey)?.id,
                cacheHit: true
            });

            return this.productCache.get(cacheKey);

        }

        const exactProducts = await prisma.product.findMany({
            where: {
                OR: [
                    {
                        name: {
                            equals: dto.particulars,
                            mode: "insensitive"
                        }
                    },
                    {
                        name: {
                            equals: normalizedName,
                            mode: "insensitive"
                        }
                    }
                ]
            }
        });

        let product = exactProducts.find(candidate =>
            !dto.hsnNo || !candidate.hsnNo || candidate.hsnNo === dto.hsnNo
        ) || null;

        if (!product) {
            const candidates = await prisma.product.findMany({
                where: dto.hsnNo ? { hsnNo: dto.hsnNo } : undefined
            });

            product = candidates.find(candidate =>
                this.canonicalizeProductName(candidate.name) ===
                canonicalName &&
                (!dto.hsnNo ||
                    !candidate.hsnNo ||
                    candidate.hsnNo === dto.hsnNo)
            ) || null;
        }

        if (!product) {
            product = await prisma.product.create({
                data: {
                    name: canonicalName || String(dto.particulars || "").trim(),
                    hsnNo: dto.hsnNo,
                    applicableGST: Number(dto.gstPercent || 0),
                    baseUnit: (dto.unit as ProductUnit) || ProductUnit.KG,
                    operationalUnit: (dto.unit as ProductUnit) || ProductUnit.KG,
                    sellPricePerUnit: Number(dto.rate || 0)
                }
            });
            await assignImportedProduct(prisma, product.id, branchId);
        }

        this.productCache.set(
            cacheKey,
            product
        );

        console.log("[IMPORT_PRODUCT_CACHE]", {
            voucherNo: dto.voucherNo,
            particulars: dto.particulars,
            rawQuantity: dto.raw?.quantity,
            quantity: dto.quantity,
            rawRate: dto.raw?.rate,
            unit: dto.unit,
            cacheKey,
            productId: product.id,
            cacheHit: false
        });

        return product;

    }

    // for product master import entry only
    static async resolveOrCreateProductMaster(
        branchId: string,
        dto: ProductImportDTO
    ) {
        // Validate before cache lookup so invalid repeated rows cannot be skipped.
        const density = assertPositiveDensity(dto.density ?? 1);

        const normalizedName =
            this.normalizeProductMasterName(
                dto.productName
            );

        const cacheKey = normalizedName.toUpperCase();

        if (this.productCache.has(cacheKey)) {
            return this.productCache.get(cacheKey);
        }

        const hasOpeningBalance =
            dto.openingStockKG != null &&
            dto.openingStockKG > 0;

        const openingKG =
            hasOpeningBalance
                ? Number(dto.openingStockKG)
                : 0;

        const openingLTR = openingKG / density;

        return await prisma.$transaction(async tx => {

            /*
            ==========================================
            PRODUCT
            ==========================================
            */

            let product =
                await tx.product.findFirst({

                    where: {

                        OR: [

                            {
                                name: {
                                    equals: dto.productName,
                                    mode: "insensitive"
                                }
                            },

                            {
                                name: {
                                    equals: normalizedName,
                                    mode: "insensitive"
                                }
                            }

                        ]

                    }

                });

            if (!product) {

                product =
                    await tx.product.create({

                        data: {

                            name: dto.productName.trim(),

                            density,

                            openingStockKG: openingKG,

                            baseUnit: ProductUnit.KG,

                            operationalUnit: ProductUnit.KG,

                            sellPricePerUnit:
                                dto.sellPrice ?? 0,

                            sellPriceLTR:
                                dto.sellPrice && density
                                    ? Number(
                                        (
                                            dto.sellPrice *
                                            density
                                        ).toFixed(2)
                                    )
                                    : null,

                            minimumStockKG:
                                hasOpeningBalance
                                    ? openingKG
                                    : null,

                            hsnNo:
                                dto.hsn?.trim(),

                            applicableGST: 0

                        }

                    });
            }
            else {

                    const updateData: any = {

                        name: dto.productName.trim(),
                        density,

                        sellPricePerUnit:
                            dto.sellPrice ??
                            product.sellPricePerUnit,

                        sellPriceLTR:
                            dto.sellPrice
                                ? Number(
                                    (
                                        dto.sellPrice *
                                        density
                                    ).toFixed(2)
                                )
                                : product.sellPriceLTR,

                        hsnNo:
                            dto.hsn ??
                            product.hsnNo

                    };

                    if (hasOpeningBalance) {
                        updateData.openingStockKG = openingKG;
                        updateData.minimumStockKG = openingKG;
                    }

                    product =
                        await tx.product.update({
                        where: {
                            id: product.id
                        },

                        data: updateData
                    });
            }

            await assignImportedProduct(tx, product.id, branchId);

            /*
            ==========================================
            INVENTORY
            ==========================================
            */

            const inventory =
                await tx.inventory.findUnique({

                    where: {

                        branchId_productId: {

                            branchId,

                            productId: product.id

                        }

                    }

                });

            if (!inventory) {

                await tx.inventory.create({

                    data: {

                        branchId,

                        productId: product.id,

                        currentStockKG: openingKG,

                        currentStockLTR: openingLTR

                    }

                });

            }
            else {

                await tx.inventory.update({

                    where: {
                        id: inventory.id
                    },

                    data: {

                        currentStockKG: openingKG,

                        currentStockLTR: openingLTR

                    }

                });

            }

            /*
            ==========================================
            OPENING BATCH
            ==========================================
            */

            const batchNo =
                dto.batchNo?.trim()
                || `OPENING-${product.id}`;

            let batch =
                await tx.inventoryBatch.findFirst({

                    where: {

                        branchId,

                        productId: product.id,

                        batchNo

                    }

                });

            if (!batch) {

                batch =
                    await tx.inventoryBatch.create({

                        data: {

                            branchId,

                            productId: product.id,

                            batchNo,

                            purchasePrice: 0,

                            availableQtyKG: openingKG,

                            availableQtyLTR: openingLTR,

                            isActive: true

                        }

                    });

            }
            else {

                batch =
                    await tx.inventoryBatch.update({

                        where: {
                            id: batch.id
                        },

                        data: {

                            availableQtyKG: openingKG,

                            availableQtyLTR: openingLTR

                        }

                    });

            }

            /*
            ==========================================
            PRODUCT LEDGER
            ==========================================
            */

            let ledger =
                await tx.productLedger.findUnique({

                    where: {

                        productId: product.id

                    }

                });

            if (!ledger) {

                ledger =
                    await tx.productLedger.create({

                        data: {

                            code: `PROD-${product.id.substring(0, 8)}`,

                            product: {

                                connect: {

                                    id: product.id

                                }

                            }

                        }

                    });

            }

            /*
            ==========================================
            OPENING ENTRY
            ==========================================
            */

            const openingEntry =
                await tx.productLedgerEntry.findFirst({

                    where: {

                        productLedgerId: ledger.id,

                        movementType: "OPENING_BALANCE",

                        batchId: batch.id

                    }

                });

            if (!openingEntry) {

               await tx.productLedgerEntry.create({
                    data: {
                        productLedger: {
                            connect: {
                                id: ledger.id
                            }
                        },

                        movementType: "OPENING_BALANCE",

                        direction: "CREDIT",

                        quantityKG: openingKG,

                        quantityLTR: openingLTR,

                        unit: ProductUnit.KG,

                        branch: {
                            connect: {
                                id: branchId
                            }
                        },

                        batch: {
                            connect: {
                                id: batch.id
                            }
                        },

                        batchNo: batch.batchNo,

                        invoiceNo: "OPENING STOCK",

                        unitCost: 0,

                        totalCost: 0,

                        entryDate:
                            typeof dto.date === "string"
                                ? ExcelImportService.toDate(dto.date) ?? new Date()
                                : dto.date ?? new Date(),

                        remarks:
                            `Opening Stock Import - ${batch.batchNo}`

                    }
                });

            }

            this.productCache.set(
                cacheKey,
                product
            );

            return product;

        });

    }

    static async resolveOrCreateProduct(
        dto: ExcelRowDTO,
        branchId?: string
    ) {

        const normalizedName =
            this.normalizeProductName(dto.particulars!);

        const normalizedBaseName =
            this.normalizeProductBaseName(dto.particulars!);

        const cacheKey =
            dto.hsnNo
                ? `${dto.hsnNo}_${normalizedName}`
                : normalizedName;

        if (this.productLocks.has(cacheKey)) {
           return await this.productLocks.get(cacheKey);
        }

        if (this.productCache.has(cacheKey)) {
            return this.productCache.get(cacheKey);
        }

        const lock = (async () => {

            if (dto.hsnNo) {

                const product =
                    await prisma.product.findFirst({

                        where: {

                            hsnNo: dto.hsnNo,

                            OR: [

                                {
                                    name: {

                                        contains: normalizedName,

                                        mode: "insensitive"

                                    }
                                },

                                {
                                    name: {

                                        contains: normalizedBaseName,

                                        mode: "insensitive"

                                    }
                                }

                            ]

                        }

                    });

                if (product) {

                    this.productCache.set(
                        cacheKey,
                        product
                    );

                    return product;

                }

            }

            const baseNameProduct =
                await prisma.product.findFirst({

                    where: {

                        name: {

                            contains: normalizedBaseName,

                            mode: "insensitive"

                        }

                    }

                });

            if (baseNameProduct) {

                this.productCache.set(
                    cacheKey,
                    baseNameProduct
                );

                return baseNameProduct;

            }

            const product =
                await prisma.product.findFirst({

                    where: {

                        OR: [

                            {

                                name: {

                                    equals: dto.particulars,

                                    mode: "insensitive"

                                }

                            },

                            {

                                name: {

                                    equals: normalizedName,

                                    mode: "insensitive"

                                }

                            }

                        ]

                    }

                });

            if (product) {

                const updateData: any = {};

                if (
                    !product.hsnNo &&
                    dto.hsnNo
                ) {

                    updateData.hsnNo =
                        dto.hsnNo;

                }

                if (
                    !product.sellPricePerUnit &&
                    dto.rate
                ) {

                    updateData.sellPricePerUnit =
                        dto.rate;

                }

                if (
                    !product.applicableGST &&
                    dto.gstPercent
                ) {

                    updateData.applicableGST =
                        dto.gstPercent;

                }

                if(dto?.disclaimer) {
                    updateData.disclaimer =
                        dto.disclaimer;
                }

                const finalProduct =
                    Object.keys(updateData).length > 0

                        ? await prisma.product.update({

                            where: {

                                id: product.id

                            },

                            data: updateData

                        })

                        : product;

                this.productCache.set(
                    cacheKey,
                    finalProduct
                );

                return finalProduct;

            }

            const created =
                await prisma.product.create({

                    data: {

                        name: this.canonicalizeProductName(
                            dto.particulars!
                        ),

                        disclaimer: dto.disclaimer,

                        hsnNo: dto.hsnNo,

                        applicableGST: dto.gstPercent,

                        baseUnit:
                            dto.unit as ProductUnit,

                        operationalUnit:
                            dto.unit as ProductUnit,

                        sellPricePerUnit:
                            dto.rate

                    }

                });

            await assignImportedProduct(prisma, created.id, branchId);

            this.productCache.set(
                cacheKey,
                created
            );

            return created;

        })();


        this.productLocks.set(
            cacheKey,
            lock
        );

        try {
            return await lock;
        }
        finally {
            this.productLocks.delete(
                cacheKey
            );

        }
    }

    private static async parseAddress(
        address?: string
    ): Promise<ParsedAddressDTO> {

        if (!address?.trim()) {
            return {};
        }

        const result: ParsedAddressDTO = {};

        let value = address
            .replace(/\r/g, "")
            .replace(/\n/g, ",")
            .replace(/,+/g, ",")
            .replace(/\s+/g, " ")
            .trim();

        /**
         * Email
         */
        const email =
            value.match(
                /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i
            )?.[0];

        if (email) {

            result.email = email;

            value = value.replace(email, "");

            value = value.replace(
                /E-?Mail\s*:?/ig,
                ""
            );
        }

        /**
         * Pincode
         */

        const pin =
            value.match(/\b\d{6}\b/)?.[0];

        if (pin) {

            result.pinCode = pin;

        }

        /**
         * State
         */

        const states =
            await LocationService.getIndianStates();

        for (const state of states) {

            const regex =
                new RegExp(
                    state.name,
                    "i"
                );

            if (regex.test(value)) {

                result.state =
                    state.name;

                result.stateCode =
                    state.stateCode;

                break;

            }

        }

        /**
         * Split
         */

        const parts =
            value
                .split(",")
                .map(v => v.trim())
                .filter(Boolean);

        result.addressLine1 =
            parts.slice(0, 2).join(", ");

        if (parts.length > 2) {

            result.addressLine2 =
                parts
                    .slice(2, parts.length - 1)
                    .join(", ");

        }

        /**
         * Guess city
         */

        if (result.state) {

            const state =
                states.find(
                    s =>
                        s.name ===
                        result.state
                );

            if (state) {

                const cities =
                    await LocationService.getCitiesByState(
                        state.isoCode
                    );

                for (const city of cities) {

                    if (
                        value
                            .toLowerCase()
                            .includes(
                                city.name.toLowerCase()
                            )
                    ) {

                        result.city =
                            city.name;

                        break;

                    }

                }

            }

        }

        if (!result.state && result.stateCode) {

            const states =
                await LocationService.getIndianStates();

            const state =
                states.find(
                    x => x.stateCode === result.stateCode
                );

            if (state) {

                result.state = state.name;

            }
        }

        if (!result.city && result.state) {

            const states =
                await State.getStatesOfCountry("IN");

            const state =
                states.find(
                    s =>
                        s.name.toUpperCase() ===
                        result.state!.toUpperCase()
                );

            if (state) {

                const cities =
                    City.getCitiesOfState(
                        "IN",
                        state.isoCode
                    );

                if (cities.length) {

                    result.city =
                        cities[0].name;

                }
            }
        }

        return result;

    }

    static async resolveBatchFIFO(
        branchId: string,
        productId: string,
        quantity: number,
        unit: ProductUnit,
        reservedByBatch: Map<string, number> = new Map(),
        productName?: string,
        allowInsufficientStock = false
    ) {

        let remainingQty = quantity;

        const allocations: {

            batchId: string;

            quantity: number;

        }[] = [];

        let batches =
            await prisma.inventoryBatch.findMany({

                where: {

                    branchId,

                    productId,

                    isActive: true,

                    ...(allowInsufficientStock
                        ? {}
                        : (unit === ProductUnit.KG || unit === ProductUnit.MT || unit === ProductUnit.NOS)
                        ? {
                            availableQtyKG: {
                                gt: 0
                            }
                        }
                        : {
                            availableQtyLTR: {
                                gt: 0
                            }
                        })

                },

                orderBy: {

                    createdAt: "asc"

                }

            });

        if (allowInsufficientStock && batches.length === 0) {
            const fallbackBatch = await prisma.inventoryBatch.create({
                data: {
                    branchId,
                    productId,
                    batchNo: `NEGATIVE-STOCK-${productId}-${Date.now()}`,
                    purchasePrice: 0,
                    availableQtyKG: 0,
                    availableQtyLTR: 0,
                    isActive: true
                }
            });

            batches = [fallbackBatch];
        }

        for (const batch of batches) {

            if (remainingQty <= 0)
                break;

            const availableInDatabase = Number(

                unit === ProductUnit.KG || unit === ProductUnit.MT || unit === ProductUnit.NOS
                    ? batch.availableQtyKG
                    : batch.availableQtyLTR

            );

            // Stock is not deducted until the sale is created. Reserve
            // earlier allocations from this voucher during FIFO resolution.
            const available =
                availableInDatabase -
                (reservedByBatch.get(batch.id) || 0);

            if (available <= 0 && !allowInsufficientStock)
                continue;

            const allocateQty =
                Math.min(
                    remainingQty,
                    Math.max(available, 0)
                );

            if (allocateQty <= 0)
                continue;

            allocations.push({

                batchId: batch.id,

                quantity: allocateQty

            });

            remainingQty -= allocateQty;

        }

        if (remainingQty > 0) {

            if (allowInsufficientStock && batches.length > 0) {
                const fallbackBatch = batches[batches.length - 1];

                allocations.push({
                    batchId: fallbackBatch.id,
                    quantity: remainingQty
                });

                remainingQty = 0;
            }
        }

        if (remainingQty > 0) {

            throw new ApiError(

                `Insufficient stock for Product ${productName || productId}. Remaining Qty ${remainingQty}`,

                400

            );

        }

        return allocations;

    }

    private static async ensureSyntheticOpeningStock(
        branchId: string,
        product: any,
        quantityKG: number,
        voucher: GroupedVoucherDTO
    ) {
        const quantity = Math.round(Number(quantityKG || 0) * 1000) / 1000;
        if (!Number.isFinite(quantity) || quantity <= 0) {
            throw new ApiError(
                `Invalid scrap opening quantity for voucher ${voucher.voucherNo}`,
                400
            );
        }

        return prisma.$transaction(async tx => {
            await tx.product.update({
                where: { id: product.id },
                data: { openingStockKG: { increment: quantity } }
            });

            const inventory = await tx.inventory.findUnique({
                where: { branchId_productId: { branchId, productId: product.id } }
            });
            if (inventory) {
                await tx.inventory.update({
                    where: { id: inventory.id },
                    data: { currentStockKG: { increment: quantity } }
                });
            } else {
                await tx.inventory.create({
                    data: { branchId, productId: product.id, currentStockKG: quantity, currentStockLTR: 0 }
                });
            }

            const batchNo = `SCRAP-OPENING-${voucher.voucherNo}`;
            const batch = await tx.inventoryBatch.create({
                data: {
                    branchId,
                    productId: product.id,
                    batchNo,
                    purchasePrice: 0,
                    availableQtyKG: quantity,
                    availableQtyLTR: 0,
                    isActive: true
                }
            });

            let ledger = await tx.productLedger.findUnique({ where: { productId: product.id } });
            if (!ledger) {
                ledger = await tx.productLedger.create({
                    data: { code: `PROD-${product.id.substring(0, 8)}`, productId: product.id }
                });
            }

            await tx.productLedgerEntry.create({
                data: {
                    productLedgerId: ledger.id,
                    movementType: "OPENING_BALANCE",
                    direction: "CREDIT",
                    quantityKG: quantity,
                    quantityLTR: 0,
                    unit: ProductUnit.KG,
                    branchId,
                    batchId: batch.id,
                    batchNo,
                    invoiceNo: "OPENING STOCK",
                    unitCost: 0,
                    totalCost: 0,
                    entryDate: voucher.voucherDate || new Date(),
                    remarks: `Automatic scrap opening stock - ${voucher.voucherNo}`
                }
            });

            return batch;
        });
    }

    static async buildPurchasePayload(
        voucher: GroupedVoucherDTO
    ): Promise<any> {
        const isRcmPurchase =
            voucher.voucherType
                .toUpperCase()
                .includes("RCM PURCHASE");

        const branch = 
            await this.resolveOrCreateBranch(
                voucher,
                false
            );

        const agency =
            await this.resolveOrCreateAgency(
                voucher,
                AgencyType.VENDOR,
                branch?.id
            );

        const productRows = isRcmPurchase
            ? []
            : voucher.rows.filter(row =>
                !row.isTotalRow &&
                row.quantity > 0 &&
                row.taxableAmount > 0
            );

        const items = await Promise.all(
            productRows.map(async row => {
                const product = 
                    await this.resolveOrCreateProduct(
                        row,
                        branch?.id
                    );

                return {

                    productId: product.id,

                    batchNo:
                        voucher.invoiceNo || voucher.voucherNo,

                    quantity:
                        row.quantity!,

                    unit:
                        row.unit as ProductUnit,

                    purchasePrice:
                        row.rate!,

                    // ===== IMPORT ONLY =====

                    taxableAmount:
                        row.taxableAmount,

                    cgstAmount:
                        row.cgst,

                    sgstAmount:
                        row.sgst,

                    igstAmount:
                        row.igst,

                    gstAmount:
                        (row.cgst || 0) +
                        (row.sgst || 0) +
                        (row.igst || 0),

                    gstPercent:
                        row.gstPercent,

                    totalAmount:
                        Math.round(
                            (
                                Number(row.taxableAmount || 0) +
                                Number(row.cgst || 0) +
                                Number(row.sgst || 0) +
                                Number(row.igst || 0)
                            ) * 100
                        ) / 100

                }
            })
        );

        return {
            agencyId:
                agency.id,

            branchId:
                branch.id,

            invoiceNo:
                voucher.invoiceNo || voucher.voucherNo,

            invoiceDate:
                voucher.invoiceDate,

            supplierInvoiceDate:
                voucher.invoiceDate,

            voucherType:
                isRcmPurchase
                    ? VoucherType.RCM_PURCHASE
                    : VoucherType.PURCHASE,

            otherReference:
                voucher.otherReferenceNo,

            remarks:
                voucher.narration,

            roundOffAmount:
                voucher.importedTotals?.roundOff ??
                voucher.rows[0]?.roundOff,

            transport: {

                purchaseOrderNo:
                    voucher.rows[0].transport?.purchaseOrderNo,

                purchaseOrderDate:
                    voucher.rows[0].transport?.purchaseOrderDate,

                receiptNoteNo:
                    voucher.rows[0].transport?.receiptNoteNo,

                receiptNoteDate:
                    voucher.rows[0].transport?.receiptNoteDate,

                lrNo:
                    voucher.rows[0].transport?.lrNo,

                dispatchThrough:
                    voucher.rows[0].transport?.dispatchThrough,

                destination:
                    voucher.rows[0].transport?.destination,

                vehicleOrFlightNo:
                    voucher.rows[0].transport?.vehicleOrFlightNo,

                portOfLoading:
                    voucher.rows[0].transport?.portOfLoading,

                portOfDischarge:
                    voucher.rows[0].transport?.portOfDischarge,

                countryTo:
                    voucher.rows[0].transport?.countryTo,

                billOfEntryNo:
                    voucher.rows[0].transport?.billOfEntryNo,

                billOfEntryDate:
                    voucher.rows[0].transport?.billOfEntryDate,

                portCode:
                    voucher.rows[0].transport?.portCode

            },

            importedTotals:
                voucher.importedTotals,

            voucherDate: voucher.rows[0]?.voucherDate,
            approvedAt: voucher.rows[0]?.voucherDate,

            items
        }
    }

    static async createCancelledSaleRecord(
        actor: any,
        voucher: GroupedVoucherDTO
    ) {
        const invoiceNo =
            voucher.invoiceNo?.trim() ||
            voucher.voucherNo.trim();

        const existing = await prisma.sale.findUnique({
            where: { invoiceNo }
        });

        if (existing) return existing;

        const branch = await prisma.branch.findFirst({
            where: actor?.branchId
                ? restrictedBranchWhere()
                : { isActive: true },
            orderBy: { createdAt: "asc" }
        });

        if (!branch) {
            throw new ApiError(
                `Unable to store cancelled sale ${invoiceNo}: no branch is configured`,
                400
            );
        }

        const agencyName = "Cancelled Sales - Unassigned";
        let agency = await prisma.agency.findFirst({
            where: { name: agencyName }
        });

        if (!agency) {
            agency = await prisma.agency.create({
                data: {
                    name: agencyName,
                    type: AgencyType.CLIENT,
                    isActive: true
                }
            });
            await assignImportedAgency(prisma, agency, branch.id);
        }

        return prisma.sale.create({
            data: {
                agencyId: agency.id,
                branchId: branch.id,
                invoiceNo,
                voucherNo: voucher.voucherNo,
                invoiceDate: voucher.invoiceDate || voucher.voucherDate || new Date(),
                voucherType: VoucherType.SALE,
                status: SalesStatus.REJECTED,
                remarks: `Cancelled sale imported from Excel: ${voucher.narration || voucher.voucherNo}`,
                createdById: actor?.id,
                createdAt: voucher.voucherDate || new Date()
            }
        });
    }

    static async buildSalePayload(
        voucher: GroupedVoucherDTO
    ): Promise<any> {

        const branch = await prisma.branch.findFirst({
            // undefined leaves the id unfiltered for users with access to all branches.
            where: { ...restrictedBranchWhere(), isActive: true },
            orderBy: { createdAt: "asc" }
        });

        const agency =
            await this.resolveOrCreateAgency(
                voucher,
                AgencyType.CLIENT,
                branch?.id
            );

        if (!branch) {
            throw new ApiError(
                `Unable to resolve branch "${voucher.branchName}"`,
                400
            );
        }

        if (!branch.isActive) {
            throw new ApiError(
                `Branch "${branch.name}" is inactive`,
                400
            );
        }

        const items: any[] = [];

        // Prevent repeated rows for the same product from reusing one batch
        // before the sale transaction deducts its stock.
        const reservedByBatch = new Map<string, number>();

        const productRows = voucher.rows.filter(row =>
            !row.isTotalRow &&
            Boolean(row.particulars?.trim()) &&
            row.quantity > 0
        );

        for (const row of productRows) {

            const product =
                await this.resolveProduct(
                    row,
                    branch.id
                );

            const isScrapDrums = this.isScrapDrumsProduct(row.particulars);
            if (isScrapDrums) {
                await this.ensureScrapDrumsStock(
                    branch.id,
                    product.id,
                    Number(row.quantity || 0),
                    voucher.invoiceNo || voucher.voucherNo,
                    voucher.invoiceDate || voucher.voucherDate
                );
            }
            const resolvedUnit = isScrapDrums ? ProductUnit.NOS : row.unit as ProductUnit;

            const rowTaxableAmount =
                Number(row.taxableAmount || 0) > 0
                    ? Number(row.taxableAmount)
                    : Number(row.quantity || 0) * Number(row.rate || 0);

            /**
             * Resolve FIFO batches
             */
            const allocations =
                await this.resolveBatchFIFO(
                    branch.id,
                    product.id,
                    row.quantity!,
                    resolvedUnit,
                    reservedByBatch,
                    row.particulars,
                    true
                );

            for (const allocation of allocations) {
                reservedByBatch.set(
                    allocation.batchId,
                    (reservedByBatch.get(allocation.batchId) || 0) +
                    allocation.quantity
                );
            }

            /**
             * Flatten allocations
             *
             * Example:
             *
             * Need 1200 KG
             *
             * Batch A = 700
             * Batch B = 500
             *
             * Creates two sale items.
             */
            const money = (value: number) =>
                Math.round(Number(value || 0) * 100) / 100;

            const originalQuantity =
                Number(row.quantity || 0);

            if (originalQuantity <= 0) {
                throw new ApiError(
                    `Invalid quantity for ${row.particulars}`,
                    400
                );
            }

            let allocatedTaxable = 0;
            let allocatedCGST = 0;
            let allocatedSGST = 0;
            let allocatedIGST = 0;

            for (
                let index = 0;
                index < allocations.length;
                index++
            ) {

                const allocation =
                    allocations[index];

                const isLast =
                    index === allocations.length - 1;

                const ratio =
                    Number(allocation.quantity) /
                    originalQuantity;

                /*
                * For every allocation except the last one,
                * distribute proportionally.
                *
                * Last allocation receives the remainder so
                * the item totals EXACTLY equal the Excel row.
                */

                const taxableAmount =
                    isLast
                        ? money(
                            rowTaxableAmount -
                            allocatedTaxable
                        )
                        : money(
                            rowTaxableAmount *
                            ratio
                        );

                const cgstAmount =
                    isLast
                        ? money(
                            Number(row.cgst || 0) -
                            allocatedCGST
                        )
                        : money(
                            Number(row.cgst || 0) *
                            ratio
                        );

                const sgstAmount =
                    isLast
                        ? money(
                            Number(row.sgst || 0) -
                            allocatedSGST
                        )
                        : money(
                            Number(row.sgst || 0) *
                            ratio
                        );

                const igstAmount =
                    isLast
                        ? money(
                            Number(row.igst || 0) -
                            allocatedIGST
                        )
                        : money(
                            Number(row.igst || 0) *
                            ratio
                        );

                allocatedTaxable =
                    money(
                        allocatedTaxable +
                        taxableAmount
                    );

                allocatedCGST =
                    money(
                        allocatedCGST +
                        cgstAmount
                    );

                allocatedSGST =
                    money(
                        allocatedSGST +
                        sgstAmount
                    );

                allocatedIGST =
                    money(
                        allocatedIGST +
                        igstAmount
                    );

                const gstAmount =
                    money(
                        cgstAmount +
                        sgstAmount +
                        igstAmount
                    );

                const totalAmount =
                    money(
                        taxableAmount +
                        gstAmount
                    );

                items.push({

                    productId:
                        product.id,

                    batchId:
                        allocation.batchId,

                    quantity:
                        allocation.quantity,

                    unit: resolvedUnit,

                    unitPrice:
                        row.rate,

                    taxableAmount,

                    cgstAmount,

                    sgstAmount,

                    igstAmount,

                    gstAmount,

                    gstPercent:
                        row.gstPercent,

                    totalAmount

                });
            }

        }

        

        return {

            agencyId:
                agency.id,

            branchId:
                branch.id,

            invoiceNo:
                voucher.invoiceNo ||
                voucher.voucherNo,

            voucherNo:
                voucher.voucherNo,

            invoiceDate:
                voucher.invoiceDate ??
                voucher.voucherDate,

            voucherType:
                VoucherType.SALE,

            otherReference:
                voucher.otherReferenceNo,

            remarks:
                voucher.narration,

            roundOffAmount:
                voucher.importedTotals?.roundOff ??
                voucher.rows[0]?.roundOff ??
                0,

            tcsAmount:
                voucher.importedTotals?.tcs ??
                voucher.rows[0]?.tcs ??
                0,

            transport: {

                /**
                 * Mapping depends on the Sale Register.
                 * If your Excel has these columns,
                 * map them during parsing.
                 */

                buyerOrderNo:
                    voucher.rows[0].transport?.purchaseOrderNo,

                buyerOrderDate:
                    voucher.rows[0].transport?.purchaseOrderDate,

                deliveryNote:
                    voucher.rows[0].transport?.receiptNoteNo,

                despatchDocDate:
                    voucher.rows[0].transport?.receiptNoteDate,

                despatchThrough:
                    voucher.rows[0].transport?.dispatchThrough,

                destination:
                    voucher.rows[0].transport?.destination,

                vehicleOrFlightNo:
                    voucher.rows[0].transport?.vehicleOrFlightNo,

                portOfLoading:
                    voucher.rows[0].transport?.portOfLoading,

                portOfDischarge:
                    voucher.rows[0].transport?.portOfDischarge,

                countryTo:
                    voucher.rows[0].transport?.countryTo,

                shippingNo:
                    voucher.rows[0].transport?.billOfEntryNo,

                shippingDate:
                    voucher.rows[0].transport?.billOfEntryDate,

                portCode:
                    voucher.rows[0].transport?.portCode

            },

            voucherDate: voucher.rows[0]?.voucherDate,
            approvedAt: voucher.rows[0]?.voucherDate,

            importedTotals:
                voucher.importedTotals,

            items

        };

    }

    static async buildJournalPayload(
        actor: any,
        dto: JournalImportDTO
    ) {

        const branch = await prisma.branch.findFirst({
            // undefined leaves the id unfiltered for users with access to all branches.
            where: { ...restrictedBranchWhere(), isActive: true },
            orderBy: { createdAt: "asc" }
        });

        if (!branch) {
            throw new ApiError(
                "No active branch found.",
                400
            );
        }

        // Skip already imported journals
        const importKey =
            dto.importKey ||
            `${dto.voucherType.trim().toUpperCase()}_${dto.voucherNo}_${dto.importIndex ?? 0}`;

        const existing =
            await prisma.journal.findUnique({

                where: {

                    importKey

                }

            });

        console.log("Checking importKey:", importKey);
        console.log("Existing:", existing);

        if (existing) {

            throw new ApiError(
                "SKIP_ALREADY_IMPORTED",
                409
            );

        }

        const journalHead =
            await this.resolveOrCreateJournalHead(
                actor,
                dto
            );
            

        let paymentMode: PaymentMode;
        let paymentThrough: PaymentType | undefined;

        const importedVoucherType = String(dto.voucherType || "")
            .replace(/\s+/g, " ")
            .replace(/_/g, " ")
            .trim()
            .toUpperCase();

        if (["BANK PAYMENT", "BANK RECEIPT"].includes(importedVoucherType) && !String(dto.voucherNo || "").trim()) {
            throw new ApiError(
                `${importedVoucherType} requires a Voucher No`,
                400
            );
        }

        // The voucher type is authoritative for imported cash/bank payments.
        // The row text remains a fallback for legacy journal imports.
        paymentThrough = ["CASH PAYMENT", "CASH RECEIPT"].includes(importedVoucherType)
            ? PaymentType.CASH
            : ["BANK PAYMENT", "BANK RECEIPT"].includes(importedVoucherType)
                ? PaymentType.BANK_DEPOSIT
                : this.paymentThroughFromRow(
                    dto.particulars,
                    dto.raw
                );
        paymentMode = paymentThrough === PaymentType.CASH
            ? PaymentMode.OFFLINE
            : PaymentMode.ONLINE;

        await this.persistOutwardNoteCategoryPath(branch.id, dto);

        return {

            branchId: branch.id,

            journalHeadId: journalHead.id,

            saleId: dto.saleId,

            importKey,

            amount: this.importJournalAmount(dto),

            paymentMode,

            paymentThrough,

            remarks: dto.particulars,

            // Outward debit/credit-note rows use the Journal import flow.
            // Persist the normalized source category alongside that document.
            ...(this.isDebitCreditNoteImportRow(dto) && dto.path
                ? { categoryPath: normalizeImportedTransactionPath(dto.path) }
                : {}),

            journalDate:
                ExcelImportService.toDate(dto.date) || new Date()

        };

    }

    /**
     * Outward note Excel rows are posted through the Journal importer. When
     * the corresponding DebitCreditNote already exists, retain the same Path
     * on it as well. A non-matching row remains a Journal-only import rather
     * than creating an unsafe, unlinked credit/debit note.
     */
    private static async persistOutwardNoteCategoryPath(
        branchId: string,
        dto: JournalImportDTO
    ) {
        const voucherType = String(dto.voucherType || "")
            .replace(/_/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .toUpperCase();
        if (![
            "OUTWARD DEBIT NOTE",
            "OUTWARD CREDIT NOTE"
        ].includes(voucherType)) return;

        const categoryPath = normalizeImportedTransactionPath(dto.path);
        const noteNo = String(dto.voucherNo || "").trim();
        if (!categoryPath || !noteNo) return;

        const type = voucherType === "OUTWARD DEBIT NOTE"
            ? DebitCreditNoteType.DEBIT_NOTE
            : DebitCreditNoteType.CREDIT_NOTE;
        const candidates = await prisma.debitCreditNote.findMany({
            where: {
                branchId,
                noteNo: { equals: noteNo, mode: "insensitive" },
                type,
                sourceType: DebitCreditNoteSourceType.SALE
            },
            include: { agency: { select: { name: true } } }
        });
        const importedParty = normalizeImportedPartyName(dto.particulars);
        const matches = importedParty
            ? candidates.filter(note =>
                normalizeImportedPartyName(note.agency.name) === importedParty
            )
            : candidates;

        if (matches.length === 1 && (matches[0] as any).categoryPath !== categoryPath) {
            await (prisma.debitCreditNote as any).update({
                where: { id: matches[0].id },
                data: { categoryPath }
            });
        }
    }

    static async importHiringChargeVoucher(
        actor: any,
        voucher: GroupedVoucherDTO
    ) {
        const amount = Number(voucher.importedTotals?.subTotal || 0);
        if (!Number.isFinite(amount) || amount <= 0) {
            throw new ApiError(
                `Hiring Charges voucher ${voucher.voucherNo} has no valid taxable amount`,
                400
            );
        }

        const dto: JournalImportDTO = {
            date: voucher.voucherDate,
            voucherNo: voucher.voucherNo,
            invoiceNo: voucher.invoiceNo,
            voucherType: "HIRING CHARGES",
            particulars: voucher.narration || voucher.rows[0]?.sourceParticulars || "Hiring Charges",
            debitAmount: 0,
            creditAmount: amount,
            raw: voucher.rows[0]?.raw
        };

        const payload = await this.buildJournalPayload(actor, dto);
        const journal = await JournalService.createJournal(actor, payload);
        return JournalService.approveJournal(actor, journal.id);
    }

    public static async resolveOrCreateJournalHead(
        actor: any,
        dto: JournalImportDTO
    ) {

        const voucherType = this.importJournalHeadName(dto);
        const sourceVoucherType = String(dto.voucherType || "")
            .replace(/\s+/g, " ")
            .replace(/_/g, " ")
            .trim()
            .toUpperCase();
        const normalizedParticulars = String(dto.particulars || "").toUpperCase();
        const isLoanIn = sourceVoucherType === "LOAN IN";
        const isHiringCharge = sourceVoucherType === "HIRING CHARGES";
        const isCashOrBankVoucher =
            ["CASH PAYMENT", "CASH RECEIPT", "BANK PAYMENT", "BANK RECEIPT"].includes(sourceVoucherType);
        const isReceipt = ["CASH RECEIPT", "BANK RECEIPT"].includes(sourceVoucherType);
        const type = isReceipt
            ? "INWARD"
            : isCashOrBankVoucher
                ? "OUTWARD"
            : dto.debitAmount > dto.creditAmount
                ? "OUTWARD"
                : "INWARD";

        const cacheKey =
            `${voucherType}:${dto.debitAmount > dto.creditAmount ? "DEBIT" : "CREDIT"}`;

        const cached =
            this.journalHeadCache.get(cacheKey);

        if (cached)
            return cached;

        /*
         * The Trial Balance seed contains journal heads named after ledger
         * accounts. For imported journal rows, an exact particulars match
         * must win over the generic voucher type (PAYMENT/RECEIPT/JOURNAL).
         * Keep the explicit semantic mappings above as the priority for
         * narrations such as AMC, FD, Loan In, and Hiring Charges.
         */
        const particularsForMatch = String(dto.particulars || "")
            .replace(/\s+/g, " ")
            .trim();

        if (particularsForMatch) {
            const agencyNames = Array.from(new Set([
                particularsForMatch,
                particularsForMatch.replace(/\s*[-\u2013\u2014]?\s*\(?[DC]R\)?\s*$/i, "").trim()
            ].filter(Boolean)));

            const agency = await prisma.agency.findFirst({
                where: {
                    OR: agencyNames.map(name => ({
                        name: {
                            equals: name,
                            mode: "insensitive" as const
                        }
                    }))
                }
            });

            if (agency) {
                const branch = await prisma.branch.findFirst({
                    where: actor?.branchId
                        ? { ...restrictedBranchWhere(), isActive: true }
                        : { isActive: true },
                    orderBy: { createdAt: "asc" }
                });

                if (!branch) {
                    throw new ApiError("No active branch found for agency journal import", 400);
                }

                const agencyLedgerType = agency.type === AgencyType.VENDOR
                    ? LedgerType.VENDOR
                    : agency.type === AgencyType.CLIENT
                        ? LedgerType.CUSTOMER
                        : dto.debitAmount > 0
                            ? LedgerType.CUSTOMER
                            : LedgerType.VENDOR;

                const agencyLedger = agencyLedgerType === LedgerType.VENDOR
                    ? await LedgerService.getOrCreateVendorLedger(prisma, branch.id, agency.id)
                    : await LedgerService.getOrCreateCustomerLedger(prisma, branch.id, agency.id);

                // Explicit cash/bank voucher types determine the journal
                // direction. A BANK_PAYMENT must use an OUTWARD head so
                // approveJournal places the Bank ledger on CREDIT; a
                // BANK_RECEIPT must use an INWARD head so Bank is DEBIT.
                const agencyHeadType: "INWARD" | "OUTWARD" = isCashOrBankVoucher
                    ? (isReceipt ? "INWARD" : "OUTWARD")
                    : dto.debitAmount > dto.creditAmount
                        ? "OUTWARD"
                        : "INWARD";
                const agencyCacheKey = `AGENCY:${agency.id}:${agencyLedger.id}:${agencyHeadType}`;
                const cachedAgencyHead = this.journalHeadCache.get(agencyCacheKey);

                if (cachedAgencyHead) {
                    return cachedAgencyHead;
                }

                let agencyHead = await prisma.journalHead.findFirst({
                    where: {
                        ledgerId: agencyLedger.id,
                        type: agencyHeadType,
                        name: {
                            equals: particularsForMatch,
                            mode: "insensitive"
                        }
                    }
                });

                if (!agencyHead) {
                    agencyHead = await prisma.journalHead.create({
                        data: {
                            name: particularsForMatch,
                            type: agencyHeadType,
                            ledgerId: agencyLedger.id
                        },
                        include: { ledger: true }
                    });
                }

                this.journalHeadCache.set(agencyCacheKey, agencyHead);
                return agencyHead;
            }
        }

        if (particularsForMatch) {
            const particularsHead = await prisma.journalHead.findFirst({
                where: {
                    name: {
                        equals: particularsForMatch,
                        mode: "insensitive"
                    }
                },
                include: { ledger: true }
            });

            const isPaymentLedgerHead = particularsHead &&
                ([LedgerType.CASH, LedgerType.BANK] as LedgerType[]).includes(particularsHead.ledger.category);

            if (
                particularsHead &&
                (!isCashOrBankVoucher ||
                    (!isPaymentLedgerHead && particularsHead.type === type))
            ) {
                this.journalHeadCache.set(cacheKey, particularsHead);
                return particularsHead;
            }

            // Do not reuse an opposite-direction head for an explicit
            // payment/receipt. The approval logic uses the head direction
            // to decide which side receives the Bank/Cash ledger.
            if (isCashOrBankVoucher && !isPaymentLedgerHead) {
                const correctlyDirectedHead = await prisma.journalHead.findFirst({
                    where: {
                        name: {
                            equals: particularsForMatch,
                            mode: "insensitive"
                        },
                        type
                    },
                    include: { ledger: true }
                });

                if (correctlyDirectedHead) {
                    this.journalHeadCache.set(cacheKey, correctlyDirectedHead);
                    return correctlyDirectedHead;
                }

                const createdDirectedHead = await JournalService.createJournalHead(
                    actor,
                    {
                        name: particularsForMatch,
                        type,
                        groupCode: dto.debitAmount > 0
                            ? "INDIRECT_EXPENSE"
                            : "INDIRECT_INCOME"
                    }
                );

                this.journalHeadCache.set(cacheKey, createdDirectedHead);
                return createdDirectedHead;
            }
        }

        let journalHead =
            await prisma.journalHead.findFirst({

                where: {

                    name: {

                        equals: voucherType,

                        mode: "insensitive"

                    }

                },
                include: { ledger: true }

            });

        const fallbackIsPaymentLedger = journalHead &&
            ([LedgerType.CASH, LedgerType.BANK] as LedgerType[]).includes(journalHead.ledger.category);

        if (!journalHead || (isCashOrBankVoucher && fallbackIsPaymentLedger)) {

            const groupCode =
                isLoanIn
                    ? "LOANS"
                    : /FIXED\s+DEPOSIT/.test(sourceVoucherType)
                        ? "BANK_ACCOUNTS"
                        : isHiringCharge
                            ? "INDIRECT_INCOME"
                            : /AMC\s+CHARGES?/.test(normalizedParticulars)
                                ? "INDIRECT_EXPENSE"
                            : dto.debitAmount > 0
                                ? "INDIRECT_EXPENSE"
                                : "INDIRECT_INCOME";

            journalHead =
                await JournalService.createJournalHead(
                    actor,
                    {

                        name: voucherType,
                        type,
                        groupCode,
                    }
                );

                
        }

        this.journalHeadCache.set(
            cacheKey,
            journalHead
        );

        return journalHead;

    }

    static async importInwardPurchaseNote(
        actor: any,
        dto: JournalImportDTO,
        options: { resolvePath?: boolean } = {}
    ) {
        const normalizedType = String(dto.voucherType || "")
            .replace(/_/g, " ").replace(/\s+/g, " ").trim().toUpperCase();
        const noteType = normalizedType === "INWARD DEBIT NOTE"
            ? DebitCreditNoteType.DEBIT_NOTE
            : DebitCreditNoteType.CREDIT_NOTE;

        // Preserve a supplied Excel Path on every imported inward note. The
        // dedicated endpoint also uses it to remap the note's ledger entry.
        const suppliedCategoryPath = normalizeImportedTransactionPath(dto.path);
        const importedPath = options.resolvePath ? suppliedCategoryPath : "";
        const importedType = normalizeImportedTransactionType(
            dto.accountingVoucherType || importedTransactionTypeFromPath(suppliedCategoryPath)
        );
        if (!importedType) {
            throw new Error(`Inward note ${dto.voucherNo} requires a valid Type or Path column`);
        }

        const isDebitNote = noteType === DebitCreditNoteType.DEBIT_NOTE;
        if (
            (isDebitNote && (dto.creditAmount <= 0 || dto.debitAmount > 0)) ||
            (!isDebitNote && (dto.debitAmount <= 0 || dto.creditAmount > 0))
        ) {
            throw new Error(
                isDebitNote
                    ? `Inward Debit Note ${dto.voucherNo} must have only a positive Credit amount`
                    : `Inward Credit Note ${dto.voucherNo} must have only a positive Debit amount`
            );
        }

        const amount = Number(isDebitNote ? dto.creditAmount : dto.debitAmount);
        if (!Number.isFinite(amount) || amount <= 0) {
            throw new Error(`Inward note ${dto.voucherNo} has no valid amount`);
        }

        const importDate = dto.date?.toISOString().slice(0, 10) || "";
        const noteImportKey = buildTransactionImportKey(
            "PURCHASE_NOTE",
            normalizeImportedPartyName(dto.particulars),
            dto.voucherNo,
            dto.invoiceNo,
            importDate,
            noteType,
            importedType,
            importedPath,
            amount
        );
        const transactionImportKey = buildTransactionImportKey(
            "PURCHASE_NOTE_TRANSACTION",
            noteImportKey
        );
        const noteInclude = {
            agency: true,
            purchase: true,
            transaction: true
        };
        let note: any = await prisma.debitCreditNote.findUnique({
            where: { importKey: noteImportKey },
            include: noteInclude
        });

        if (!note) {
            const rowDate = dto.date?.toISOString().slice(0, 10);
            const candidates = await prisma.debitCreditNote.findMany({
                where: {
                    noteNo: String(dto.voucherNo || "").trim(),
                    type: noteType,
                    sourceType: DebitCreditNoteSourceType.PURCHASE
                },
                include: noteInclude
            });
            const matching = candidates.filter(candidate =>
                Number(candidate.totalAmount) === amount &&
                normalizeImportedPartyName(candidate.agency.name) ===
                    normalizeImportedPartyName(dto.particulars) &&
                (!rowDate || candidate.noteDate.toISOString().slice(0, 10) === rowDate) &&
                (!candidate.transaction?.type ||
                    importedTransactionTypeFromPath(candidate.transaction.type) === importedType)
            );

            if (matching.length > 1) {
                throw new Error(
                    `Multiple existing notes match ${dto.voucherNo}; duplicate prevention cannot choose safely`
                );
            }
            note = matching[0];
        }

        if (note && (
            note.importKey !== noteImportKey ||
            (suppliedCategoryPath && note.categoryPath !== suppliedCategoryPath)
        )) {
            await prisma.debitCreditNote.update({
                where: { id: note.id },
                data: {
                    importKey: noteImportKey,
                    ...(suppliedCategoryPath
                        ? { categoryPath: suppliedCategoryPath }
                        : {})
                }
            });
        }

        if (note?.transaction) {
            let transaction = note.transaction;
            if (importedPath && note.purchase) {
                await this.remapImportedPurchaseNotePath(
                    note,
                    transaction.id,
                    importedType,
                    importedPath
                );
            }
            if (transaction.importKey !== transactionImportKey) {
                transaction = await prisma.transaction.update({
                    where: { id: transaction.id },
                    data: { importKey: transactionImportKey }
                });
            }
            if (transaction.status === TransactionStatus.PENDING) {
                transaction = await TransactionService.approveTransaction(
                    actor,
                    transaction.id,
                    { allowImportedPurchaseNote: true }
                ) as any;
            }
            return { note, transaction };
        }

        if (
            note?.status === DebitCreditNoteStatus.APPROVED &&
            note.voucherId
        ) {
            if (importedPath && note.purchase) {
                await this.remapImportedPurchaseNotePath(
                    note,
                    undefined,
                    importedType,
                    importedPath
                );
                return { note, transaction: null };
            }
            throw new Error(
                `Inward note ${dto.voucherNo} already has a legacy voucher; refusing to create duplicate accounting entries`
            );
        }

        const purchase = note?.purchase ||
            await this.resolvePurchaseForJournalTransaction(actor, dto, true);
        if (!purchase) {
            throw new Error(
                `No approved outstanding Purchase found for ${dto.particulars} (${dto.voucherNo})`
            );
        }

        if (!note) {
            note = await DebitCreditNoteService.createNote(actor, {
                noteNo: String(dto.voucherNo || "").trim(),
                type: noteType,
                sourceType: DebitCreditNoteSourceType.PURCHASE,
                agencyId: purchase.agencyId,
                branchId: purchase.branchId,
                purchaseId: purchase.id,
                importKey: noteImportKey,
                categoryPath: suppliedCategoryPath || undefined,
                noteDate: dto.date || new Date(),
                narration: dto.particulars || `Imported ${dto.voucherType}`,
                particulars: [{
                    description: `${importedType} | Invoice:${purchase.invoiceNo}`,
                    amount
                }]
            });
        }

        let transaction = await prisma.transaction.findUnique({
            where: { importKey: transactionImportKey }
        });

        if (!transaction) {
            const bankAccount = await this.resolveImportedBankAccount(
                purchase.branchId
            );
            const posting = importedPurchaseNotePosting(noteType);

            transaction = await TransactionService.createTransaction(
                actor,
                {
                    branchId: purchase.branchId,
                    bankAccountId: bankAccount.id,
                    direction: posting.direction,
                    settlementType: SettlementType.INVOICE_TO_INVOICE,
                    suspense: false,
                    agencyId: purchase.agencyId,
                    purchaseId: purchase.id,
                    debitCreditNoteId: note.id,
                    amount,
                    type: importedPath || importedType,
                    importKey: transactionImportKey,
                    voucherType: isDebitNote
                        ? VoucherType.DEBIT_NOTE
                        : VoucherType.CREDIT_NOTE,
                    transactionDate: dto.date || new Date(),
                    paymentMode: PaymentMode.ONLINE,
                    paymentThrough: PaymentType.CHEQUE,
                    referenceNo: `CHQ-${randomUUID().slice(0, 12).toUpperCase()}`,
                    remarks: this.journalTransactionImportRemark(dto)
                },
                { allowImportedPurchaseNote: true }
            );
        }

        if (transaction.status === TransactionStatus.PENDING) {
            transaction = await TransactionService.approveTransaction(
                actor,
                transaction.id,
                { allowImportedPurchaseNote: true }
            ) as any;
        }

        return { note, transaction };
    }

    /**
     * Repairs an already-imported inward note whose purchase ledger was not
     * placed under the Excel Path. This is deliberately called by the
     * dedicated inward-note importer and is idempotent.
     */
    private static async remapImportedPurchaseNotePath(
        note: any,
        transactionId: string | undefined,
        importedType: string,
        importedPath: string
    ) {
        if (!note.purchase?.id) return;

        await prisma.$transaction(async tx => {
            if (transactionId) {
                await tx.transaction.update({
                    where: { id: transactionId },
                    data: { type: importedPath }
                });
            }

            const vouchers = await tx.voucher.findMany({
                where: {
                    ...(transactionId ? { sourceId: transactionId } : { id: note.voucherId }),
                    voucherType: { in: [VoucherType.DEBIT_NOTE, VoucherType.CREDIT_NOTE] }
                },
                select: { id: true }
            });
            if (vouchers.length === 0) return;

            const target = await LedgerService.getOrCreateImportedPurchaseTypeLedger(
                tx,
                note.branchId,
                importedType,
                importedPath
            );
            await LedgerService.restorePurchaseVoucherLedgerFromInwardNotePath(
                tx,
                note.purchase.id,
                target.id
            );
            const voucherIds = vouchers.map(v => v.id);
            const entries = await tx.ledgerEntry.findMany({
                where: {
                    voucherId: { in: voucherIds },
                    ledger: { category: LedgerType.PURCHASE }
                },
                select: { id: true, ledgerId: true }
            });
            const oldLedgerIds = [...new Set(entries.map(entry => entry.ledgerId))];
            if (entries.length > 0) {
                await tx.ledgerEntry.updateMany({
                    where: { id: { in: entries.map(entry => entry.id) } },
                    data: { ledgerId: target.id }
                });
            }
            for (const ledgerId of [...oldLedgerIds, target.id]) {
                await LedgerService.syncCachedBalance(tx, ledgerId);
            }
        });
    }

    /**
     * Import only the DebitCreditNote document. This endpoint deliberately
     * does not create or approve a Transaction, Journal, Voucher, or ledger
     * entry. Existing approved invoices are linked when they can be resolved;
     * otherwise the note remains an accounting-only pending document.
     */
    static async importDebitCreditNoteOnly(actor: any, dto: JournalImportDTO) {
        const normalizedType = this.normalizeDebitCreditNoteVoucherType(dto.voucherType);
        if (!this.isDebitCreditNoteImportRow(dto)) {
            throw new Error(`Unsupported debit/credit note type: ${dto.voucherType}`);
        }

        const isInward = normalizedType.startsWith("INWARD ");
        const isDebitNote = normalizedType.endsWith("DEBIT NOTE");
        const sourceType = isInward
            ? DebitCreditNoteSourceType.PURCHASE
            : DebitCreditNoteSourceType.SALE;
        const noteType = isDebitNote
            ? DebitCreditNoteType.DEBIT_NOTE
            : DebitCreditNoteType.CREDIT_NOTE;
        const categoryPath = normalizeImportedTransactionPath(dto.path) || null;
        const noteNo = String(dto.voucherNo || "").trim();
        if (!noteNo) {
            throw new Error(`${normalizedType} requires a voucher number`);
        }

        const importedInvoiceNo = String(dto.invoiceNo || "")
            .trim()
            .toUpperCase();
        const importedPath = categoryPath
            .trim()
            .toUpperCase();
        const duplicateValue = (value: unknown) =>
            String(value || "").trim().toUpperCase();

        // A row is a duplicate only when voucher number, source invoice
        // number, and normalized Path all match. A mismatch in any one field
        // must be imported as a separate note.
        const existingCandidates = await prisma.debitCreditNote.findMany({
            where: {
                noteNo,
                sourceType,
                type: noteType
            },
            select: {
                id: true,
                status: true,
                agencyId: true,
                categoryPath: true,
                sourceInvoiceNo: true,
                purchase: { select: { invoiceNo: true } },
                sale: { select: { invoiceNo: true } }
            }
        });
        const matchingExisting = existingCandidates.filter(candidate =>
            duplicateValue(candidate.categoryPath) === importedPath &&
            duplicateValue(
                candidate.sourceInvoiceNo ||
                candidate.purchase?.invoiceNo ||
                candidate.sale?.invoiceNo
            ) === importedInvoiceNo
        );
        if (matchingExisting.length > 1) {
            throw new Error(
                `Multiple existing ${normalizedType} notes match voucher ${noteNo}, invoice ${dto.invoiceNo || "(blank)"}, and Path ${dto.path || "(blank)"}; duplicate prevention cannot choose safely`
            );
        }
        if (matchingExisting.length === 1) {
            return { note: matchingExisting[0], skipped: true };
        }

        const amount = Number(dto.debitAmount || dto.creditAmount || 0);
        const hasDebit = dto.debitAmount > 0;
        const hasCredit = dto.creditAmount > 0;
        // A note's document type does not restrict the accounting side.
        const validSide = hasDebit !== hasCredit;
        if (!Number.isFinite(amount) || amount <= 0 || !validSide) {
            throw new Error(
                `${normalizedType} ${dto.voucherNo} must have exactly one positive Debit or Credit amount`
            );
        }

        const partyName = normalizeImportedPartyName(dto.particulars);
        const isUnrecordedParty =
            !partyName || /^PARTY\s+NOT\s+RECORDED$/i.test(partyName);

        // These resolvers only look up already-approved invoices. They do not
        // create accounting entries.
        const linkedPurchase = isInward && !isUnrecordedParty
            ? await this.resolvePurchaseForJournalTransaction(actor, dto, true, false)
            : null;
        const linkedSale = !isInward && !isUnrecordedParty
            ? await this.resolveSaleForJournalTransaction(actor, dto)
            : null;
        const linkedDocument = linkedPurchase || linkedSale;

        const branch = linkedDocument
            ? { id: linkedDocument.branchId }
            : await prisma.branch.findFirst({
                where: actor?.branchId
                    ? { ...restrictedBranchWhere(), isActive: true }
                    : { isActive: true },
                orderBy: { createdAt: "asc" }
            });
        if (!branch) throw new Error("No active branch found for debit/credit note import");

        if (!partyName && !isUnrecordedParty) {
            throw new Error(`${normalizedType} ${noteNo} requires a party`);
        }
        let agency = isUnrecordedParty
            ? null
            : linkedDocument?.agency || await prisma.agency.findFirst({
            where: { name: { equals: partyName, mode: "insensitive" } }
        });
        if (!agency && !isUnrecordedParty) {
            const agencyType = isInward ? AgencyType.VENDOR : AgencyType.CLIENT;
            const createdAgency = await prisma.agency.create({
                data: {
                    name: partyName,
                    type: agencyType
                }
            });
            await assignImportedAgency(prisma, createdAgency, branch.id);
            await prisma.$transaction(tx =>
                LedgerService.ensureAgencyLedgers(
                    tx,
                    createdAgency.id,
                    [branch.id],
                    agencyType
                )
            );
            agency = createdAgency;
        }

        const importKey = buildTransactionImportKey(
            "DEBIT_CREDIT_NOTE_ONLY",
            branch.id,
            agency?.id || "UNRECORDED_PARTY",
            dto.voucherNo,
            sourceType,
            noteType,
            categoryPath,
            dto.date?.toISOString().slice(0, 10) || "",
            amount
        );
        const data = {
            categoryPath,
            sourceInvoiceNo: dto.invoiceNo?.trim() || null,
            accountingEntryType: dto.debitAmount > 0
                ? EntryType.DEBIT
                : EntryType.CREDIT,
            noteDate: dto.date || new Date(),
            narration: dto.particulars || `Imported ${dto.voucherType}`,
            totalAmount: amount,
            ...(linkedPurchase ? { purchaseId: linkedPurchase.id, saleId: null } : {}),
            ...(linkedSale ? { saleId: linkedSale.id, purchaseId: null } : {})
        };
        try {
            const note = await prisma.debitCreditNote.create({
                data: {
                    noteNo,
                    type: noteType,
                    sourceType,
                    agencyId: agency?.id || null,
                    branchId: branch.id,
                    importKey,
                    status: DebitCreditNoteStatus.PENDING,
                    createdById: actor.id,
                    ...data,
                    particulars: {
                        create: [{
                            description: categoryPath || `Imported ${normalizedType}`,
                            amount,
                            entryType: dto.debitAmount > 0
                                ? EntryType.DEBIT
                                : EntryType.CREDIT
                        }]
                    }
                }
            });
            return { note, skipped: false };
        } catch (error: any) {
            // The schema also protects branch + agency + note number. If two
            // uploads race, treat the winner as the duplicate to skip.
            if (error?.code === "P2002") {
                // importKey is the authoritative idempotency key and is a
                // standalone unique field. The note-number/path lookup below
                // cannot find rows whose note metadata differs, so always
                // resolve the unique-key conflict first (especially when two
                // uploads race).
                const duplicateByImportKey = await prisma.debitCreditNote.findUnique({
                    where: { importKey },
                    select: {
                        id: true,
                        status: true,
                        agencyId: true,
                        categoryPath: true,
                        sourceInvoiceNo: true,
                        purchase: { select: { invoiceNo: true } },
                        sale: { select: { invoiceNo: true } }
                    }
                });
                if (duplicateByImportKey) {
                    return { note: duplicateByImportKey, skipped: true };
                }

                const duplicateCandidates = await prisma.debitCreditNote.findMany({
                    where: { noteNo, sourceType, type: noteType },
                    select: {
                        id: true,
                        status: true,
                        agencyId: true,
                        categoryPath: true,
                        sourceInvoiceNo: true,
                        purchase: { select: { invoiceNo: true } },
                        sale: { select: { invoiceNo: true } }
                    }
                });
                const duplicate = duplicateCandidates.filter(candidate =>
                    duplicateValue(candidate.categoryPath) === importedPath &&
                    duplicateValue(
                        candidate.sourceInvoiceNo ||
                        candidate.purchase?.invoiceNo ||
                        candidate.sale?.invoiceNo
                    ) === importedInvoiceNo
                );
                if (duplicate.length === 1) {
                    return { note: duplicate[0], skipped: true };
                }
            }
            throw error;
        }
    }

    static async importInvoiceTransaction(
        actor: any,
        dto: JournalImportDTO
    ) {

        const voucherType =
            dto.voucherType
                ?.trim()
                .toUpperCase();

        if (this.isInwardDebitCreditNoteImportRow(dto)) {
            return this.importInwardPurchaseNote(actor, dto);
        }

        if (this.isCancelledTransactionImportRow(dto)) {
            return this.createCancelledSaleTransaction(actor, dto);
        }

        // Transaction imports do not create a Journal record, but their
        // particulars still represent a journal head (normally the agency
        // ledger). Ensure that head exists before creating the transaction so
        // a transaction import does not depend on a separately imported
        // journal file.
        if (voucherType === "TAX INVOICE") {
            await this.resolveOrCreateJournalHead(actor, dto);
        }

        if (this.isHiringChargeImportRow(dto)) {
            return this.importHiringChargeTransaction(actor, dto);
        }

        if (voucherType === "TAX INVOICE") {

                const payload =
                    await this.buildSaleTransactionPayload(
                        actor,
                        dto
                    );

                const transaction =
                    await TransactionService.createTransaction(
                        actor,
                        payload,
                        {
                            allowImportPartialSettlement: true
                        }
                    );

            if (transaction.status === TransactionStatus.PENDING) {
                await TransactionService.approveTransaction(
                    actor,
                    transaction.id,
                    {
                        allowImportPartialSettlement: true
                    }
                );
            }

            return;
        }

        if (["PURCHASE", "RCM PURCHASE", "IGST PURCHASE", "GST PURCHASE", "CST PURCHASE", "DISCOUNT PURCHASE", "HIGH SEAS PURCHASE", "IMPORT PURCHASE", "VAT PURCHASE", "INTEREST SAUNDRY CREDITORS"].includes(voucherType || "")) {
            const importedType = normalizeImportedTransactionType(
                dto.accountingVoucherType
            );
            const importKey = buildTransactionImportKey(
                "PURCHASE_TRANSACTION",
                normalizeImportedPartyName(dto.particulars),
                dto.voucherNo,
                dto.invoiceNo,
                dto.date?.toISOString().slice(0, 10) || "",
                importedType,
                dto.debitAmount,
                dto.creditAmount
            );
            const existing = await prisma.transaction.findUnique({
                where: { importKey }
            });

            if (existing) {
                if (existing.status === TransactionStatus.PENDING) {
                    await TransactionService.approveTransaction(actor, existing.id);
                }
                return;
            }

            const payload =
                await this.buildPurchaseTransactionPayload(
                    actor,
                    dto
                );
            const transaction =
                await TransactionService.createTransaction(
                    actor,
                    payload
                );
            if (transaction.status === TransactionStatus.PENDING) {
                await TransactionService.approveTransaction(
                    actor,
                    transaction.id
                );
            }

            return;
        }

        throw new Error("Unsupported Voucher Type");
    }

    private static isHiringChargeImportRow(dto: JournalImportDTO) {
        return /\bHIRING\s+CHARGES?\b/i.test(
            [dto.particulars, ...Object.values(dto.raw || {})].join(" ")
        );
    }

    private static async importHiringChargeTransaction(
        actor: any,
        dto: JournalImportDTO
    ) {
        const amount = Number(dto.debitAmount || dto.creditAmount || 0);
        if (!Number.isFinite(amount) || amount <= 0) {
            throw new Error(`Hiring Charges voucher ${dto.voucherNo} has no valid amount`);
        }

        const journalDto: JournalImportDTO = {
            ...dto,
            voucherType: "HIRING CHARGES",
            debitAmount: 0,
            creditAmount: amount,
            particulars: dto.particulars || "Hiring Charges"
        };
        const payload = await this.buildJournalPayload(actor, journalDto);
        const journal = await JournalService.createJournal(actor, payload);
        return JournalService.approveJournal(actor, journal.id);
    }

    private static async createCancelledSaleTransaction(
        actor: any,
        dto: JournalImportDTO
    ) {
        const candidates = this.journalInvoiceCandidates(dto);
        const sale = await prisma.sale.findFirst({
            where: {
                OR: candidates.flatMap(candidate => [
                    { invoiceNo: { equals: candidate, mode: "insensitive" as const } },
                    { voucherNo: { equals: candidate, mode: "insensitive" as const } }
                ])
            }
        });

        if (!sale) {
            throw new Error(
                `Cancelled sale not found for transaction voucher ${dto.voucherNo}`
            );
        }

        const branch = sale?.branchId
            ? { id: sale.branchId }
            : await prisma.branch.findFirst({
                where: actor?.branchId
                    ? restrictedBranchWhere()
                    : { isActive: true },
                orderBy: { createdAt: "asc" }
            });

        if (!branch) {
            throw new ApiError(
                `Unable to import cancelled transaction ${dto.voucherNo}: no branch is configured`,
                400
            );
        }

        const transactionNo = `CANCELLED-${dto.voucherNo}`;
        const existing = await prisma.transaction.findUnique({
            where: { transactionNo }
        });

        if (existing) return existing;

        return prisma.transaction.create({
            data: {
                transactionNo,
                status: TransactionStatus.REJECTED,
                settlementType: SettlementType.INVOICE_TO_INVOICE,
                branchId: branch.id,
                direction: TransactionDirection.INWARD,
                suspenseAccount: false,
                agencyId: sale?.agencyId,
                saleId: sale?.id,
                amount: 0,
                referenceNo: dto.invoiceNo || dto.voucherNo,
                remarks: `Cancelled sale transaction imported: ${dto.voucherNo}`,
                createdById: actor?.id,
                createdAt: ExcelImportService.toDate(dto.date) || new Date()
            }
        });
    }

    static async buildSaleTransactionPayload(
        actor: any,
        dto: JournalImportDTO
    ) {

        if (!dto.voucherNo?.trim()) {
            throw new Error("Sales receipt requires a voucher number");
        }

        if (!dto.date) {
            throw new Error(`Sales receipt ${dto.voucherNo} requires a valid date`);
        }

        const importedParty = normalizeImportedPartyName(dto.particulars);
        // Some Tally Tax Invoice rows contain no customer column. Keep the
        // accounting import non-blocking by assigning those rows to one
        // explicit placeholder agency; never infer a real customer from
        // R/OFF, product text, or narration.
        const saleParty = !importedParty || importedParty === "BY" || importedParty === "TO"
            ? "PARTY NOT RECORDED"
            : importedParty;

        let sale: any =
            await this.resolveSaleForJournalTransaction(
                actor,
                dto
            );

        if (!sale) {
            sale = await this.createAccountingOnlySaleForTransactionImport(
                actor,
                dto,
                saleParty
            );

        }

        const bankAccount = await this.resolveImportedBankAccount(sale.branchId);
        const importedType = normalizeImportedTransactionType(
            dto.accountingVoucherType
        );
        // Tax Invoice transaction imports may be accounting-only receipts.
        // When Type is blank, keep the transaction unclassified so approval
        // does not assign it to a Sales Accounts ledger. The source ledger
        // row (for example R/OFF) remains the journal-side classification.

        // Day Book Tax Invoice rows debit the customer with the invoice
        // amount (the sale itself, already imported from the Sales
        // Register); receipt-style rows credit it instead. Accept either
        // single-sided amount as the settlement amount, but reject rows
        // carrying both sides or neither.
        const amount = singleSidedImportAmount(
            dto.debitAmount,
            dto.creditAmount
        );
        if (amount === null) {
            throw new Error(
                `Sales receipt ${dto.voucherNo} must have exactly one positive Debit or Credit amount`
            );
        }

        const importKey = buildTransactionImportKey(
            "SALE_TRANSACTION",
            sale.branchId,
            normalizeImportedPartyName(dto.particulars),
            dto.voucherNo,
            dto.invoiceNo,
            dto.otherReferenceNo,
            dto.date?.toISOString().slice(0, 10) || "",
            importedType,
            amount
        );

        return {

            branchId:
                sale.branchId,

            bankAccountId: bankAccount.id,

            direction:
                TransactionDirection.INWARD,

            settlementType:
                SettlementType.INVOICE_TO_INVOICE,

            suspense:
                false,

            agencyId:
                sale.agencyId,

            saleId:
                sale.id,

            amount:
                amount,

            paymentMode: PaymentMode.ONLINE,
            paymentThrough: PaymentType.CHEQUE,
            referenceNo: `CHQ-${randomUUID().slice(0, 12).toUpperCase()}`,
            type: importedType || undefined,
            importKey,
            transactionDate: dto.date || new Date(),

            remarks:
                this.journalTransactionImportRemark(
                    dto
                )

        };

    }

    static async buildPurchaseTransactionPayload(
        actor: any,
        dto: JournalImportDTO
    ) {

        const purchase =
            await this.resolvePurchaseForJournalTransaction(
                actor,
                dto
            );

        if (!purchase) {

            throw new Error(
                `Purchase not found : ${dto.voucherNo}`
            );

        }

        // `Type` is an optional Excel column naming the Purchase Account
        // head (GST/IGST Purchase). Day Book exports never carry it, and the
        // Purchase was already imported with its GST breakup stored, so
        // derive the head from the Purchase itself and skip the ledger
        // reassignment when neither source gives one (same treatment the
        // Sale path gives a blank Type). The import key below deliberately
        // keeps using only the file-supplied type so the outer dedupe check
        // in importInvoiceTransaction and this one stay identical.
        const importedType = normalizeImportedTransactionType(
            dto.accountingVoucherType
        );
        const effectiveType =
            importedType || deriveImportedPurchaseType(purchase);

        if (effectiveType) {
            await LedgerService.assignPurchaseToImportedType(
                purchase.id,
                effectiveType
            );
        }

        const bankAccount = await this.resolveImportedBankAccount(purchase.branchId);
        const paymentThrough = PaymentType.CHEQUE;
        const importKey = buildTransactionImportKey(
            "PURCHASE_TRANSACTION",
            normalizeImportedPartyName(dto.particulars),
            dto.voucherNo,
            dto.invoiceNo,
            dto.date?.toISOString().slice(0, 10) || "",
            importedType,
            dto.debitAmount,
            dto.creditAmount
        );

        const existingTransaction = await prisma.transaction.findUnique({
            where: { importKey }
        });

        const legacyTransaction = await prisma.transaction.findFirst({
            where: {
                purchaseId: purchase.id,
                branchId: purchase.branchId,
                remarks: this.journalTransactionImportRemark(dto),
                debitCreditNoteId: null
            },
            orderBy: { createdAt: "asc" }
        });

        if (
            !existingTransaction &&
            legacyTransaction &&
            !legacyTransaction.importKey
        ) {
            await prisma.transaction.update({
                where: { id: legacyTransaction.id },
                data: {
                    importKey,
                    type: effectiveType || legacyTransaction.type || undefined,
                    transactionDate: dto.date || legacyTransaction.createdAt,
                    bankAccountId: bankAccount.id
                }
            });
        }

        const approvedDebitNotes = purchase.debitCreditNotes
            .filter(note =>
                note.type === DebitCreditNoteType.DEBIT_NOTE &&
                !note.transaction
            )
            .reduce((sum, note) => sum + Number(note.totalAmount), 0);
        const approvedCreditNotes = purchase.debitCreditNotes
            .filter(note =>
                note.type === DebitCreditNoteType.CREDIT_NOTE &&
                !note.transaction
            )
            .reduce((sum, note) => sum + Number(note.totalAmount), 0);
        const allocated = purchase.allocations.reduce(
            (sum, allocation) => sum + Number(allocation.allocatedAmount),
            0
        );
        const reusableTransaction = existingTransaction || legacyTransaction;
        const outstanding = reusableTransaction
            ? Number(reusableTransaction.amount)
            : Math.round((
                Number(purchase.grandTotal) -
                approvedDebitNotes +
                approvedCreditNotes -
                allocated
            ) * 100) / 100;

        if (outstanding <= 0) {
            throw new Error(
                `Purchase ${purchase.invoiceNo} is already fully settled`
            );
        }

        return {

            branchId: purchase.branchId,

            bankAccountId: bankAccount.id,

            direction:
                TransactionDirection.OUTWARD,

            settlementType:
                SettlementType.INVOICE_TO_INVOICE,

            suspense: false,

            agencyId:
                purchase.agencyId,

            purchaseId:
                purchase.id,

            amount: outstanding,

            paymentMode: PaymentMode.ONLINE,
            paymentThrough,
            referenceNo: `CHQ-${randomUUID().slice(0, 12).toUpperCase()}`,
            voucherType: VoucherType.BANK_PAYMENT,
            type: effectiveType || undefined,
            importKey,
            transactionDate: dto.date || new Date(),

            remarks:
                this.journalTransactionImportRemark(
                    dto
                )

        };

    }

    private static async resolveImportedBankAccount(branchId: string) {
        const existing = await prisma.bankAccount.findFirst({
            where: {
                branchId,
                bankName: { equals: "Bank of Maharashtra", mode: "insensitive" },
                isActive: true
            }
        });
        if (existing) return existing;

        return prisma.bankAccount.create({
            data: {
                branchId,
                bankName: "Bank of Maharashtra",
                bankBranchName: "Imported Account",
                accountNumber: `IMPORT-BOM-${branchId.slice(0, 8).toUpperCase()}`,
                ifscCode: "MAHB0000000",
                isActive: true
            }
        });
    }

    private static journalTransactionImportRemark(
        dto: JournalImportDTO
    ) {

        return `Imported Day Book ${dto.voucherNo}`;

    }

    private static journalInvoiceCandidates(
        dto: JournalImportDTO
    ) {

        const values = [
            dto.invoiceNo,
            dto.voucherNo,
            dto.otherReferenceNo
        ];

        const candidates = new Set<string>();

        for (const value of values) {

            const normalized =
                value
                    ?.trim();

            if (normalized) {
                candidates.add(normalized);
                candidates.add(normalized.toUpperCase());
            }

        }

        return Array.from(candidates);

    }

    private static async resolveSaleForJournalTransaction(
        actor: any,
        dto: JournalImportDTO
    ) {

        const candidates =
            this.journalInvoiceCandidates(dto);

        const matchInvoiceCandidates =
            candidates.flatMap(candidate => [
                {
                    invoiceNo: {
                        equals: candidate,
                        mode: "insensitive" as const
                    }
                },
                {
                    otherReference: {
                        equals: candidate,
                        mode: "insensitive" as const
                    }
                },
                {
                    voucherNo: {
                        equals: candidate,
                        mode: "insensitive" as const
                    }
                }
            ]);

        const saleWhere: any = {
            status: SalesStatus.APPROVED,
            ...branchIdFilter(actor)
        };
        const saleInclude = {
            agency: true,
            allocations: {
                select: { allocatedAmount: true }
            },
            debitCreditNotes: {
                where: { status: DebitCreditNoteStatus.APPROVED },
                select: {
                    type: true,
                    totalAmount: true
                }
            }
        };
        const sales = candidates.length > 0
            ? await prisma.sale.findMany({
                where: {
                    ...saleWhere,
                    OR: matchInvoiceCandidates
                },
                include: saleInclude,
                take: 25
            })
            : [];

        const importedParty = normalizeImportedPartyName(dto.particulars);
        const hasImportedParty = Boolean(importedParty) &&
            importedParty !== "BY" &&
            importedParty !== "TO";
        let matches = hasImportedParty
            ? sales.filter(sale =>
                normalizeImportedPartyName(sale.agency.name) === importedParty
            )
            : sales;

        if (matches.length > 1 && dto.date) {
            const date = dto.date.toISOString().slice(0, 10);
            const dated = matches.filter(sale =>
                sale.invoiceDate.toISOString().slice(0, 10) === date
            );
            if (dated.length > 0) matches = dated;
        }

        if (matches.length > 1) {
            throw new Error(
                `Sale match is ambiguous for ${dto.invoiceNo || dto.voucherNo} and ${dto.particulars}`
            );
        }

        if (matches.length === 1) return matches[0];

        // A Tax Invoice must always settle its own invoice.  Falling back to
        // the oldest open invoice for the same customer can post the receipt
        // to an unrelated sale and then surface the misleading
        // "Invoice outstanding has changed" error.
        return null;

    }

    /**
     * Tally ledger exports can contain Tax Invoice rows without the item/GST
     * columns required by the Sales Register importer.  Create a clearly
     * marked accounting-only sale for those rows so the normal sale and
     * transaction approval paths still produce a balanced voucher and the
     * imported Type can appear in Trial Balance.  No inventory is moved.
     */
    private static async createAccountingOnlySaleForTransactionImport(
        actor: any,
        dto: JournalImportDTO,
        partyName: string
    ) {
        const invoiceNo = String(dto.invoiceNo || dto.voucherNo || "").trim();
        const amount = Number(dto.creditAmount || 0);

        if (!invoiceNo || !dto.date || amount <= 0 || dto.debitAmount > 0) {
            throw new Error(
                `Tax Invoice ${invoiceNo || dto.voucherNo} cannot be created from this row. ` +
                "It requires a date and one positive Credit amount."
            );
        }

        const existing = await prisma.sale.findFirst({
            where: {
                OR: [
                    { invoiceNo: { equals: invoiceNo, mode: "insensitive" } },
                    { voucherNo: { equals: invoiceNo, mode: "insensitive" } }
                ]
            },
            select: { invoiceNo: true, status: true }
        });
        if (existing) {
            throw new Error(
                `Sale invoice ${invoiceNo} already exists with status ${existing.status} but does not match this transaction row.`
            );
        }

        const branch = await prisma.branch.findFirst({
            where: { ...restrictedBranchWhere(), isActive: true },
            orderBy: { createdAt: "asc" }
        });
        if (!branch) {
            throw new Error("No active branch is available for the Tax Invoice import");
        }

        let agency = await prisma.agency.findFirst({
            where: {
                name: { equals: partyName, mode: "insensitive" }
            }
        });
        if (!agency) {
            agency = await prisma.agency.create({
                data: { name: partyName, type: AgencyType.CLIENT }
            });
            await assignImportedAgency(prisma, agency, branch.id);
        } else if (agency.type === AgencyType.VENDOR) {
            agency = await prisma.agency.update({
                where: { id: agency.id },
                data: { type: AgencyType.BOTH }
            });
        }

        const sale = await SalesService.createImportedServiceSale(actor, {
            agencyId: agency.id,
            branchId: branch.id,
            invoiceNo,
            voucherNo: invoiceNo,
            invoiceDate: dto.date.toISOString(),
            voucherDate: dto.date.toISOString(),
            items: [],
            importedTotals: {
                subTotal: amount,
                totalCGST: 0,
                totalSGST: 0,
                totalIGST: 0,
                totalGST: 0,
                roundOff: 0,
                grandTotal: amount
            },
            remarks: `Accounting-only sale imported from Transaction Import; Type: ${
                normalizeImportedTransactionType(dto.accountingVoucherType)
            }`
        });

        return SalesService.approveSale(actor, sale.id);
    }

    private static async resolvePurchaseForJournalTransaction(
        actor: any,
        dto: JournalImportDTO,
        allowSettledFifo = false,
        allowVendorPartyFallback = true
    ) {
        const candidates = this.journalInvoiceCandidates(dto);

        const matchInvoiceCandidates =
            candidates.flatMap(candidate => [
                {
                    invoiceNo: {
                        equals: candidate,
                        mode: "insensitive" as const
                    }
                },
                {
                    otherReference: {
                        equals: candidate,
                        mode: "insensitive" as const
                    }
                }
            ]);

        const purchaseWhere = {
            status: PurchaseStatus.APPROVED,
            ...branchIdFilter(actor)
        };
        const purchaseInclude = {
            agency: true,
            allocations: {
                select: { allocatedAmount: true }
            },
            debitCreditNotes: {
                where: { status: DebitCreditNoteStatus.APPROVED },
                select: {
                    type: true,
                    totalAmount: true,
                    transaction: { select: { id: true } }
                }
            }
        };

        const purchases = candidates.length > 0
            ? await prisma.purchase.findMany({

            where: {
                ...purchaseWhere,
                OR: matchInvoiceCandidates
            },
            include: purchaseInclude,
            take: 25
        })
            : [];

        const importedParty = normalizeImportedPartyName(dto.particulars);
        let matches = importedParty
            ? purchases.filter(purchase =>
                normalizeImportedPartyName(purchase.agency.name) === importedParty
            )
            : purchases;

        if (matches.length > 1 && dto.date) {
            const date = dto.date.toISOString().slice(0, 10);
            const dated = matches.filter(purchase =>
                purchase.invoiceDate?.toISOString().slice(0, 10) === date
            );
            if (dated.length > 0) matches = dated;
        }

        if (matches.length > 1) {
            throw new Error(
                `Purchase match is ambiguous for ${dto.invoiceNo || dto.voucherNo} and ${dto.particulars}`
            );
        }

        if (matches.length === 1) return matches[0];
        if (!allowVendorPartyFallback) return null;
        if (!importedParty) return null;

        // Vch No. on note rows is the note number, not a Purchase invoice.
        // Fall back to the same vendor's oldest approved outstanding Purchase.
        const fifoPurchases = await prisma.purchase.findMany({
            where: purchaseWhere,
            include: purchaseInclude,
            orderBy: [
                { invoiceDate: "asc" },
                { createdAt: "asc" }
            ]
        });

        const vendorPurchases = fifoPurchases.filter(purchase =>
            normalizeImportedPartyName(purchase.agency.name) === importedParty
        );

        const outstandingPurchase = vendorPurchases.find(purchase => {

            const allocated = purchase.allocations.reduce(
                (sum, allocation) =>
                    sum + Number(allocation.allocatedAmount),
                0
            );
            const debitNotes = purchase.debitCreditNotes
                .filter(note =>
                    note.type === DebitCreditNoteType.DEBIT_NOTE &&
                    !note.transaction
                )
                .reduce((sum, note) => sum + Number(note.totalAmount), 0);
            const creditNotes = purchase.debitCreditNotes
                .filter(note =>
                    note.type === DebitCreditNoteType.CREDIT_NOTE &&
                    !note.transaction
                )
                .reduce((sum, note) => sum + Number(note.totalAmount), 0);

            return Number(purchase.grandTotal) - debitNotes + creditNotes - allocated > 0;
        });

        return outstandingPurchase ||
            (allowSettledFifo ? vendorPurchases[0] : null) ||
            null;

    }
}
