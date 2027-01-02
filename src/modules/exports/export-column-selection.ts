import type { ExportColumn } from "../../core/utils/export.service";
import { ApiError } from "../../core/middleware/errorHandler";

export interface SelectableExportColumn<T> extends ExportColumn<T> {
    /** Stable API identifier, independent of the displayed Excel header. */
    id: string;
}

export function exportColumnOptions<T>(columns: SelectableExportColumn<T>[]) {
    return {
        columns: columns.map(({ id, header }) => ({ id, label: header })),
        defaultColumns: columns.map(column => column.id)
    };
}

/** Undefined keeps the existing full register; explicit selections must be valid. */
export function selectExportColumns<T>(
    available: SelectableExportColumn<T>[],
    requested: unknown
): SelectableExportColumn<T>[] {
    if (requested === undefined) return [...available];
    const values = typeof requested === "string" ? [requested] : requested;
    if (!Array.isArray(values) || !values.length || values.some(value => typeof value !== "string")) {
        throw new ApiError("columns must be a comma-separated list of export column IDs", 400);
    }
    const ids = values.flatMap(value => value.split(",").map(id => id.trim()));
    if (ids.some(id => !id)) throw new ApiError("Select at least one column; empty column IDs are not allowed", 400);
    const byId = new Map(available.map(column => [column.id, column]));
    const selected = new Set<string>();
    return ids.map(id => {
        const column = byId.get(id);
        if (!column) throw new ApiError(`Unknown export column: ${id}`, 400);
        if (selected.has(id)) throw new ApiError(`Duplicate export column: ${id}`, 400);
        selected.add(id);
        return column;
    });
}

/** Use a text column for the label, or omit it when every selected column is numeric. */
export function exportTotalLabelColumn<T>(columns: SelectableExportColumn<T>[]): number {
    const particulars = columns.findIndex(column => column.id === "particulars");
    if (particulars >= 0) return particulars;
    return columns.findIndex(column => !column.numFmt);
}
