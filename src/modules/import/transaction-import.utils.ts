import {
    DebitCreditNoteType,
    EntryType,
    TransactionDirection
} from "@prisma/client";
import { createHash } from "crypto";

export const normalizeImportedTransactionType = (value: unknown) =>
    String(value || "")
        .replace(/_/g, " ")
        .replace(/\bSALE\b/gi, "SALES")
        .replace(/\s*@\s*/g, " @")
        .replace(/\s+/g, " ")
        .trim()
        .toUpperCase();

export const normalizeImportedTransactionPath = (value: unknown) =>
    String(value || "").replace(/\\/g, "/").split(/[/>]/)
        .map(part => part.replace(/_/g, " ").replace(/\s+/g, " ").trim())
        .filter(Boolean).join(" / ");

export const importedTransactionTypeFromPath = (value: unknown) => {
    const path = normalizeImportedTransactionPath(value);
    return normalizeImportedTransactionType(path.split(" / ").pop() || "");
};

/**
 * Purchase Account head for a Purchase that was already imported (e.g. from
 * the Purchase Register), derived from its stored GST breakup instead of an
 * Excel `Type` column. Intra-state purchases carry CGST+SGST, inter-state
 * purchases carry IGST, and the two never mix on one invoice, so the head is
 * unambiguous. Mixed or tax-free purchases return "" and keep the ledger
 * they were already posted to.
 */
export const deriveImportedPurchaseType = (purchase: {
    totalIGSTAmount?: unknown;
    totalCGSTAmount?: unknown;
    totalSGSTAmount?: unknown;
}): string => {
    const igst = Number(purchase?.totalIGSTAmount || 0);
    const cgst = Number(purchase?.totalCGSTAmount || 0);
    const sgst = Number(purchase?.totalSGSTAmount || 0);
    if (igst > 0 && cgst + sgst === 0) return "IGST PURCHASE";
    if (cgst + sgst > 0 && igst === 0) return "GST PURCHASE";
    return "";
};

/**
 * Amount of an imported invoice-transaction row. Day Book invoice rows carry
 * the invoice amount on one side only (Purchases credit the supplier, Tax
 * Invoices debit the customer), while receipt-style rows carry it as a
 * credit. Exactly one side must be positive; both or neither is ambiguous
 * and returns null so the caller can reject the row.
 */
export const singleSidedImportAmount = (
    debitAmount: unknown,
    creditAmount: unknown
): number | null => {
    const debit = Number(debitAmount || 0);
    const credit = Number(creditAmount || 0);
    if ((debit > 0) === (credit > 0)) return null;
    return credit > 0 ? credit : debit;
};

export const normalizeImportedPartyName = (value: unknown) =>
    String(value || "")
        .replace(/\s*\(?DRS?\.?\)?\s*$/i, "")
        .replace(/\s+(?:-\s*)?CRS?\s*$/i, "")
        .replace(/[^A-Z0-9]+/gi, " ")
        .replace(/\s+/g, " ")
        .trim()
        .toUpperCase();

export const buildTransactionImportKey = (...parts: unknown[]) =>
    createHash("sha256")
        .update(parts.map(part => String(part ?? "").trim()).join("|"))
        .digest("hex");

export const importedPurchaseNotePosting = (
    noteType: DebitCreditNoteType
) => noteType === DebitCreditNoteType.DEBIT_NOTE
    ? {
        direction: TransactionDirection.INWARD,
        noteVendorEntryType: EntryType.DEBIT,
        purchaseEntryType: EntryType.CREDIT,
        bankEntryType: EntryType.DEBIT,
        settlementVendorEntryType: EntryType.CREDIT
    }
    : {
        direction: TransactionDirection.OUTWARD,
        noteVendorEntryType: EntryType.CREDIT,
        purchaseEntryType: EntryType.DEBIT,
        bankEntryType: EntryType.CREDIT,
        settlementVendorEntryType: EntryType.DEBIT
    };
