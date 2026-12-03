import { LedgerNature } from "@prisma/client";
import { INDIA_STATE_CODES } from "../../constants/constants"
import { ApiError } from "../middleware/errorHandler";

export const getGSTStateCode = (stateName?: string): string | null => {
    if(!stateName) return null;

    return (
        INDIA_STATE_CODES[stateName.trim().toUpperCase()] || null
    )
};

export const PINCODE_REGEX = /^[1-9][0-9]{5}$/;

export const isValidIndianPincode = (
    pinCode?: string
) => {

    if (!pinCode) return true;

    return PINCODE_REGEX.test(
        pinCode.trim()
    );
};

// Indian mobile: 10 digits starting 6-9, optionally prefixed with
// +91, 91, or 0. Spaces and hyphens are ignored. Blank is allowed
// (the field is optional); callers decide whether it is required.
export const INDIAN_MOBILE_REGEX = /^(\+91|91|0)?[6-9]\d{9}$/;

export const isValidIndianMobileNumber = (
    mobileNumber?: string
) => {

    if (!mobileNumber?.trim()) return true;

    return INDIAN_MOBILE_REGEX.test(
        mobileNumber.replace(/[\s-]/g, "")
    );
};

export function resolveBalanceType(balance: number, nature: LedgerNature): "DR" | "CR" {
    const isNormal = balance >= 0;
    if (nature === LedgerNature.DEBIT)  return isNormal ? "DR" : "CR";
    if (nature === LedgerNature.CREDIT) return isNormal ? "CR" : "DR";
    return "DR";
}

export function parseDate(value: string, field: string): Date {
    const d = new Date(value);
    if (isNaN(d.getTime())) throw new ApiError(`Invalid ${field}: "${value}"`, 400);
    return d;
}

export function getByPath(
  obj: any,
  path: string
) {
  return path
    .split(".")
    .reduce(
      (acc, key) =>
        acc?.[key] ?? undefined,
      obj
    );
}

export const formatISTDate = (
    value?: Date | string | null
) => {

    if (!value) {
        return "";
    }

    return new Intl.DateTimeFormat(
        "en-IN",
        {
            timeZone: "Asia/Kolkata",
            day: "2-digit",
            month: "short",
            year: "numeric",
            hour: "numeric",
            minute: "2-digit",
            hour12: true
        }
    )
    .format(new Date(value))
    .replace(",", "");
};

export const formatISTDateOnly = (
    value?: Date | string | null
) => {
    if (!value) {
        return "";
    }

    return new Intl.DateTimeFormat(
        "en-IN",
        {
            timeZone: "Asia/Kolkata",
            day: "2-digit",
            month: "short",
            year: "numeric"
        }
    ).format(new Date(value));
};
