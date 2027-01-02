import { Prisma } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/client";
import { prisma } from "../../config/db";

const commonSums = {
    totalGSTAmount: true,
    totalCGSTAmount: true,
    totalSGSTAmount: true,
    totalIGSTAmount: true,
    grandTotal: true,
    roundOffAmount: true,
    tdsAmount: true,
    tcsAmount: true
} as const;

type Aggregate = { _count: { _all: number }; _sum: Record<string, unknown> };

function summarize(result: Aggregate, subtotalField: string) {
    const amount = (field: string) => Number(result._sum[field] ?? 0);
    // Stored invoice totals remain authoritative, including imported adjustments.
    const adjustmentAmount = new Decimal(String(result._sum.grandTotal ?? 0))
        .minus(String(result._sum[subtotalField] ?? 0))
        .minus(String(result._sum.totalGSTAmount ?? 0));
    return {
        totalInvoices: result._count._all,
        subtotalAmount: amount(subtotalField),
        gstAmount: amount("totalGSTAmount"),
        grandTotal: amount("grandTotal"),
        cgstAmount: amount("totalCGSTAmount"),
        sgstAmount: amount("totalSGSTAmount"),
        igstAmount: amount("totalIGSTAmount"),
        roundOffAmount: amount("roundOffAmount"),
        tdsAmount: amount("tdsAmount"),
        tcsAmount: amount("tcsAmount"),
        adjustmentAmount: Number(adjustmentAmount)
    };
}

/** Aggregate every matching invoice, independently of list pagination. */
export async function getPurchaseRegisterSummary(where: Prisma.PurchaseWhereInput) {
    const result = await prisma.purchase.aggregate({
        where,
        _count: { _all: true },
        _sum: { ...commonSums, subtotalAmount: true }
    });
    return summarize(result, "subtotalAmount");
}

export async function getSalesRegisterSummary(where: Prisma.SaleWhereInput) {
    const result = await prisma.sale.aggregate({
        where,
        _count: { _all: true },
        _sum: { ...commonSums, subTotalAmount: true }
    });
    return summarize(result, "subTotalAmount");
}
