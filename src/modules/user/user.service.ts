import { BranchAccessType, UserStatus } from "@prisma/client";
import { prisma } from "../../config/db";
import bcrypt from "bcryptjs";
import { ApiError } from "../../core/middleware/errorHandler";
import { assignedBranchIds, isAllBranchAccess } from "../../core/branchAccess.util";
import { isValidTenDigitPhone } from "../../core/utils/loc.utils";

const branchSelect = {
  id: true,
  name: true,
  code: true,
  gstin: true,
  stateCode: true,
  isActive: true,
} as const;

function requestedBranchIds(payload: {
  branchAccessType?: BranchAccessType;
  branchId?: string | null;
  branchIds?: string[] | null;
}, fallback: string[] = []) {
  const fromList = Array.isArray(payload.branchIds)
    ? payload.branchIds.map((id) => String(id).trim()).filter(Boolean)
    : [];
  const ids = [...new Set(fromList.length ? fromList : payload.branchId ? [payload.branchId] : fallback)];
  return ids;
}

function mapAssigned(user: any) {
  const branches = (user.assignedBranches || [])
    .map((row: any) => row.branch)
    .filter(Boolean);
  const unique = [...new Map(branches.map((branch: any) => [branch.id, branch])).values()];
  const primary = unique.find((branch: any) => branch.id === user.branchId) || unique[0] || user.branch || null;
  return {
    ...user,
    branch: primary,
    branchId: primary?.id || user.branchId || null,
    branchIds: unique.map((branch: any) => branch.id),
    branches: unique,
  };
}

async function assertAssignableBranches(actor: any, branchIds: string[]) {
  if (!branchIds.length) {
    throw new ApiError("Select at least one branch", 400);
  }
  if (!isAllBranchAccess(actor)) {
    const allowed = new Set(assignedBranchIds(actor));
    if (branchIds.some((id) => !allowed.has(id))) {
      throw new ApiError("You cannot give a user access to a branch you cannot access", 403);
    }
  }
  const branches = await prisma.branch.findMany({
    where: { id: { in: branchIds }, isActive: true },
    select: { id: true },
  });
  if (branches.length !== branchIds.length) {
    throw new ApiError("One or more branches are invalid or inactive", 400);
  }
}

export class UserService {
  static async createUser(
    actor: any,
    payload: {
      name: string;
      email: string;
      phone?: string;
      password: string;
      branchAccessType?: BranchAccessType;
      branchId?: string;
      branchIds?: string[];
    }
  ) {
    if (!actor?.id) {
      throw new ApiError("Unauthorized", 401);
    }

    if (!payload.name || !payload.email || !payload.password) {
      throw new ApiError("Name, email and password are required", 400);
    }

    if (payload.password.length < 6) {
      throw new ApiError("Password must be at least 6 characters long", 400);
    }

    if (!isValidTenDigitPhone(payload.phone)) {
      throw new ApiError("Phone number must be 10 digits", 400);
    }

    const normalizedEmail = payload.email.trim().toLowerCase();

    const existingUser = await prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (existingUser) {
      throw new ApiError("User with this email already exists", 409);
    }

    const branchAccessType =
      payload.branchAccessType || BranchAccessType.SELECTED;
    const branchIds = branchAccessType === BranchAccessType.SELECTED
      ? requestedBranchIds(payload)
      : [];

    if (branchAccessType === BranchAccessType.SELECTED) {
      await assertAssignableBranches(actor, branchIds);
    } else if (!isAllBranchAccess(actor)) {
      throw new ApiError("You cannot give a user access to all branches", 403);
    }

    const passwordHash = await bcrypt.hash(payload.password, 10);

    const user = await prisma.user.create({
      data: {
        branchId: branchIds[0] || null,

        name: payload.name,
        email: normalizedEmail,
        phone: payload.phone,
        password: passwordHash,

        status: UserStatus.ACTIVE,
        isActive: true,
        branchAccessType,
        createdById: actor.id,
        assignedBranches: branchIds.length
          ? { create: branchIds.map((branchId) => ({ branchId })) }
          : undefined,
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        branchId: true,
        branchAccessType: true,
        status: true,
        isActive: true,
        createdAt: true,
        branch: { select: branchSelect },
        assignedBranches: { select: { branch: { select: branchSelect } } },
      },
    });

    return mapAssigned(user);
  }

  static async updateUser(
    actor: any,
    userId: string,
    payload: {
      name?: string;
      phone?: string;
      email?: string;
      branchAccessType?: BranchAccessType;
      branchId?: string | null;
      branchIds?: string[];
    }
  ) {
    const existingUser = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!existingUser) {
      throw new ApiError("User not found", 404);
    }

    if (actor.id === userId && payload.branchAccessType) {
      throw new ApiError("You cannot change your own branch access", 400);
    }

    const branchAccessType =
      payload.branchAccessType || existingUser.branchAccessType;
    const existingAssignments = await prisma.userBranch.findMany({
      where: { userId },
      select: { branchId: true },
    });
    const currentIds = existingAssignments.map((row) => row.branchId);
    const branchIds = branchAccessType === BranchAccessType.SELECTED
      ? requestedBranchIds(payload, currentIds.length ? currentIds : existingUser.branchId ? [existingUser.branchId] : [])
      : [];

    if (branchAccessType === BranchAccessType.SELECTED) {
      await assertAssignableBranches(actor, branchIds);
    } else if (!isAllBranchAccess(actor)) {
      throw new ApiError("You cannot give a user access to all branches", 403);
    }

    if (payload.phone !== undefined && !isValidTenDigitPhone(payload.phone)) {
      throw new ApiError("Phone number must be 10 digits", 400);
    }

    if (payload.email) {
      const normalizedEmail = payload.email.trim().toLowerCase();

      const emailExists = await prisma.user.findFirst({
        where: {
          email: normalizedEmail,
          NOT: { id: userId },
        },
      });

      if (emailExists) {
        throw new ApiError("User with this email already exists", 409);
      }
    }

    const updatedUser = await prisma.$transaction(async (tx) => {
      await tx.userBranch.deleteMany({ where: { userId } });
      return tx.user.update({
        where: { id: userId },
        data: {
          name: payload.name,
          phone: payload.phone,
          email: payload.email ? payload.email.trim().toLowerCase() : undefined,
          branchAccessType,
          branchId: branchIds[0] || null,
          assignedBranches: branchIds.length
            ? { create: branchIds.map((branchId) => ({ branchId })) }
            : undefined,
        },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          branchId: true,
          branchAccessType: true,
          status: true,
          isActive: true,
          updatedAt: true,
          branch: { select: branchSelect },
          assignedBranches: { select: { branch: { select: branchSelect } } },
        },
      });
    });

    return mapAssigned(updatedUser);
  }

  static async resetPassword(
    actor: any,
    userId: string,
    payload: {
        newPassword: string;
    }
  ){
    if(!actor?.id){
        throw new ApiError("Authentication required", 401);
    }

    if(!payload.newPassword || payload.newPassword.length < 6){
        throw new ApiError("New password must be at least 6 characters long", 400);
    }

    const user = await prisma.user.findUnique({
        where: { id: userId },
    });

    if(!user){
        throw new ApiError("User not found", 404);
    }

    const isSamePassword = await bcrypt.compare(
        payload.newPassword,
        user.password
    );

    if(isSamePassword){
        throw new ApiError("New password cannot be same as the old password", 400);
    }

    const newHashedPassword = await bcrypt.hash(payload.newPassword, 10);

    const updatedUser = await prisma.user.update({
        where: { id: userId },
        data: {
            password: newHashedPassword
        },
        select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            status: true,
            isActive: true,
            lastLoginAt: true,
            updatedAt: true,
        }
    });

    return updatedUser;
  }

  static async getAllUsers(
    actor: any,
    query?: {
      search?: string;
      branch?: string;
    }
  ) {

    const search = query?.search?.trim();
    const branch = query?.branch?.trim();

    const users = await prisma.user.findMany({
      where: {
        AND: [
          search
            ? {
                OR: [
                  {
                    name: {
                      contains: search,
                      mode: "insensitive",
                    }
                  },
                  {
                    email: {
                      contains: search,
                      mode: "insensitive",
                    }
                  }
                ]
              } 
            : {},


          branch 
            ? {
              OR: [
                {
                  branch: {
                    OR: [
                      { name: { contains: branch, mode: "insensitive" } },
                      { code: { contains: branch, mode: "insensitive" } },
                      { gstin: { contains: branch, mode: "insensitive" } },
                    ]
                  }
                },
                {
                  assignedBranches: {
                    some: {
                      branch: {
                        OR: [
                          { name: { contains: branch, mode: "insensitive" } },
                          { code: { contains: branch, mode: "insensitive" } },
                          { gstin: { contains: branch, mode: "insensitive" } },
                        ]
                      }
                    }
                  }
                }
              ]
            }
          : {}
        ]
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        branchId: true,
        branchAccessType: true,
        status: true,
        isActive: true,
        lastLoginAt: true,
        createdAt: true,
        branch: { select: branchSelect },
        assignedBranches: { select: { branch: { select: branchSelect } } },
        userRoles: {
          select: {
            role: {
              select: {
                id: true,
                name: true,
                code: true,
                isActive: true,
              }
            }
          }
        }
      },
      orderBy: {
        createdAt: "desc"
      }
    });

    return users.map((user: any) => {
      const mapped = mapAssigned(user);
      return {
        id: mapped.id,
        name: mapped.name,
        email: mapped.email,
        phone: mapped.phone,
        branchId: mapped.branchId,
        branchIds: mapped.branchIds,
        branches: mapped.branches,
        branchAccessType: mapped.branchAccessType,
        status: mapped.status,
        isActive: mapped.isActive,
        lastLoginAt: mapped.lastLoginAt,
        createdAt: mapped.createdAt,
        branch: mapped.branch,
        roles: user.userRoles
          .filter((ur: any) => ur.role.isActive)
          .map((ur: any) => ({
            id: ur.role.id,
            name: ur.role.name,
            code: ur.role.code,
          })),
      };
    });
  }

  static async getUserById(_actor: any, userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        branchId: true,
        branchAccessType: true,
        status: true,
        isActive: true,
        lastLoginAt: true,
        createdAt: true,
        branch: { select: branchSelect },
        assignedBranches: { select: { branch: { select: branchSelect } } },
      },
    });

    if (!user) {
      throw new ApiError("User not found", 404);
    }

    return mapAssigned(user);
  }

  static async updateUserStatus(
    actor: any,
    userId: string,
    payload: {
      status: UserStatus;
    }
  ) {
    if (actor.id === userId) {
      throw new ApiError("You cannot update your own status", 400);
    }

    if (
      !(
        payload.status === UserStatus.ACTIVE ||
        payload.status === UserStatus.SUSPENDED
      )
    ) {
      throw new ApiError("Invalid user status", 400);
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new ApiError("User not found", 404);
    }

    if (user.status === payload.status) {
      throw new ApiError(
        `User is already ${payload.status.toLowerCase()}`,
        400
      );
    }

    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: {
        status: payload.status,
        isActive: payload.status === UserStatus.ACTIVE,
      },
      select: {
        id: true,
        name: true,
        email: true,
        status: true,
        isActive: true,
        updatedAt: true,
        lastLoginAt: true
      },
    });

    return updatedUser;
  }

  static async changeOwnerPassword(
    actor: any,
    payload: {
      oldPassword: string;
      newPassword: string;
    }
  ) {
    if (!actor?.id) {
      throw new ApiError("Authentication required", 401);
    }

    if(!payload.oldPassword || !payload.newPassword){
      throw new ApiError("Old password and new password are required", 400);
    }

    if (payload.newPassword.length < 6) {
      throw new ApiError("New password must be at least 6 characters long", 400);
    }

    const user = await prisma.user.findUnique({
      where: { id: actor.id },
      include: {
        userRoles: {
          include: {
            role: true,
          }
        }
      }
    });

    if (!user) {
      throw new ApiError("User not found", 404);
    }

    const isOwner = user.userRoles.some(ur => ur.role.code === "OWNER");

    if (!isOwner) {
      throw new ApiError("Only OWNER can change their password using this endpoint", 403);
    }

    const isOldPasswordCorrect = await bcrypt.compare(
      payload.oldPassword,
      user.password
    );

    if (!isOldPasswordCorrect) {
      throw new ApiError("Old password is incorrect", 400);
    }

    const isSamePassword = await bcrypt.compare(
      payload.newPassword,
      user.password
    );

    if (isSamePassword) {
      throw new ApiError("New password cannot be same as the old password", 400);
    }

    const newHashedPassword = await bcrypt.hash(payload.newPassword, 10);

    await prisma.user.update({
      where: { id: actor.id },
      data: {
        password: newHashedPassword
      },
    });

    return {
      success: true,
      message: "Password changed successfully",
    }
  }
}