import { Request, Response, NextFunction } from "express";
import { KPIService } from "./kpi.service";


export const getDashboardKPIs = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    try {

        const actor =
            (req as any).user;

        const query = {
            period: req.query.period as string,
            branchId: req.query.branchId as string,
            startDate: req.query.startDate as string,
            endDate: req.query.endDate as string
        };

        // Without a section the complete Dashboard is returned.
        const result = req.query.section === undefined
            ? await KPIService.getDashboardKPIs(actor, query)
            : await KPIService.getDashboardSection(actor, query, req.query.section);

        return res.status(200).json({

            success: true,

            message:
                "Dashboard KPIs fetched successfully",

            data: result
        });

    } catch (error) {

        next(error);
    }
};
