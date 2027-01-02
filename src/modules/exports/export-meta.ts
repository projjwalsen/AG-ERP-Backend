import { Response } from "express";
import { prisma } from "../../config/db";
import { ExcelService, ExportColumn } from "../../core/utils/export.service";

export async function getExportCompanyName() {
    const branch = await prisma.branch.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: "asc" },
        select: { name: true }
    });
    return branch?.name || "ASHTAVINAYAKA";
}

export function isExportQuery(value: unknown) {
    return String(value ?? "").toLowerCase() === "true";
}

export function formatExportPeriod(fromDate?: string, toDate?: string) {
    if (!fromDate && !toDate) return undefined;
    return `${fromDate || "Start"} to ${toDate || "Till date"}`;
}

export async function exportModuleList<T>(
    res: Response,
    options: {
        filename: string;
        title: string;
        sheetName: string;
        columns: ExportColumn<T>[];
        data: T[];
        filters?: Record<string, unknown>;
        period?: string;
        totalLabelColumn?: number;
    }
) {
    return ExcelService.export(res, {
        filename: options.filename,
        title: options.title,
        sheetName: options.sheetName,
        columns: options.columns,
        data: options.data,
        period: options.period,
        totalLabelColumn: options.totalLabelColumn,
        companyName: await getExportCompanyName(),
        filters: compactExportFilters(options.filters || {})
    });
}

export function compactExportFilters(
    filters: Record<string, unknown>
) {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(filters)) {
        if (value === undefined || value === null || String(value).trim() === "") {
            continue;
        }
        result[key] = String(value);
    }
    return result;
}

export const money = (value: unknown) => {
    const amount = Number(value ?? 0);
    return Number.isFinite(amount) ? amount : 0;
};

export const MONEY_FMT = "#,##0.00";
