import { LedgerNature } from "@prisma/client";
import { INDIA_STATE_CODES } from "../../constants/constants"
import { ApiError } from "../middleware/errorHandler";
import { parseCalendarDate } from "./date.validation";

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

const compactPhone = (value?: string) =>
    (value || "").replace(/[\s-]/g, "");

// The ERP validates the entered mobile format by length only: exactly
// 10 digits after ignoring spaces and hyphens. Blank is allowed (optional field).
export const INDIAN_MOBILE_REGEX = /^\d{10}$/;

export const isValidIndianMobileNumber = (
    mobileNumber?: string
) => {

    if (!mobileNumber?.trim()) return true;

    return INDIAN_MOBILE_REGEX.test(
        compactPhone(mobileNumber)
    );
};

// Phone numbers entered anywhere in the ERP must be exactly 10 digits.
export const TEN_DIGIT_PHONE_REGEX = /^\d{10}$/;

export const isValidTenDigitPhone = (
    phone?: string
) => {

    if (!phone?.trim()) return true;

    return TEN_DIGIT_PHONE_REGEX.test(
        compactPhone(phone)
    );
};

export function resolveBalanceType(balance: number, nature: LedgerNature): "DR" | "CR" {
    const isNormal = balance >= 0;
    if (nature === LedgerNature.DEBIT)  return isNormal ? "DR" : "CR";
    if (nature === LedgerNature.CREDIT) return isNormal ? "CR" : "DR";
    return "DR";
}

export function parseDate(value: string, field: string): Date {
    return parseCalendarDate(value, field);
}

export function parseISTDateRange(fromDate?: string, toDate?: string) {
    const parseBoundary = (value: string, endOfDay: boolean, field: string) => {
        parseCalendarDate(value, field);
        const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
        const parsed = dateOnly
            ? new Date(`${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}+05:30`)
            : parseDate(value, field);
        if (Number.isNaN(parsed.getTime())) {
            throw new ApiError(`Invalid ${field}: "${value}"`, 400);
        }
        return parsed;
    };

    const parsedFromDate = fromDate ? parseBoundary(fromDate, false, "fromDate") : undefined;
    const parsedToDate = toDate ? parseBoundary(toDate, true, "toDate") : undefined;

    if (parsedFromDate && parsedToDate && parsedFromDate > parsedToDate) {
        throw new ApiError("fromDate cannot be after toDate", 400);
    }

    return { fromDate: parsedFromDate, toDate: parsedToDate };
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
