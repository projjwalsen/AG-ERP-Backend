import {
    AgencyType,
    DebitCreditNoteStatus,
    PaymentType,
    Prisma,
    ProductUsage,
    PurchaseOrderStatus,
    PurchaseStatus,
    SalesOrderStatus,
    SalesStatus,
    TransactionStatus,
} from "@prisma/client";
import { prisma } from "../../config/db";
import { branchIdFilter } from "../../core/branchAccess.util";
import { AgencyService } from "../agency/agency.service";
import { DebitCreditNoteService, ListNoteQuery } from "../debitCreditNote/debitCreditNote.service";
import { ProductService } from "../product_master/product.service";
import { ListPurchaseOrderQuery, PurchaseOrderService } from "../PurchOrder/po.service";
import { ReportingService } from "../reports/reporting.service";
import { ListSalesOrderQuery, SalesOrderService } from "../SalesOrder/so.service";
import { ADVANCE_ENTRIES, TransactionListQuery, TransactionService } from "../transaction/transac.service";

const OUTSTANDING_CACHE_MS = 10 * 60 * 1000;
const outstandingCache = new Map<string, { expires: number; result: ReturnType<typeof ReportingService.getOutstandingTotals> }>();

type Total = { count: number; amount: number };

const money = (value: unknown) => Math.round(Number(value || 0) * 100) / 100;

const total = (row: { _count: number; _sum: Record<string, unknown> }, field: string): Total => ({
    count: row._count,
    amount: money(row._sum[field]),
});

/** First moment of the current month in India. */
const monthStart = () => {
    const offset = 5.5 * 60 * 60 * 1000;
    const today = new Date(Date.now() + offset);
    return new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1) - offset);
};

/**
 * Totals shown above each list. They cover every record matching the list's
 * filters, not only the visible page. Status is left out of the filters because
 * the cards themselves split by status.
 */
export class ListKpiService {
    static async purchaseOrders(actor: any, query: ListPurchaseOrderQuery) {
        const where = PurchaseOrderService.listWhere(actor, { ...query, status: undefined });
        const orders = (extra: Prisma.PurchaseOrderWhereInput) =>
            prisma.purchaseOrder.aggregate({ where: { AND: [where, extra] }, _count: true, _sum: { grandTotal: true } });

        const [all, pending, approved, toBill, billed, advance] = await Promise.all([
            orders({ status: { not: PurchaseOrderStatus.REJECTED } }),
            orders({ status: PurchaseOrderStatus.PENDING }),
            orders({ status: PurchaseOrderStatus.APPROVED }),
            orders({
                status: PurchaseOrderStatus.APPROVED,
                purchases: { none: { status: { not: PurchaseStatus.REJECTED } } },
            }),
            prisma.purchase.aggregate({
                where: { status: { not: PurchaseStatus.REJECTED }, purchaseOrder: { is: where } },
                _count: true,
                _sum: { grandTotal: true },
            }),
            prisma.transaction.aggregate({
                where: { status: TransactionStatus.APPROVED, purchaseOrder: { is: where } },
                _count: true,
                _sum: { amount: true },
            }),
        ]);

        return {
            total: total(all, "grandTotal"),
            pending: total(pending, "grandTotal"),
            approved: total(approved, "grandTotal"),
            toBill: total(toBill, "grandTotal"),
            billed: total(billed, "grandTotal"),
            advance: total(advance, "amount"),
        };
    }

    static async salesOrders(actor: any, query: ListSalesOrderQuery) {
        const where = SalesOrderService.listWhere(actor, { ...query, status: undefined });
        const orders = (extra: Prisma.SalesOrderWhereInput) =>
            prisma.salesOrder.aggregate({ where: { AND: [where, extra] }, _count: true, _sum: { grandTotal: true } });

        const [all, pending, approved, toBill, billed, advance] = await Promise.all([
            orders({ status: { not: SalesOrderStatus.REJECTED } }),
            orders({ status: SalesOrderStatus.PENDING }),
            orders({ status: SalesOrderStatus.APPROVED }),
            orders({
                status: SalesOrderStatus.APPROVED,
                sales: { none: { status: { not: SalesStatus.REJECTED } } },
            }),
            prisma.sale.aggregate({
                where: { status: { not: SalesStatus.REJECTED }, salesOrder: { is: where } },
                _count: true,
                _sum: { grandTotal: true },
            }),
            prisma.transaction.aggregate({
                where: { status: TransactionStatus.APPROVED, salesOrder: { is: where } },
                _count: true,
                _sum: { amount: true },
            }),
        ]);

        return {
            total: total(all, "grandTotal"),
            pending: total(pending, "grandTotal"),
            approved: total(approved, "grandTotal"),
            toBill: total(toBill, "grandTotal"),
            billed: total(billed, "grandTotal"),
            advance: total(advance, "amount"),
        };
    }

    static async notes(actor: any, query: ListNoteQuery) {
        const where = DebitCreditNoteService.listWhere(actor, { ...query, status: undefined });
        const notes = (extra: Prisma.DebitCreditNoteWhereInput) =>
            prisma.debitCreditNote.aggregate({
                where: { AND: [where, extra] },
                _count: true,
                _sum: { totalAmount: true, taxableAmount: true, cgstAmount: true, sgstAmount: true, igstAmount: true },
            });

        const [approved, pending, rejected, month] = await Promise.all([
            notes({ status: DebitCreditNoteStatus.APPROVED }),
            notes({ status: DebitCreditNoteStatus.PENDING }),
            notes({ status: DebitCreditNoteStatus.REJECTED }),
            notes({ status: DebitCreditNoteStatus.APPROVED, noteDate: { gte: monthStart() } }),
        ]);

        return {
            approved: total(approved, "totalAmount"),
            pending: total(pending, "totalAmount"),
            rejected: total(rejected, "totalAmount"),
            thisMonth: total(month, "totalAmount"),
            taxable: money(approved._sum.taxableAmount),
            cgst: money(approved._sum.cgstAmount),
            sgst: money(approved._sum.sgstAmount),
            igst: money(approved._sum.igstAmount),
        };
    }

    static async transactions(actor: any, query: TransactionListQuery) {
        const where = TransactionService.listWhere(actor, { ...query, status: undefined });
        const entries = (extra: Prisma.TransactionWhereInput) =>
            prisma.transaction.aggregate({ where: { AND: [where, extra] }, _count: true, _sum: { amount: true } });
        const approved = { status: TransactionStatus.APPROVED };
        const approvedAdvance: Prisma.TransactionWhereInput = { AND: [approved, ADVANCE_ENTRIES] };

        const [all, month, pending, cash, suspense, advance, adjusted] = await Promise.all([
            entries(approved),
            entries({ ...approved, transactionDate: { gte: monthStart() } }),
            entries({ status: TransactionStatus.PENDING }),
            entries({ ...approved, paymentThrough: PaymentType.CASH }),
            entries({ suspenseAccount: true, status: { not: TransactionStatus.REJECTED } }),
            entries(approvedAdvance),
            prisma.transactionAllocation.aggregate({
                where: { transaction: { is: { AND: [where, approvedAdvance] } } },
                _sum: { allocatedAmount: true },
            }),
        ]);

        const approvedTotal = total(all, "amount");
        const cashTotal = total(cash, "amount");
        const advanceTotal = total(advance, "amount");
        return {
            approved: approvedTotal,
            thisMonth: total(month, "amount"),
            pending: total(pending, "amount"),
            cash: cashTotal.amount,
            bank: money(approvedTotal.amount - cashTotal.amount),
            suspense: total(suspense, "amount"),
            advance: advanceTotal,
            advanceUnadjusted: money(advanceTotal.amount - Number(adjusted._sum.allocatedAmount || 0)),
        };
    }

    static async products(actor: any, query: { search?: string; category?: string; branchId?: string }) {
        const branch = branchIdFilter(actor, query.branchId);
        const products = await prisma.product.findMany({
            where: ProductService.listWhere(query),
            select: {
                isActive: true,
                hsnNo: true,
                applicableGST: true,
                usageType: true,
                minimumStockKG: true,
                inventories: { where: branch, select: { currentStockKG: true } },
                // Same valuation as the dashboard: quantity in KG × batch purchase price.
                inventoryBatches: { where: { ...branch, isActive: true }, select: { availableQtyKG: true, purchasePrice: true } },
            },
        });

        const result = {
            total: products.length, active: 0, stockKG: 0, stockValue: 0,
            inStock: 0, lowStock: 0, outOfStock: 0, missingTax: 0, missingHsn: 0, missingGst: 0,
        };
        for (const product of products) {
            const stock = product.inventories.reduce((sum, row) => sum + Number(row.currentStockKG), 0);
            result.stockKG += stock;
            for (const batch of product.inventoryBatches) {
                result.stockValue += Number(batch.availableQtyKG) * Number(batch.purchasePrice);
            }
            const noHsn = !product.hsnNo?.trim();
            const noGst = product.applicableGST === null;
            if (noHsn) result.missingHsn++;
            if (noGst) result.missingGst++;
            if (noHsn || noGst) result.missingTax++;
            if (!product.isActive) continue;
            result.active++;
            if (stock > 0) result.inStock++;
            if (product.usageType !== ProductUsage.NORMAL) continue;
            if (stock <= 0) result.outOfStock++;
            else if (product.minimumStockKG && stock < Number(product.minimumStockKG)) result.lowStock++;
        }
        result.stockKG = Math.round(result.stockKG * 1000) / 1000;
        result.stockValue = money(result.stockValue);
        return result;
    }

    static async agencies(query: Parameters<typeof AgencyService.listWhere>[0]) {
        const agencies = await prisma.agency.findMany({
            where: AgencyService.listWhere(query),
            select: { type: true, gstin: true },
        });
        const ofType = (type: AgencyType) => agencies.filter((agency) => agency.type === type).length;
        const both = ofType(AgencyType.BOTH);
        return {
            total: agencies.length,
            vendors: ofType(AgencyType.VENDOR) + both,
            clients: ofType(AgencyType.CLIENT) + both,
            both,
            missingGstin: agencies.filter((agency) => !agency.gstin?.trim()).length,
        };
    }

    /**
     * Receivable and payable for the agency page. Taken from the Outstanding
     * report so both always show the same figure. That report is slow, so the
     * result is kept for a few minutes per set of branches.
     */
    static agencyOutstanding(actor: any, branchId?: string) {
        const allowed = branchIdFilter(actor, branchId).branchId;
        const key = JSON.stringify(allowed ?? "ALL");
        const cached = outstandingCache.get(key);
        if (cached && cached.expires > Date.now()) return cached.result;

        const result = ReportingService.getOutstandingTotals(actor, branchId);
        outstandingCache.set(key, { result, expires: Date.now() + OUTSTANDING_CACHE_MS });
        result.catch(() => outstandingCache.delete(key));
        return result;
    }
}
