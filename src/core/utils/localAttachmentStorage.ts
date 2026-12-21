import fs from "fs";
import os from "os";
import path from "path";
import { ApiError } from "../middleware/errorHandler";

export type AttachmentKind = "purchase" | "sale";

export type SavedAttachment = {
    originalName: string;
    storedName: string;
    mimeType: string;
    sizeBytes: number;
    absolutePath: string;
};

const MAX_BYTES = 10 * 1024 * 1024;

const ALLOWED_MIME = new Set([
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-excel"
]);

const ALLOWED_EXT = new Set([".pdf", ".xlsx", ".xls"]);

const FOLDER_BY_KIND: Record<AttachmentKind, string> = {
    purchase: "Purchase Attachment",
    sale: "Sale Attachment"
};

function attachmentRoot() {
    const configured = process.env.ATTACHMENT_ROOT?.trim();
    if (configured) {
        return path.resolve(configured);
    }
    return path.join(os.homedir(), "Documents");
}

function kindDir(kind: AttachmentKind) {
    return path.join(attachmentRoot(), FOLDER_BY_KIND[kind]);
}

export function ensureAttachmentDirs() {
    for (const kind of Object.keys(FOLDER_BY_KIND) as AttachmentKind[]) {
        const dir = kindDir(kind);
        fs.mkdirSync(dir, { recursive: true });
    }
}

function sanitizeOriginalName(name: string) {
    const base = path.basename(name || "invoice").replace(/[^\w.\-()+\s]/g, "_");
    const trimmed = base.trim() || "invoice";
    return trimmed.slice(0, 180);
}

function extensionOf(originalName: string, mimeType: string) {
    const ext = path.extname(originalName).toLowerCase();
    if (ALLOWED_EXT.has(ext)) return ext;
    if (mimeType === "application/pdf") return ".pdf";
    if (
        mimeType ===
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    ) {
        return ".xlsx";
    }
    if (mimeType === "application/vnd.ms-excel") return ".xls";
    throw new ApiError("Only PDF or Excel (.xlsx/.xls) files are allowed", 400);
}

export function validateAttachmentFile(file?: Express.Multer.File | null) {
    if (!file) {
        throw new ApiError("Attachment file is required", 400);
    }

    if (!file.buffer?.length) {
        throw new ApiError("Uploaded file is empty", 400);
    }

    if (file.size > MAX_BYTES) {
        throw new ApiError("Attachment must be 10MB or smaller", 400);
    }

    const mime = (file.mimetype || "").toLowerCase();
    const ext = path.extname(file.originalname || "").toLowerCase();

    if (!ALLOWED_MIME.has(mime) && !ALLOWED_EXT.has(ext)) {
        throw new ApiError("Only PDF or Excel (.xlsx/.xls) files are allowed", 400);
    }

    return file;
}

export function saveInvoiceAttachment(
    kind: AttachmentKind,
    entityId: string,
    file: Express.Multer.File,
    previousStoredName?: string | null
): SavedAttachment {
    const valid = validateAttachmentFile(file);
    ensureAttachmentDirs();

    const originalName = sanitizeOriginalName(valid.originalname);
    const ext = extensionOf(originalName, valid.mimetype);
    const storedName = `${entityId}__${Date.now()}${ext}`;
    const absolutePath = path.join(kindDir(kind), storedName);

    // Prevent path escape even if storedName is ever mistyped.
    if (!absolutePath.startsWith(kindDir(kind))) {
        throw new ApiError("Invalid attachment path", 400);
    }

    fs.writeFileSync(absolutePath, valid.buffer);

    if (previousStoredName) {
        deleteInvoiceAttachment(kind, previousStoredName);
    }

    return {
        originalName,
        storedName,
        mimeType: valid.mimetype || (ext === ".pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        sizeBytes: valid.size,
        absolutePath
    };
}

export function resolveInvoiceAttachmentPath(
    kind: AttachmentKind,
    storedName: string
) {
    const safeName = path.basename(storedName);
    const absolutePath = path.join(kindDir(kind), safeName);

    if (!absolutePath.startsWith(kindDir(kind))) {
        throw new ApiError("Invalid attachment path", 400);
    }

    if (!fs.existsSync(absolutePath)) {
        throw new ApiError("Attachment file not found on disk", 404);
    }

    return absolutePath;
}

export function deleteInvoiceAttachment(
    kind: AttachmentKind,
    storedName?: string | null
) {
    if (!storedName) return;

    try {
        const absolutePath = resolveInvoiceAttachmentPath(kind, storedName);
        fs.unlinkSync(absolutePath);
    } catch {
        // Missing file on disk is fine during replace/delete.
    }
}

export function attachmentPublicMeta(entity: {
    attachmentOriginalName?: string | null;
    attachmentStoredName?: string | null;
    attachmentMimeType?: string | null;
    attachmentSizeBytes?: number | null;
    attachmentUploadedAt?: Date | null;
}) {
    const hasAttachment = Boolean(entity.attachmentStoredName);

    return {
        hasAttachment,
        attachmentOriginalName: entity.attachmentOriginalName || null,
        attachmentMimeType: entity.attachmentMimeType || null,
        attachmentSizeBytes: entity.attachmentSizeBytes ?? null,
        attachmentUploadedAt: entity.attachmentUploadedAt || null
    };
}
