import { ApiError } from "../../core/middleware/errorHandler";
import { parseISTDateRange } from "../../core/utils/loc.utils";

export const DASHBOARD_PERIODS = [
    { id: "ALL", label: "All" },
    { id: "LAST_FINANCIAL_YEAR", label: "Last FYear" },
    { id: "LAST_3_MONTHS", label: "Last 3 Months" },
    { id: "LAST_QUARTER", label: "Last Quarter (3 months)" },
    { id: "LAST_MONTH", label: "Last Month" },
    { id: "TODAY", label: "Today" },
    { id: "CUSTOM", label: "Custom" }
] as const;

export type DashboardPeriod = typeof DASHBOARD_PERIODS[number]["id"];
export type DashboardPeriodQuery = { period?: string; startDate?: string; endDate?: string };

/** Calendar arithmetic uses UTC components of the IST calendar day, never host local time. */
export function resolveDashboardPeriod(query: DashboardPeriodQuery = {}, now = new Date()) {
    const requested = query.period;
    if (requested !== undefined && typeof requested !== "string") {
        throw new ApiError("period must be a single Dashboard period ID", 400);
    }
    const hasDates = query.startDate !== undefined || query.endDate !== undefined;
    const period = (requested === undefined ? (hasDates ? "CUSTOM" : "ALL") : requested.trim().toUpperCase()) as DashboardPeriod;
    if (!DASHBOARD_PERIODS.some(option => option.id === period)) {
        throw new ApiError(`Invalid Dashboard period. Choose ${DASHBOARD_PERIODS.map(option => option.id).join(", ")}`, 400);
    }
    if (period !== "CUSTOM" && hasDates) {
        throw new ApiError("startDate and endDate can only be used with period=CUSTOM", 400);
    }

    let startDate: string | undefined;
    let endDate: string | undefined;
    if (period === "CUSTOM") {
        if (requested !== undefined) {
            if (![query.startDate, query.endDate].every(date => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date))) {
                throw new ApiError("Custom period requires startDate and endDate in YYYY-MM-DD format", 400);
            }
        }
        // Preserve existing callers that send date bounds without a period ID.
        startDate = query.startDate || undefined;
        endDate = query.endDate || undefined;
    } else if (period !== "ALL") {
        const parts = new Intl.DateTimeFormat("en-US", {
            timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit"
        }).formatToParts(now);
        const part = (type: string) => Number(parts.find(value => value.type === type)!.value);
        const year = part("year");
        const month = part("month") - 1;
        const day = part("day");
        const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
        if (period === "TODAY") {
            startDate = endDate = iso(year, month, day);
        } else if (period === "LAST_3_MONTHS") {
            const targetMonth = new Date(Date.UTC(year, month - 3, 1));
            const targetYear = targetMonth.getUTCFullYear();
            const targetMonthIndex = targetMonth.getUTCMonth();
            const targetLastDay = new Date(Date.UTC(targetYear, targetMonthIndex + 1, 0)).getUTCDate();
            startDate = iso(targetYear, targetMonthIndex, Math.min(day, targetLastDay));
            endDate = iso(year, month, day);
        } else if (period === "LAST_MONTH") {
            startDate = iso(year, month - 1, 1);
            endDate = iso(year, month, 0);
        } else if (period === "LAST_QUARTER") {
            const currentQuarterMonth = Math.floor(month / 3) * 3;
            startDate = iso(year, currentQuarterMonth - 3, 1);
            endDate = iso(year, currentQuarterMonth, 0);
        } else {
            const currentFinancialYear = month >= 3 ? year : year - 1;
            startDate = iso(currentFinancialYear - 1, 3, 1);
            endDate = iso(currentFinancialYear, 2, 31);
        }
    }
    return { period, startDate, endDate, ...parseISTDateRange(startDate, endDate), timeZone: "Asia/Kolkata" as const };
}
