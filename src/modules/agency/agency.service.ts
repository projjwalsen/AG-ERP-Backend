import { AgencyType, LedgerType } from "@prisma/client";
import { ApiError } from "../../core/middleware/errorHandler";
import { prisma } from "../../config/db";
import { getGSTStateCode, isValidIndianMobileNumber, isValidIndianPincode } from "../../core/utils/loc.utils";
import { LedgerService } from "../accounting/ledger/ledger.service";
// Temporarily disabled e-Way Bill GSTIN verification.
// import { lookupAgencyGstin } from "../gst/ewaybill.client";
import { emptyGstMetadata, type AgencyGstMetadata } from "../gst/gstin-details";
import { resolveAgencyCreditTerms } from "./agency-credit";
import { agencyAddressSelect, readAgencyAddresses, saveAgencyAddresses } from "./agency-address";
import { readBranchIds, requireActiveBranches, requireAgencyMovable } from "../branch/master-branch";
import { assignedBranchIds } from "../../core/branchAccess.util";

export type AgencyBranchInput = {
    branchId: string;
    openingBalance?: number;
};

const agencyGstSelect = {
    gstLegalName: true,
    gstTradeName: true,
    gstStatus: true,
    gstTaxpayerType: true,
    gstRegistrationDate: true,
    gstBlockStatus: true,
    gstAddress: true,
    gstStateCode: true,
    gstPinCode: true,
    gstVerifiedAt: true,
} as const;

const agencyCreditSelect = {
    creditPeriodEnabled: true,
    creditPeriodDays: true,
    creditLimitEnabled: true,
    creditLimit: true,
} as const;

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

export type CreateAgencyInput = {
    name: string;
    type: AgencyType;
    gstin?: string | null;

    contactPerson: string;
    mobileNumber: string;
    email: string;

    addressLine1: string;
    addressLine2?: string;
    city?: string;
    state?: string;
    stateCode: string;
    pinCode: string;
    panNo?: string;
    isTdsApplicable?: boolean | null;
    isTcsApplicable?: boolean | null;

    creditPeriodEnabled?: boolean;
    creditPeriodDays?: number | null;
    creditLimitEnabled?: boolean;
    creditLimit?: number | null;

    /** Extra billing and shipping addresses. */
    addresses?: unknown;

    branches?: AgencyBranchInput[];
}

type UpdateAgencyInput = Omit<Partial<CreateAgencyInput>, "branches"> & {
    branches?: AgencyBranchInput[];
};

function assertGstinShape(gstin: string, stateCode: string | null) {
    if (!GSTIN_REGEX.test(gstin)) {
        throw new ApiError("Invalid GSTIN format", 400);
    }

    if (stateCode && gstin.substring(0, 2) !== stateCode) {
        throw new ApiError("GSTIN state code mismatch", 400);
    }
}

const parseYesNo = (value: unknown): boolean | null | undefined => {
    if (value === undefined) return undefined;
    if (value === null || value === "") return null;
    if (value === true || value === "yes" || value === "true" || value === "YES") return true;
    if (value === false || value === "no" || value === "false" || value === "NO") return false;
    return null;
};


export class AgencyService {

    static async createAgency(actor: any, payload: CreateAgencyInput) {
        if(!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        if(!payload.name || !payload.type) {
            throw new ApiError("Agency Name and Agency Type are required", 400);
        }
        if(!Object.values(AgencyType).includes(payload.type)) {
            throw new ApiError("Invalid Agency Type", 400);
        }

        const normalizeGstin = payload.gstin?.trim().toUpperCase();
        const normalizeState = payload.state.trim();
        const derivedCode = normalizeState ? getGSTStateCode(normalizeState) : null;

        if(normalizeState && !derivedCode){
            throw new ApiError(
                "Invalid or Unsupported State",
                400
            )
        }

        if (normalizeGstin) {
            assertGstinShape(normalizeGstin, derivedCode);

            const existingGSTIN = await prisma.agency.findUnique({
                where: { gstin: normalizeGstin },
            });

            if (existingGSTIN) {
                throw new ApiError(
                    "Agency with this GSTIN already exists",
                    409
                );
            }
        }

        const branchIds = readBranchIds(payload);
        await requireActiveBranches(prisma, branchIds);
        payload.branches = branchIds.map((branchId) => ({
            branchId,
            openingBalance: payload.branches?.find((row) => row.branchId === branchId)?.openingBalance ?? 0,
        }));

        if (
            payload.pinCode &&
            !isValidIndianPincode(payload.pinCode)
        ) {
            throw new ApiError(
                "Invalid PIN code format",
                400
            );
        }

        const panNo = payload.panNo?.trim().toUpperCase() || null;
        if (panNo && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(panNo)) {
            throw new ApiError("Invalid PAN format", 400);
        }

        if (!isValidIndianMobileNumber(payload.mobileNumber)) {
            throw new ApiError("Mobile number must be 10 digits", 400);
        }

        const addresses = readAgencyAddresses(payload.addresses) ?? [];

        // Temporarily disabled e-Way Bill GSTIN verification during agency creation.
        // const gstMetadata = normalizeGstin
        //     ? await lookupAgencyGstin(normalizeGstin)
        //     : emptyGstMetadata();
        const gstMetadata = emptyGstMetadata();

        const agency = await prisma.$transaction(async (tx) => {
            const createdAgency = await tx.agency.create({
                data: {
                    name: payload.name.trim(),
                    type: payload.type,
                    gstin: normalizeGstin || null,
                    ...gstMetadata,
                    contactPerson: payload.contactPerson?.trim(),
                    mobileNumber: payload.mobileNumber?.trim(),
                    email: payload.email?.trim(),
                    addressLine1: payload.addressLine1?.trim(),
                    addressLine2: payload.addressLine2?.trim(),
                    city: payload.city?.trim(),
                    state: normalizeState,
                    stateCode: derivedCode,
                    pinCode: payload.pinCode?.trim(),
                    panNo,
                    ...resolveAgencyCreditTerms(payload, { defaults: true }),
                    isTdsApplicable: parseYesNo(payload.isTdsApplicable) ?? null,
                    isTcsApplicable: parseYesNo(payload.isTcsApplicable) ?? null,

                    addresses: { create: addresses.map(({ id: _id, ...address }) => address) },

                    isActive: true,
                },
                select: {
                    id: true,
                    name: true,
                    type: true,
                    gstin: true,
                    ...agencyGstSelect,
                    ...agencyCreditSelect,
                    contactPerson: true,
                    mobileNumber: true,
                    email: true,
                    addressLine1: true,
                    addressLine2: true,
                    city: true,
                    state: true,
                    stateCode: true,
                    pinCode: true,
                    panNo: true,
                    isTdsApplicable: true,
                    isTcsApplicable: true,
                    isActive: true,
                    createdAt: true,
                    addresses: agencyAddressSelect,
                }
            });

            if(payload.branches?.length) {
                await tx.agencyBranch.createMany({
                    data: payload.branches.map((b) => ({
                        agencyId: createdAgency.id,
                        branchId: b.branchId,
                        openingBalance: b.openingBalance ?? 0,
                        isActive: true,
                    })),
                    skipDuplicates: true,
                });
            }

            const ledgerBranchIds = payload.branches?.length
                ? payload.branches.map((branch) => branch.branchId)
                : assignedBranchIds(actor);

            if (ledgerBranchIds.length > 0) {
                await LedgerService.ensureAgencyLedgers(
                    tx,
                    createdAgency.id,
                    ledgerBranchIds,
                    createdAgency.type
                );
            }

            return createdAgency;
        });
        return agency;
    }

    /** Filters of the agency list. The KPI cards use the same ones. */
    static listWhere(query?: { search?: string; type?: AgencyType; branch?: string; branchId?: string }) {
        const search = query?.search?.trim();
        const branch = query?.branch?.trim();
        const type = query?.type;

        const where = {
            isActive: true,

            ...(type && { type }),

            ...(search && {
                OR: [
                    { name: { contains: search, mode: "insensitive" as const } },
                    { gstin: { contains: search, mode: "insensitive" as const } },
                    { contactPerson: { contains: search, mode: "insensitive" as const } },
                    { mobileNumber: { contains: search, mode: "insensitive" as const } }
                ]
            }),

            // AND keeps this separate from the name/code filter on branches below.
            ...(query?.branchId && {
                AND: [{ branches: { some: { branchId: query.branchId, isActive: true } } }]
            }),

            ...(branch && {
                branches: {
                    some: {
                        branch: {
                            OR: [
                                { name: { contains: branch, mode: "insensitive" as const } },
                                { code: { contains: branch, mode: "insensitive" as const } },
                                { gstin: { contains: branch, mode: "insensitive" as const } }
                            ]
                        }
                    }
                }
            })
        };

        return where;
    }

    static async getAllAgencies(
        actor: any, 
        query?: {
            search?: string;
            type?: AgencyType;
            branch?: string;
            branchId?: string;
            page?: number;
            limit?: number;
            export?: boolean;
        }
    ) {
        if(!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const page = query?.page || 1;
        const limit = query?.limit || 100;
        const skip = (page - 1) * limit;

        const where = this.listWhere(query);

        const [agencies, total] = await Promise.all([
            prisma.agency.findMany({
                where,
                select: {
                    id: true,
                    name: true,
                    type: true,
                    gstin: true,
                    ...agencyGstSelect,
                    ...agencyCreditSelect,
                    contactPerson: true,
                    mobileNumber: true,
                    email: true,
                    addressLine1: true,
                    addressLine2: true,
                    city: true,
                    state: true,
                    stateCode: true,
                    pinCode: true,
                    panNo: true,
                    isTdsApplicable: true,
                    isTcsApplicable: true,
                    isActive: true,
                    createdAt: true,
                    addresses: agencyAddressSelect,
                    branches: {
                        select: {
                            id: true,
                            branchId: true,
                            openingBalance: true,
                            isActive: true,
                            branch: {
                                select: {
                                    id: true,
                                    name: true,
                                    code: true,
                                    gstin: true,
                                    state: true,
                                    stateCode: true,
                                    pinCode: true,
                                }
                            }
                        }
                    },
                    ledger: {
                        where: {
                            category: {
                                in: [LedgerType.CUSTOMER, LedgerType.VENDOR]
                            }
                        },
                        select: {
                            id: true,
                            category: true,
                            branchId: true,
                            openingBalance: true,
                            openingDebit: true,
                            openingCredit: true,
                            branch: {
                                select: {
                                    id: true,
                                    name: true,
                                    code: true,
                                    gstin: true
                                }
                            }
                        }
                    }
                },
                orderBy: { createdAt: "desc" },
                ...(query?.export ? {} : { skip, take: limit })
            }),
            prisma.agency.count({ where })
        ]);

        // console.log("Total Agencies:", agencies);

        return {
            data: agencies.map((agency) => ({
                ...agency,
                branches: agency.branches.map((ab) => ({
                    agencyBranchId: ab.id,
                    branchId: ab.branchId,
                    openingBalance: ab.openingBalance,
                    isActive: ab.isActive,
                    branch: ab.branch,
                })),
            })),
            meta: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
                hasNextPage: page < Math.ceil(total / limit),
                hasPreviousPage: page > 1,
            }
        }
    }

    static async getAgencyById(actor: any, agencyId: string) {
        if(!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const agency = await prisma.agency.findFirst({
            where: {
                id: agencyId,
            },
            select: {
                id: true,
                name: true,
                type: true,
                gstin: true,
                ...agencyGstSelect,
                    ...agencyCreditSelect,

                contactPerson: true,
                mobileNumber: true,
                email: true,

                addressLine1: true,
                addressLine2: true,
                city: true,
                state: true,
                stateCode: true,
                pinCode: true,
                panNo: true,
                isTdsApplicable: true,
                isTcsApplicable: true,

                isActive: true,
                createdAt: true,
                updatedAt: true,

                addresses: agencyAddressSelect,

                branches: {
                    select: {
                        id: true,
                        branchId: true,
                        openingBalance: true,
                        isActive: true,
                        branch: {
                            select: {
                                id: true,
                                name: true,
                                code: true,
                                gstin: true,
                                state: true,
                                stateCode: true,
                                pinCode: true,
                                isActive: true,
                            }
                        }
                    }
                }
            }
        });

        if(!agency) {
            throw new ApiError("Agency not found", 404);
        }

        return {
            ...agency,
            branches: agency.branches.map((ab) => ({
                agencyBranchId: ab.id,
                branchId: ab.branchId,
                openingBalance: ab.openingBalance,
                isActive: ab.isActive,
                branch: ab.branch,
            }))
        };
    };

    static async updateAgency(actor: any, agencyId: string, payload: UpdateAgencyInput) {
        if(!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        const existingAgency = await prisma.agency.findUnique({
            where: { id: agencyId }
        });

        if(!existingAgency) {
            throw new ApiError("Agency not found", 404);
        }

        if(payload.type && !Object.values(AgencyType).includes(payload.type)) {
            throw new ApiError("Invalid Agency Type", 400);
        }

        const gstinWasSubmitted = payload.gstin !== undefined;
        const normalizeGstin = typeof payload.gstin === "string"
            ? payload.gstin.trim().toUpperCase()
            : "";
        const normalizedState = payload.state
            ?.trim();

        const derivedStateCode = normalizedState
            ? getGSTStateCode(normalizedState)
            : existingAgency.stateCode;

        if (normalizedState && !derivedStateCode) {
            throw new ApiError(
                "Invalid or unsupported state",
                400
            );
        }

        let gstWrite: (AgencyGstMetadata & { gstin: string | null }) | undefined;
        if (gstinWasSubmitted) {
            if (!normalizeGstin) {
                gstWrite = {
                    gstin: null,
                    ...emptyGstMetadata(),
                };
            } else {
                assertGstinShape(normalizeGstin, derivedStateCode);

                if (normalizeGstin !== existingAgency.gstin) {
                    const existingGSTIN = await prisma.agency.findFirst({
                        where: {
                            gstin: normalizeGstin,
                            NOT: {
                                id: agencyId,
                            },
                        },
                    });

                    if (existingGSTIN) {
                        throw new ApiError(
                            "Another agency with this GSTIN already exists",
                            409
                        );
                    }
                }
            }
        }

        // Branches
        if(payload.branches) {
            const branchIds = readBranchIds({ branches: payload.branches });
            await requireActiveBranches(prisma, branchIds);
            await requireAgencyMovable(prisma, agencyId, branchIds);
            payload.branches = [payload.branches.find((b) => b.branchId === branchIds[0])!];
        };

        if (
            payload.pinCode &&
            !isValidIndianPincode(payload.pinCode)
        ) {
            throw new ApiError(
                "Invalid PIN code format",
                400
            );
        }

        const panNo = payload.panNo === undefined
            ? undefined
            : payload.panNo.trim().toUpperCase() || null;
        if (panNo && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(panNo)) {
            throw new ApiError("Invalid PAN format", 400);
        }

        if (
            payload.mobileNumber !== undefined &&
            !isValidIndianMobileNumber(payload.mobileNumber)
        ) {
            throw new ApiError("Mobile number must be 10 digits", 400);
        }

        if (gstinWasSubmitted && normalizeGstin) {
            // Temporarily disabled e-Way Bill GSTIN verification during agency update.
            // gstWrite = {
            //     gstin: normalizeGstin,
            //     ...(await lookupAgencyGstin(normalizeGstin)),
            // };
            gstWrite = {
                gstin: normalizeGstin,
                ...emptyGstMetadata(),
            };
        }

        const addresses = readAgencyAddresses(payload.addresses);

        const updatedAgency = await prisma.$transaction(async (tx) => {
            if (addresses) await saveAgencyAddresses(tx, agencyId, addresses);

             const agency = await tx.agency.update({
                where: { id: agencyId },
                data: {
                    name: payload.name,
                    type: payload.type,
                    ...gstWrite,

                    contactPerson: payload.contactPerson,
                    mobileNumber: payload.mobileNumber,
                    email: payload.email,

                    addressLine1: payload.addressLine1,
                    addressLine2: payload.addressLine2,
                    city: payload.city,
                    state: normalizedState,
                    stateCode: derivedStateCode,
                    pinCode: payload.pinCode,
                    panNo,
                    ...resolveAgencyCreditTerms(payload, { defaults: false }),
                    ...(parseYesNo(payload.isTdsApplicable) !== undefined
                        ? { isTdsApplicable: parseYesNo(payload.isTdsApplicable) }
                        : {}),
                    ...(parseYesNo(payload.isTcsApplicable) !== undefined
                        ? { isTcsApplicable: parseYesNo(payload.isTcsApplicable) }
                        : {}),
                },
                select: {
                    id: true,
                    name: true,
                    type: true,
                    gstin: true,
                    ...agencyGstSelect,
                    ...agencyCreditSelect,
                    contactPerson: true,
                    mobileNumber: true,
                    email: true,
                    addressLine1: true,
                    addressLine2: true,
                    city: true,
                    state: true,
                    stateCode: true,
                    pinCode: true,
                    panNo: true,
                    isTdsApplicable: true,
                    isTcsApplicable: true,
                    isActive: true,
                    updatedAt: true,
                    addresses: agencyAddressSelect,
                },
            });

            if(payload.branches) {
                await tx.agencyBranch.deleteMany({
                    where: {
                        agencyId,
                        branchId: { notIn: payload.branches.map((b) => b.branchId) }
                    }
                });

                // Keep the stored opening balance when an edit only resends the branch.
                for (const b of payload.branches) {
                    await tx.agencyBranch.upsert({
                        where: { agencyId_branchId: { agencyId, branchId: b.branchId } },
                        update: {
                            isActive: true,
                            ...(b.openingBalance !== undefined && b.openingBalance !== null
                                ? { openingBalance: b.openingBalance }
                                : {}),
                        },
                        create: {
                            agencyId,
                            branchId: b.branchId,
                            openingBalance: b.openingBalance ?? 0,
                            isActive: true,
                        },
                    });
                }
            }

            const existingBranches = payload.branches
                ? []
                : await tx.agencyBranch.findMany({
                    where: {
                        agencyId,
                        isActive: true
                    },
                    select: {
                        branchId: true
                    }
                });

            const ledgerBranchIds = payload.branches?.length
                ? payload.branches.map((branch) => branch.branchId)
                : existingBranches.length > 0
                    ? existingBranches.map((branch) => branch.branchId)
                    : assignedBranchIds(actor);

            if (ledgerBranchIds.length > 0) {
                await LedgerService.ensureAgencyLedgers(
                    tx,
                    agencyId,
                    ledgerBranchIds,
                    agency.type
                );
            }

            return agency;
        });

        return updatedAgency;
    };

    static async toggleAgencyStatus(actor: any, agencyId: string, payload: {
        isActive: boolean;
    }) {
        if(!actor?.id) {
            throw new ApiError("Unauthorized", 401);
        }

        if(typeof payload.isActive !== "boolean") {
            throw new ApiError("isActive must be a boolean", 400);
        }

        const agency = await prisma.agency.findUnique({
            where: { id: agencyId }
        });

        if(!agency) {
            throw new ApiError("Agency not found", 404);
        }

        const updatedAgency = await prisma.agency.update({
            where: { id: agencyId },
            data: {
                isActive: payload.isActive
            },
            select: {
                id: true,
                name: true,
                type: true,
                gstin: true,
                isActive: true,
                updatedAt: true,
            }
        });
        return updatedAgency;
    }
}
