import { NextFunction, Request, Response } from "express";
import { UnitService } from "./unit.service";

export const listUnits = async (_req: Request, res: Response, next: NextFunction) => {
    try {
        const units = await UnitService.listUnits();
        return res.status(200).json({ success: true, message: "Units retrieved successfully", data: { units } });
    } catch (error) {
        next(error);
    }
};

export const createUnit = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const unit = await UnitService.createUnit(req.body ?? {});
        return res.status(201).json({ success: true, message: "Unit created successfully", data: { unit } });
    } catch (error) {
        next(error);
    }
};

export const updateUnit = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const unit = await UnitService.updateUnit(String(req.params.unitId), req.body ?? {});
        return res.status(200).json({ success: true, message: "Unit updated successfully", data: { unit } });
    } catch (error) {
        next(error);
    }
};
