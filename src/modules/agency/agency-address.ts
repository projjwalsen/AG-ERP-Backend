import { AgencyAddressType, Prisma } from "@prisma/client";
import { ApiError } from "../../core/middleware/errorHandler";
import { getGSTStateCode, isValidIndianPincode } from "../../core/utils/loc.utils";

/** Sent instead of an address id to use the address on the agency itself. */
export const MAIN_ADDRESS = "MAIN";

const MAX_ADDRESSES = 50;

export const agencyAddressSelect = {
    select: {
        id: true,
        type: true,
        label: true,
        addressLine1: true,
        addressLine2: true,
        city: true,
        state: true,
        stateCode: true,
        pinCode: true,
    },
    orderBy: { sortOrder: "asc" },
} as const;

const text = (value: unknown) => String(value ?? "").trim() || null;

/** Validates the address list of an agency form. Undefined means "leave as is". */
export function readAgencyAddresses(input: unknown) {
    if (input === undefined || input === null) return undefined;
    if (!Array.isArray(input)) throw new ApiError("Addresses must be a list", 400);
    if (input.length > MAX_ADDRESSES) {
        throw new ApiError(`An agency can have at most ${MAX_ADDRESSES} extra addresses`, 400);
    }

    return input.map((row, index) => {
        const at = `address ${index + 1}`;
        if (!Object.values(AgencyAddressType).includes(row?.type)) {
            throw new ApiError(`Choose billing, shipping or both for ${at}`, 400);
        }
        const addressLine1 = text(row.addressLine1);
        if (!addressLine1) throw new ApiError(`Address line 1 is required for ${at}`, 400);

        const state = text(row.state);
        const stateCode = state ? getGSTStateCode(state) : null;
        if (state && !stateCode) throw new ApiError(`Invalid state for ${at}`, 400);

        const pinCode = text(row.pinCode);
        if (pinCode && !isValidIndianPincode(pinCode)) {
            throw new ApiError(`Invalid PIN code for ${at}`, 400);
        }

        return {
            id: text(row.id),
            type: row.type as AgencyAddressType,
            label: text(row.label),
            addressLine1,
            addressLine2: text(row.addressLine2),
            city: text(row.city),
            state,
            stateCode,
            pinCode,
            sortOrder: index,
        };
    });
}

type AgencyAddressRow = NonNullable<ReturnType<typeof readAgencyAddresses>>[number];

/** Makes the stored addresses match the form. Kept rows keep their id. */
export async function saveAgencyAddresses(
    tx: Prisma.TransactionClient,
    agencyId: string,
    rows: AgencyAddressRow[]
) {
    const keep = rows.flatMap((row) => (row.id ? [row.id] : []));
    await tx.agencyAddress.deleteMany({ where: { agencyId, id: { notIn: keep } } });

    for (const { id, ...data } of rows) {
        const updated = id
            ? await tx.agencyAddress.updateMany({ where: { id, agencyId }, data })
            : { count: 0 };
        if (!updated.count) await tx.agencyAddress.create({ data: { ...data, agencyId } });
    }
}

type AddressFields = {
    addressLine1?: string | null;
    addressLine2?: string | null;
    city?: string | null;
    state?: string | null;
    stateCode?: string | null;
    pinCode?: string | null;
};

const snapshot = (address: AddressFields & { label?: string | null }) => ({
    label: address.label ?? null,
    addressLine1: address.addressLine1 ?? null,
    addressLine2: address.addressLine2 ?? null,
    city: address.city ?? null,
    state: address.state ?? null,
    stateCode: address.stateCode ?? null,
    pinCode: address.pinCode ?? null,
});

/** Turns the address ids picked on a sale into the copies stored on the invoice. */
export async function resolveSaleAddresses(
    db: Prisma.TransactionClient,
    agency: AddressFields & { id: string },
    picked: { billingAddressId?: string | null; shippingAddressId?: string | null }
) {
    const resolve = async (addressId: string | null | undefined, use: "BILLING" | "SHIPPING") => {
        const id = addressId?.trim();
        if (!id) return undefined;
        if (id === MAIN_ADDRESS) return snapshot(agency);

        const address = await db.agencyAddress.findFirst({
            where: { id, agencyId: agency.id, type: { in: [use, AgencyAddressType.BOTH] } },
        });
        if (!address) {
            throw new ApiError(`Selected ${use.toLowerCase()} address is not available for this customer`, 400);
        }
        return snapshot(address);
    };

    const [billingAddress, shippingAddress] = await Promise.all([
        resolve(picked.billingAddressId, "BILLING"),
        resolve(picked.shippingAddressId, "SHIPPING"),
    ]);
    return { billingAddress, shippingAddress };
}
