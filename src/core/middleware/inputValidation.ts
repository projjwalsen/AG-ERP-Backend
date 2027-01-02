import { Request, Response, NextFunction } from "express";
import { assertPositiveDensity } from "../utils/density.utils";
import { parseCalendarDate } from "../utils/date.validation";

/** Shared validation covers nested transport dates and composition densities too. */
export function validateInputFields(value: unknown, path = ""): void {
    if (!value || typeof value !== "object" || value instanceof Date) return;
    for (const [key, fieldValue] of Object.entries(value)) {
        const field = path ? `${path}.${key}` : key;
        if (fieldValue === undefined || fieldValue === null) continue;
        if (key === "density" || key.endsWith("Density") || key.endsWith("_density")) {
            assertPositiveDensity(fieldValue, field);
        } else if (key === "date" || key.endsWith("Date") || key.endsWith("_date")) {
            // Optional dates may be blank; required fields remain the service's responsibility.
            if (fieldValue !== "") parseCalendarDate(fieldValue, field);
        } else {
            validateInputFields(fieldValue, field);
        }
    }
}

export function validateRequestInput(req: Request, _res: Response, next: NextFunction) {
    try {
        validateInputFields(req.body);
        validateInputFields(req.query);
        next();
    } catch (error) {
        next(error);
    }
}
