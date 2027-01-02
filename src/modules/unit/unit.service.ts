import { Prisma, ProductUnit } from "@prisma/client";
import { prisma } from "../../config/db";
import { ApiError } from "../../core/middleware/errorHandler";

export type UnitInput = {
    name?: unknown;
    symbol?: unknown;
    baseUnit?: unknown;
    conversionFactor?: unknown;
    isActive?: unknown;
};

const MAX_FACTOR = 1_000_000_000;

/** Checks a full unit form. The symbol is stored in capitals so "Drum" and "DRUM" are one unit. */
export function readUnit(input: UnitInput) {
    const name = String(input.name ?? "").trim();
    const symbol = String(input.symbol ?? "").trim().toUpperCase();
    const conversionFactor = Number(input.conversionFactor ?? 1);

    if (!name) throw new ApiError("Unit name is required", 400);
    if (name.length > 60) throw new ApiError("Unit name can have at most 60 characters", 400);
    if (!symbol) throw new ApiError("Unit symbol is required", 400);
    if (symbol.length > 12) throw new ApiError("Unit symbol can have at most 12 characters", 400);
    if (!Object.values(ProductUnit).includes(input.baseUnit as ProductUnit)) {
        throw new ApiError("Choose KG, LTR, MT or NOS as the stock unit", 400);
    }
    // Six decimals are stored, so anything smaller would become zero.
    if (!(conversionFactor >= 0.000001 && conversionFactor <= MAX_FACTOR)) {
        throw new ApiError("Conversion must be a number greater than zero", 400);
    }

    return { name, symbol, baseUnit: input.baseUnit as ProductUnit, conversionFactor };
}

const duplicateSymbol = (error: unknown, symbol: string) =>
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002"
        ? new ApiError(`Unit ${symbol} already exists`, 409)
        : error;

export class UnitService {
    static async listUnits() {
        return prisma.unit.findMany({ orderBy: [{ isSystem: "desc" }, { name: "asc" }] });
    }

    static async createUnit(input: UnitInput) {
        const data = readUnit(input);
        try {
            return await prisma.unit.create({ data });
        } catch (error) {
            throw duplicateSymbol(error, data.symbol);
        }
    }

    static async updateUnit(unitId: string, input: UnitInput) {
        const unit = await prisma.unit.findUnique({ where: { id: unitId } });
        if (!unit) throw new ApiError("Unit not found", 404);
        if (unit.isSystem) throw new ApiError("Built-in units cannot be changed", 400);
        if (input.isActive !== undefined && typeof input.isActive !== "boolean") {
            throw new ApiError("isActive must be a boolean", 400);
        }

        const data = readUnit({
            name: input.name ?? unit.name,
            symbol: input.symbol ?? unit.symbol,
            baseUnit: input.baseUnit ?? unit.baseUnit,
            conversionFactor: input.conversionFactor ?? unit.conversionFactor,
        });
        try {
            return await prisma.unit.update({
                where: { id: unitId },
                data: { ...data, isActive: input.isActive as boolean | undefined },
            });
        } catch (error) {
            throw duplicateSymbol(error, data.symbol);
        }
    }
}
