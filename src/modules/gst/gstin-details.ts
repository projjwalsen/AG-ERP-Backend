import { ApiError } from "../../core/middleware/errorHandler";

export type AgencyGstMetadata = {
    gstLegalName: string | null;
    gstTradeName: string | null;
    gstStatus: string | null;
    gstTaxpayerType: string | null;
    gstRegistrationDate: Date | null;
    gstBlockStatus: string | null;
    gstAddress: string | null;
    gstStateCode: string | null;
    gstPinCode: string | null;
    gstVerifiedAt: Date | null;
};

const TAXPAYER_TYPES: Record<string, string> = {
    REG: "Regular",
    COM: "Composition",
    TDS: "Tax Deductor",
    TCS: "Tax Collector",
    SEZ: "SEZ",
    ISD: "Input Service Distributor",
    NRTP: "Non Resident Taxable Person",
    OIDAR: "OIDAR",
};

const STATUS_LABELS: Record<string, string> = {
    ACT: "Active",
    ACTIVE: "Active",
    CNL: "Cancelled",
    INA: "Inactive",
    PRO: "Provisional",
};

export function emptyGstMetadata(): AgencyGstMetadata {
    return {
        gstLegalName: null,
        gstTradeName: null,
        gstStatus: null,
        gstTaxpayerType: null,
        gstRegistrationDate: null,
        gstBlockStatus: null,
        gstAddress: null,
        gstStateCode: null,
        gstPinCode: null,
        gstVerifiedAt: null,
    };
}

function text(value: unknown): string | null {
    if (value == null) return null;
    const normalized = String(value).trim();
    return normalized.length > 0 ? normalized : null;
}

function stateCode(value: unknown): string | null {
    const raw = text(value);
    if (!raw) return null;
    const digits = raw.replace(/\D/g, "");
    if (!digits) return raw;
    return digits.padStart(2, "0").slice(-2);
}

function registrationDate(value: unknown): Date | null {
    const raw = text(value);
    if (!raw) return null;

    const indian = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(raw);
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
    const parts = indian
        ? { day: Number(indian[1]), month: Number(indian[2]), year: Number(indian[3]) }
        : iso
            ? { day: Number(iso[3]), month: Number(iso[2]), year: Number(iso[1]) }
            : null;
    if (!parts) return null;

    const parsed = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
    if (
        parsed.getUTCFullYear() !== parts.year ||
        parsed.getUTCMonth() !== parts.month - 1 ||
        parsed.getUTCDate() !== parts.day
    ) {
        return null;
    }
    return parsed;
}

export function toAgencyGstMetadata(
    raw: Record<string, unknown>,
    requestedGstin: string,
    verifiedAt = new Date()
): AgencyGstMetadata {
    const returnedGstin = text(raw.gstin ?? raw.Gstin)?.toUpperCase();
    if (returnedGstin && returnedGstin !== requestedGstin) {
        throw new ApiError("e-Way Bill returned details for a different GSTIN", 424);
    }

    const status = text(raw.status ?? raw.Status)?.toUpperCase() ?? null;
    if (!status) {
        throw new ApiError("e-Way Bill did not return a GSTIN status", 424);
    }
    if (status !== "ACT" && status !== "ACTIVE") {
        const label = STATUS_LABELS[status] ?? status;
        throw new ApiError(`GSTIN is not active. Current status: ${label}`, 400);
    }

    const blockStatus = text(raw.blkStatus ?? raw.BlkStatus)?.toUpperCase() ?? null;
    if (blockStatus === "B") {
        throw new ApiError("GSTIN is blocked on the e-Way Bill system", 400);
    }

    const registeredState = stateCode(raw.stateCode ?? raw.StateCode);
    if (registeredState && requestedGstin.slice(0, 2) !== registeredState) {
        throw new ApiError("GSTIN state code does not match the registered state", 400);
    }

    const taxpayerCode = text(raw.txpType ?? raw.TxpType)?.toUpperCase() ?? null;
    const address = [
        text(raw.address1 ?? raw.AddrBno ?? raw.addrBno),
        text(raw.address2 ?? raw.AddrSt ?? raw.addrSt),
        text(raw.AddrLoc ?? raw.addrLoc),
        text(raw.AddrBnm ?? raw.addrBnm),
    ].filter((part): part is string => Boolean(part));

    return {
        gstLegalName: text(raw.legalName ?? raw.LegalName),
        gstTradeName: text(raw.tradeName ?? raw.TradeName),
        gstStatus: status === "ACTIVE" ? "ACT" : status,
        gstTaxpayerType: taxpayerCode
            ? TAXPAYER_TYPES[taxpayerCode] ?? taxpayerCode
            : null,
        gstRegistrationDate: registrationDate(raw.dtReg ?? raw.DtReg ?? raw.rgdt),
        gstBlockStatus: blockStatus,
        gstAddress: address.length > 0 ? address.join(", ") : null,
        gstStateCode: registeredState,
        gstPinCode: text(raw.pinCode ?? raw.AddrPncd ?? raw.pncd),
        gstVerifiedAt: verifiedAt,
    };
}
