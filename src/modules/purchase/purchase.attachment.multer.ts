import multer from "multer";
import { ApiError } from "../../core/middleware/errorHandler";

export const purchaseAttachmentUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 10 * 1024 * 1024
    },
    fileFilter(_req, file, cb) {
        const allowed = [
            "application/pdf",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "application/vnd.ms-excel"
        ];

        const name = (file.originalname || "").toLowerCase();
        const okExt =
            name.endsWith(".pdf") ||
            name.endsWith(".xlsx") ||
            name.endsWith(".xls");

        if (allowed.includes(file.mimetype) || okExt) {
            cb(null, true);
            return;
        }

        cb(
            new ApiError(
                "Only PDF or Excel (.xlsx/.xls) files are allowed",
                400
            ) as any
        );
    }
});
