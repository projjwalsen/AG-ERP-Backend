import { ApiError } from "../../core/middleware/errorHandler";

export type AgencyCreditInput = {
    creditPeriodEnabled?: unknown;
    creditPeriodDays?: unknown;
    creditLimitEnabled?: unknown;
    creditLimit?: unknown;
};

export type AgencyCreditWrite = {
    creditPeriodEnabled?: boolean;
    creditPeriodDays?: number | null;
    creditLimitEnabled?: boolean;
    creditLimit?: number | null;
};

function readFlag(value: unknown, field: string): boolean {
    if (typeof value !== "boolean") {
        throw new ApiError(`${field} must be true or false`, 400);
    }
    return value;
}

function readCreditPeriodDays(value: unknown): number {
    if (value === undefined || value === null || value === "") {
        throw new ApiError("Credit period days are required when credit period is enabled", 400);
    }

    const days = typeof value === "string" ? Number(value) : value;
    if (typeof days !== "number" || !Number.isInteger(days) || days <= 0) {
        throw new ApiError("Credit period must be a whole number of days greater than 0", 400);
    }
    return days;
}

function readCreditLimit(value: unknown): number {
    if (value === undefined || value === null || value === "") {
        throw new ApiError("Credit limit amount is required when credit limit is enabled", 400);
    }

    const amount = typeof value === "string" ? Number(value) : value;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
        throw new ApiError("Credit limit must be greater than 0", 400);
    }

    const scaled = Math.round(amount * 100);
    if (Math.abs(amount * 100 - scaled) > 1e-6) {
        throw new ApiError("Credit limit can have at most 2 decimal places", 400);
    }
    return scaled / 100;
}

function resolvePair(
    flag: unknown,
    value: unknown,
    flagSent: boolean,
    valueSent: boolean,
    readValue: (value: unknown) => number,
    enabledField: "creditPeriodEnabled" | "creditLimitEnabled",
    valueField: "creditPeriodDays" | "creditLimit"
): Pick<AgencyCreditWrite, "creditPeriodEnabled" | "creditPeriodDays" | "creditLimitEnabled" | "creditLimit"> | undefined {
    if (!flagSent && !valueSent) return undefined;

    const enabled = flagSent
        ? readFlag(flag, enabledField)
        : value !== null && value !== "";

    if (!enabled) {
        return {
            [enabledField]: false,
            [valueField]: null,
        };
    }

    return {
        [enabledField]: true,
        [valueField]: readValue(value),
    };
}

export function resolveAgencyCreditTerms(
    payload: AgencyCreditInput,
    options: { defaults: boolean }
): AgencyCreditWrite | undefined {
    const period = resolvePair(
        payload.creditPeriodEnabled,
        payload.creditPeriodDays,
        payload.creditPeriodEnabled !== undefined,
        payload.creditPeriodDays !== undefined,
        readCreditPeriodDays,
        "creditPeriodEnabled",
        "creditPeriodDays"
    );
    const limit = resolvePair(
        payload.creditLimitEnabled,
        payload.creditLimit,
        payload.creditLimitEnabled !== undefined,
        payload.creditLimit !== undefined,
        readCreditLimit,
        "creditLimitEnabled",
        "creditLimit"
    );

    if (!period && !limit) {
        return options.defaults
            ? {
                creditPeriodEnabled: false,
                creditPeriodDays: null,
                creditLimitEnabled: false,
                creditLimit: null,
            }
            : undefined;
    }

    return {
        ...(options.defaults
            ? {
                creditPeriodEnabled: false,
                creditPeriodDays: null,
                creditLimitEnabled: false,
                creditLimit: null,
            }
            : {}),
        ...period,
        ...limit,
    };
}
