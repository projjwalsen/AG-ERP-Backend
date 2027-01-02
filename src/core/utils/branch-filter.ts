import { resolveRequestedBranchId } from "../branchAccess.util";
import { ApiError } from "../middleware/errorHandler";

/**
 * The single branch to filter by, or undefined when the actor views several.
 * Build Prisma filters with branchIdFilter, which also limits users with several branches.
 */
export function resolveBranchFilter(actor: any, requestedBranchId?: string): string | undefined {
    if (!actor?.id) throw new ApiError("Unauthorized", 401);
    return resolveRequestedBranchId(actor, requestedBranchId);
}
