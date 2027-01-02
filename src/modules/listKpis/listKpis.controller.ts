import { RequestHandler } from "express";
import { parseISTDateRange } from "../../core/utils/loc.utils";
import { ListKpiService } from "./listKpis.service";

type Filters = Record<string, string | undefined>;

const handler = (load: (actor: any, filters: Filters) => Promise<unknown>): RequestHandler =>
    async (req, res, next) => {
        try {
            const filters: Filters = {};
            for (const [key, value] of Object.entries(req.query)) {
                if (typeof value === "string" && value.trim()) filters[key] = value.trim();
            }
            res.status(200).json({ success: true, data: await load((req as any).user, filters) });
        } catch (error) {
            next(error);
        }
    };

/** Order and note lists filter on real dates; the query only carries the day. */
const withDates = ({ fromDate, toDate, ...rest }: Filters) => ({ ...rest, ...parseISTDateRange(fromDate, toDate) });

export const purchaseOrderKpis = handler((actor, filters) => ListKpiService.purchaseOrders(actor, withDates(filters)));
export const salesOrderKpis = handler((actor, filters) => ListKpiService.salesOrders(actor, withDates(filters)));
export const noteKpis = handler((actor, filters) => ListKpiService.notes(actor, withDates(filters)));
export const transactionKpis = handler((actor, filters) => ListKpiService.transactions(actor, filters as any));
export const productKpis = handler((actor, filters) => ListKpiService.products(actor, filters));
export const agencyKpis = handler((_actor, filters) => ListKpiService.agencies(filters as any));
export const agencyOutstandingKpis = handler((actor, filters) => ListKpiService.agencyOutstanding(actor, filters.branchId));
