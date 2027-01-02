import { ApiError } from "../middleware/errorHandler";

/** An omitted branch means all branches the actor is allowed to view. */
export function resolveBranchFilter(actor: any, requestedBranchId?: string): string | undefined {
    if (!actor?.id) throw new ApiError("Unauthorized", 401);
    if (actor.branchAccessType !== "ALL") {
        if (!actor.branchId) throw new ApiError("No branch assigned to this user", 403);
        return actor.branchId;
    }
    if (requestedBranchId != null && typeof requestedBranchId !== "string") {
        throw new ApiError("branchId must be a single branch ID", 400);
    }
    return requestedBranchId?.trim() || undefined;
}
