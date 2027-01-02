import { ApiError } from "../middleware/errorHandler";

/** Validate the supplied calendar components before Date can roll them forward. */
export function parseCalendarDate(value: unknown, field = "date"): Date {
    const invalid = () => new ApiError(`Invalid ${field}: enter a valid calendar date (YYYY-MM-DD)`, 400);
    if (value instanceof Date) {
        if (!Number.isFinite(value.getTime())) throw invalid();
        return value;
    }
    if (typeof value !== "string") throw invalid();

    // Date-only values and ISO timestamps are the API's supported formats.
    const parts = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})?)?$/);
    if (!parts) throw invalid();
    const [, yearText, monthText, dayText, hour, minute, second, , zone] = parts;
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]) {
        throw invalid();
    }
    if (hour !== undefined && (Number(hour) > 23 || Number(minute) > 59 || Number(second || 0) > 59)) {
        throw invalid();
    }
    if (zone && zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59)) {
        throw invalid();
    }
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime())) throw invalid();
    return parsed;
}
