import { Request, Response, NextFunction } from "express";
import { ManufacturingService } from "./manufacturing.service";

const actor = (req: Request) => (req as any).user;

export const previewManufacture = async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({
            success: true,
            message: "Blending preview generated successfully",
            data: await ManufacturingService.previewManufacture(actor(req), req.body)
        });
    } catch (e) {
        next(e);
    }
};

export const createManufacture = async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.status(201).json({
            success: true,
            message: "Blending document created successfully",
            data: { manufacture: await ManufacturingService.createManufacture(actor(req), req.body) }
        });
    } catch (e) {
        next(e);
    }
};

export const getManufacture = async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({
            success: true,
            message: "Manufacturing document retrieved successfully",
            data: { manufacture: await ManufacturingService.getManufacture(actor(req), (req as any).params.manufactureId) }
        });
    } catch (e) {
        next(e);
    }
};

export const updateManufacture = async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({
            success: true,
            message: "Blending document updated successfully",
            data: { manufacture: await ManufacturingService.updateManufacture(actor(req), (req as any).params.manufactureId, req.body) }
        });
    } catch (e) {
        next(e);
    }
};

export const listManufactures = async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({
            success: true,
            message: "Manufacturing documents retrieved successfully",
            data: {
                manufactures: await ManufacturingService.listManufactures(
                    actor(req),
                    req.query.status as any,
                    req.query.branchId as string
                )
            }
        });
    } catch (e) {
        next(e);
    }
};

export const approveManufacture = async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({
            success: true,
            message: "Blending approved successfully",
            data: { manufacture: await ManufacturingService.approveManufacture(actor(req), (req as any).params.manufactureId) }
        });
    } catch (e) {
        next(e);
    }
};

export const rejectManufacture = async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({
            success: true,
            message: "Blending rejected successfully",
            data: {
                manufacture: await ManufacturingService.rejectManufacture(
                    actor(req),
                    (req as any).params.manufactureId,
                    req.body?.remarks
                )
            }
        });
    } catch (e) {
        next(e);
    }
};
