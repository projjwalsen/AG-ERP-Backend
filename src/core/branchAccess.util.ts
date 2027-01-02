import { ApiError } from "./middleware/errorHandler";

export function isAllBranchAccess(actor: { branchAccessType?: string } | null | undefined) {
    return actor?.branchAccessType === "ALL";
}

export function assignedBranchIds(actor: {
    branchAccessType?: string;
    branchId?: string | null;
    branchIds?: string[] | null;
} | null | undefined): string[] {
    if (!actor || isAllBranchAccess(actor)) return [];
    const ids = Array.isArray(actor.branchIds)
        ? actor.branchIds.filter((id): id is string => Boolean(id))
        : [];
    if (ids.length) return [...new Set(ids)];
    return actor.branchId ? [actor.branchId] : [];
}

export function canAccessBranch(
    actor: {
        branchAccessType?: string;
        branchId?: string | null;
        branchIds?: string[] | null;
    } | null | undefined,
    branchId?: string | null
) {
    if (!branchId) return isAllBranchAccess(actor);
    if (isAllBranchAccess(actor)) return true;
    return assignedBranchIds(actor).includes(branchId);
}

export function assertBranchAccess(
    actor: {
        branchAccessType?: string;
        branchId?: string | null;
        branchIds?: string[] | null;
    } | null | undefined,
    branchId?: string | null,
    message = "You do not have access to this branch"
) {
    if (!canAccessBranch(actor, branchId)) {
        throw new ApiError(message, 403);
    }
}

/** One branch when the caller asked for it, or when the user has exactly one assigned branch. */
export function resolveRequestedBranchId(
    actor: {
        branchAccessType?: string;
        branchId?: string | null;
        branchIds?: string[] | null;
    } | null | undefined,
    requested?: string | null
): string | undefined {
    if (requested != null && typeof requested !== "string") {
        throw new ApiError("branchId must be a single branch ID", 400);
    }
    const branchId = requested?.trim() || undefined;
    if (branchId) {
        assertBranchAccess(actor, branchId);
        return branchId;
    }
    if (isAllBranchAccess(actor)) return undefined;
    const ids = assignedBranchIds(actor);
    if (!ids.length) {
        throw new ApiError("No branch is assigned to this user", 403);
    }
    return ids.length === 1 ? ids[0] : undefined;
}

export function branchIdFilter(
    actor: {
        branchAccessType?: string;
        branchId?: string | null;
        branchIds?: string[] | null;
    } | null | undefined,
    requested?: string | null
): { branchId?: string | { in: string[] } } {
    const branchId = resolveRequestedBranchId(actor, requested);
    if (branchId) return { branchId };
    if (isAllBranchAccess(actor)) return {};
    return { branchId: { in: assignedBranchIds(actor) } };
}

export function actorBranchWhere(
    actor: {
        branchAccessType?: string;
        branchId?: string | null;
        branchIds?: string[] | null;
    } | null | undefined
) {
    if (isAllBranchAccess(actor)) return {};
    const ids = assignedBranchIds(actor);
    if (!ids.length) return { id: { in: [] as string[] } };
    return ids.length === 1 ? { id: ids[0] } : { id: { in: ids } };
}
