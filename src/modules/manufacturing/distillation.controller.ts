import { Request, Response, NextFunction } from "express";
import { DistillationService } from "./distillation.service";

const actor = (req: Request) => (req as any).user;

export const createDistillation = async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.status(201).json({
            success: true,
            message: "Distillation started successfully",
            data: { distillation: await DistillationService.create(actor(req), req.body) },
        });
    } catch (e) {
        next(e);
    }
};

export const listDistillations = async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({
            success: true,
            message: "Distillations retrieved successfully",
            data: {
                distillations: await DistillationService.list(
                    actor(req),
                    req.query.branchId as string | undefined
                ),
            },
        });
    } catch (e) {
        next(e);
    }
};

export const getDistillation = async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({
            success: true,
            message: "Distillation retrieved successfully",
            data: {
                distillation: await DistillationService.getById(
                    actor(req),
                    (req as any).params.distillationId
                ),
            },
        });
    } catch (e) {
        next(e);
    }
};

export const terminateDistillation = async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({
            success: true,
            message: "Distillation terminated",
            data: {
                distillation: await DistillationService.terminate(
                    actor(req),
                    (req as any).params.distillationId,
                    req.body?.wastages || [],
                    req.body?.remarks
                ),
            },
        });
    } catch (e) {
        next(e);
    }
};

export const rejectDistillation = async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({
            success: true,
            message: "Distillation rejected",
            data: {
                distillation: await DistillationService.reject(
                    actor(req),
                    (req as any).params.distillationId,
                    req.body?.wastages || [],
                    req.body?.remarks
                ),
            },
        });
    } catch (e) {
        next(e);
    }
};

export const approveDistillation = async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({
            success: true,
            message: "Distillation approved",
            data: {
                distillation: await DistillationService.approve(
                    actor(req),
                    (req as any).params.distillationId,
                    req.body
                ),
            },
        });
    } catch (e) {
        next(e);
    }
};
