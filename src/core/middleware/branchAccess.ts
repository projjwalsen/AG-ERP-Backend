import { NextFunction, Request, Response, Router } from "express";
import { prisma } from "../../config/db";
import { findMaharashtraBranch } from "../../modules/branch/master-branch";
import { assignedBranchIds, isAllBranchAccess } from "../branchAccess.util";
import { branchRules, runInBranchScope, runWithoutBranchScope } from "../branchScope";
import { ApiError } from "./errorHandler";

const isWrite = (req: Request) => !["GET", "HEAD", "OPTIONS"].includes(req.method);

const denied = () => new ApiError("You do not have access to this branch's data", 403);

type Refs = {
    branch: Set<string>;
    product: Set<string>;
    agency: Set<string>;
    records: Map<string, Set<string>>;
};

/** Body fields that point at a branch-owned record. */
const RECORD_FIELDS: Record<string, string> = {
    saleId: "sale",
    purchaseId: "purchase",
    bankAccountId: "bankAccount",
    purchaseOrderId: "purchaseOrder",
    salesOrderId: "salesOrder",
    transactionId: "transaction",
    journalId: "journal",
};

export function collectRefs(
    value: unknown,
    refs: Refs = { branch: new Set(), product: new Set(), agency: new Set(), records: new Map() }
): Refs {
    if (Array.isArray(value)) {
        for (const row of value) collectRefs(row, refs);
        return refs;
    }
    if (!value || typeof value !== "object") return refs;

    const addRecord = (model: string, id: string) =>
        refs.records.set(model, (refs.records.get(model) ?? new Set()).add(id));

    for (const [key, child] of Object.entries(value)) {
        if ((key === "branchIds" || key === "branches") && Array.isArray(child)) {
            for (const id of child) if (typeof id === "string" && id) refs.branch.add(id);
        }
        if (typeof child !== "string") {
            collectRefs(child, refs);
        } else if (child.trim()) {
            const id = child.trim();
            if (key === "branchId") refs.branch.add(id);
            else if (/productId$/i.test(key)) refs.product.add(id);
            else if (/agencyId$/i.test(key)) refs.agency.add(id);
            else if (key === "invoiceId") {
                addRecord("sale", id);
                addRecord("purchase", id);
            } else if (RECORD_FIELDS[key]) addRecord(RECORD_FIELDS[key], id);
        }
    }
    return refs;
}

/** Products and agencies used in an entry must be assigned to the entry's branch. */
async function requireAssigned(refs: Refs, branchId: string) {
    const outside = (ids: Set<string>) => ({
        id: { in: [...ids] },
        branches: { none: { branchId, isActive: true } },
    });
    const [product, agency] = await Promise.all([
        refs.product.size
            ? prisma.product.findFirst({ where: outside(refs.product), select: { name: true } })
            : null,
        refs.agency.size
            ? prisma.agency.findFirst({ where: outside(refs.agency), select: { name: true } })
            : null,
    ]);
    if (product) throw new ApiError(`Product "${product.name}" is not assigned to the selected branch`, 400);
    if (agency) throw new ApiError(`Agency "${agency.name}" is not assigned to the selected branch`, 400);
}

const ENTRY_ROUTES = new Set([
    "/api/sales", "/api/purchases", "/api/transactions", "/api/journal", "/api/manufacturing",
    "/api/debit-credit-notes", "/api/purchase-orders", "/api/sales-orders",
]);

/** Reports built from the Maharashtra Tally files, not from the database. */
const STATIC_MAHARASHTRA_REPORT = /\/reports\/srv1-/i;

/** Runs after authentication. Opens the branch scope for selected-branch users. */
export async function applyBranchAccess(req: Request, next: NextFunction) {
    const actor = (req as any).user;
    const restricted = !isAllBranchAccess(actor);
    const allowed = assignedBranchIds(actor);
    const requested = typeof req.query.branchId === "string" ? req.query.branchId : undefined;

    if (restricted && !allowed.length) throw new ApiError("No branch is assigned to this user", 403);
    if (restricted && requested && !allowed.includes(requested)) throw denied();

    if (isWrite(req)) {
        const refs = collectRefs(req.body);

        if (restricted) {
            if ([...refs.branch].some((id) => !allowed.includes(id))) throw denied();
            if (req.baseUrl === "/api/users" && req.body?.branchAccessType === "ALL") {
                throw new ApiError("You cannot give a user access to all branches", 403);
            }
            for (const [model, ids] of refs.records) {
                const other = await (prisma as any)[model].findFirst({
                    where: { id: { in: [...ids] }, branchId: { notIn: allowed } },
                    select: { id: true },
                });
                if (other) throw denied();
            }
        }

        if (ENTRY_ROUTES.has(req.baseUrl) && (refs.product.size || refs.agency.size)) {
            // Only a single-branch user has an implied branch; with several, the record decides.
            const branchId = [...refs.branch][0]
                ?? (restricted ? requested ?? (allowed.length === 1 ? allowed[0] : undefined) : undefined);
            if (branchId) await requireAssigned(refs, branchId);
            // An edit may leave the branch out; the route's record decides it then.
            else (req as any).unresolvedBranchRefs = refs;
        }
    }

    if (!restricted) return next();

    if (STATIC_MAHARASHTRA_REPORT.test(req.originalUrl)) {
        const maharashtra = await findMaharashtraBranch();
        if (!maharashtra || !allowed.includes(maharashtra.id)) {
            throw new ApiError("This report is only available for the Maharashtra branch", 403);
        }
    }

    const scopeIds = requested ? [requested] : allowed;
    if (allowed.length === 1 && !requested) {
        // req.query is a getter in Express 5, so replace the property itself.
        Object.defineProperty(req, "query", {
            value: { ...req.query, branchId: allowed[0] },
            configurable: true,
            enumerable: true,
            writable: true,
        });
    }

    return runInBranchScope({ branchIds: scopeIds, limitReads: !isWrite(req) }, () => next());
}

/** URL parameters that identify a branch-owned record. */
const PARAM_MODELS: Record<string, string> = {
    branchId: "Branch",
    userId: "User",
    productId: "Product",
    agencyId: "Agency",
    bankAccountId: "BankAccount",
    purchaseId: "Purchase",
    saleId: "Sale",
    purchaseOrderId: "PurchaseOrder",
    salesOrderId: "SalesOrder",
    transactionId: "Transaction",
    noteId: "DebitCreditNote",
    journalId: "Journal",
    manufactureId: "ProductManufacture",
    distillationId: "Distillation",
    ledgerId: "Ledger",
};

const OWN_BRANCH_MODELS = new Set([
    "Purchase", "Sale", "PurchaseOrder", "SalesOrder", "Transaction",
    "DebitCreditNote", "Journal", "ProductManufacture", "Distillation",
]);

/** Blocks a record of another branch when it is addressed by id in the URL. */
export function guardBranchParams(router: Router) {
    for (const [param, model] of Object.entries(PARAM_MODELS)) {
        router.param(param, async (req: Request, _res: Response, next: NextFunction, id: string) => {
            try {
                const actor = (req as any).user;
                if (!actor) return next();
                const delegate = (prisma as any)[model[0].toLowerCase() + model.slice(1)];

                await runWithoutBranchScope(async () => {
                    if (!isAllBranchAccess(actor)) {
                        // Unknown ids fall through so the service can answer 404.
                        const exists = await delegate.findUnique({ where: { id }, select: { id: true } });
                        const allowed = exists && await delegate.findFirst({
                            where: { id, AND: [branchRules[model](assignedBranchIds(actor))] },
                            select: { id: true },
                        });
                        if (exists && !allowed) throw denied();
                    }

                    const refs: Refs | undefined = (req as any).unresolvedBranchRefs;
                    if (refs && OWN_BRANCH_MODELS.has(model)) {
                        const record = await delegate.findUnique({ where: { id }, select: { branchId: true } });
                        if (record) await requireAssigned(refs, record.branchId);
                    }
                });
                next();
            } catch (error) {
                next(error);
            }
        });
    }
}
