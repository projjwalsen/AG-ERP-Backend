import fs from "fs";
import crypto from "crypto";
import { ApiError } from "../../core/middleware/errorHandler";
import { logger } from "../../config/logger";
import {
    decryptSek,
    encryptAuthData,
    publicKeyFromConfig,
    readGstinData,
} from "./ewaybill.crypto";
import { toAgencyGstMetadata, type AgencyGstMetadata } from "./gstin-details";

const TOKEN_ERROR_CODES = new Set(["105", "106", "238"]);
const GSTIN_NOT_FOUND_CODES = new Set(["326", "393"]);
const LOGIN_ERROR_CODES = new Set(["101", "102", "103", "104", "107", "108", "110", "111"]);

const ERROR_MESSAGES: Record<string, string> = {
    "101": "e-Way Bill username was rejected",
    "102": "e-Way Bill password was rejected",
    "103": "e-Way Bill client id was rejected",
    "104": "e-Way Bill client secret was rejected",
    "105": "e-Way Bill session expired",
    "106": "e-Way Bill session expired",
    "107": "e-Way Bill authentication failed",
    "108": "e-Way Bill login was rejected",
    "110": "e-Way Bill client id was rejected",
    "111": "The company GSTIN is not registered for this e-Way Bill client",
    "238": "e-Way Bill session expired",
    "326": "GSTIN was not found on the e-Way Bill system",
    "393": "Invalid GSTIN",
};

type EwaybillConfig = {
    baseUrl: string;
    username: string;
    password: string;
    clientId: string;
    clientSecret: string;
    gstin: string;
    publicKey: string;
};

type Session = {
    authtoken: string;
    sek: Buffer;
    expiresAt: number;
};

let session: Session | null = null;
let pendingAuth: Promise<Session> | null = null;

function requireConfig(): EwaybillConfig {
    const missing: string[] = [];
    const username = process.env.EWAYBILL_USERNAME?.trim();
    const password = process.env.EWAYBILL_PASSWORD?.trim();
    const clientId = process.env.EWAYBILL_CLIENT_ID?.trim();
    const clientSecret = process.env.EWAYBILL_CLIENT_SECRET?.trim();
    const gstin = process.env.EWAYBILL_GSTIN?.trim().toUpperCase();
    const publicKeyFile = process.env.EWAYBILL_PUBLIC_KEY_FILE?.trim();
    const publicKeyInline = process.env.EWAYBILL_PUBLIC_KEY?.trim();

    if (!username) missing.push("EWAYBILL_USERNAME");
    if (!password) missing.push("EWAYBILL_PASSWORD");
    if (!clientId) missing.push("EWAYBILL_CLIENT_ID");
    if (!clientSecret) missing.push("EWAYBILL_CLIENT_SECRET");
    if (!gstin) missing.push("EWAYBILL_GSTIN");
    if (!publicKeyFile && !publicKeyInline) {
        missing.push("EWAYBILL_PUBLIC_KEY or EWAYBILL_PUBLIC_KEY_FILE");
    }
    if (missing.length > 0) {
        throw new ApiError(
            `e-Way Bill GST lookup is not configured. Missing ${missing.join(", ")}`,
            424
        );
    }

    let publicKeyRaw = publicKeyInline ?? "";
    if (publicKeyFile) {
        try {
            publicKeyRaw = fs.readFileSync(publicKeyFile, "utf8");
        } catch {
            throw new ApiError("e-Way Bill public key file could not be read", 424);
        }
    }

    let publicKey: string;
    try {
        publicKey = publicKeyFromConfig(publicKeyRaw);
        crypto.createPublicKey(publicKey);
    } catch {
        throw new ApiError("EWAYBILL_PUBLIC_KEY is not a valid RSA public key", 424);
    }

    const baseUrl = (
        process.env.EWAYBILL_BASE_URL?.trim() || "https://api.ewaybillgst.gov.in/v1.03"
    ).replace(/\/+$/, "");

    return {
        baseUrl,
        username: username!,
        password: password!,
        clientId: clientId!,
        clientSecret: clientSecret!,
        gstin: gstin!,
        publicKey,
    };
}

function isSuccess(status: unknown): boolean {
    return status === 1 || status === "1";
}

function errorCodes(body: Record<string, unknown>): string[] {
    const error = body.error ?? body.Error;
    if (typeof error === "string") {
        return error.split(",").map((code) => code.trim()).filter(Boolean);
    }
    if (!error || typeof error !== "object") return [];
    const codes = (error as Record<string, unknown>).errorCodes
        ?? (error as Record<string, unknown>).errorcodes
        ?? (error as Record<string, unknown>).ErrorCodes;
    if (codes == null) return [];
    return String(codes).split(",").map((code) => code.trim()).filter(Boolean);
}

function failure(codes: string[], gstin?: string): ApiError {
    if (codes.some((code) => GSTIN_NOT_FOUND_CODES.has(code))) {
        return new ApiError(
            gstin
                ? `GSTIN ${gstin} was not found on the e-Way Bill system`
                : "GSTIN was not found on the e-Way Bill system",
            400
        );
    }
    if (codes.some((code) => LOGIN_ERROR_CODES.has(code))) {
        const message = codes.map((code) => ERROR_MESSAGES[code]).find(Boolean);
        return new ApiError(message ?? "e-Way Bill login was rejected", 424);
    }
    const message = codes.map((code) => ERROR_MESSAGES[code]).find(Boolean);
    return new ApiError(
        message ?? `e-Way Bill GST lookup failed (${codes.join(", ") || "unknown error"})`,
        424
    );
}

async function requestJson(url: string, init: RequestInit): Promise<Record<string, unknown>> {
    let response: Response;
    try {
        response = await fetch(url, {
            ...init,
            signal: AbortSignal.timeout(20000),
        });
    } catch (error) {
        logger.warn({ err: error, url }, "e-Way Bill request failed");
        throw new ApiError("e-Way Bill GST lookup is unavailable", 424);
    }

    const text = await response.text();
    if (!text.trim()) {
        throw new ApiError("e-Way Bill GST lookup is unavailable", 424);
    }

    try {
        return JSON.parse(text) as Record<string, unknown>;
    } catch {
        logger.warn({ url, status: response.status }, "e-Way Bill returned a non-JSON response");
        throw new ApiError("e-Way Bill GST lookup returned an unreadable response", 424);
    }
}

async function authenticate(): Promise<Session> {
    const config = requireConfig();
    const appKey = crypto.randomBytes(32);
    let data: string;
    try {
        data = encryptAuthData(
            {
                action: "ACCESSTOKEN",
                username: config.username,
                password: config.password,
                app_key: appKey.toString("base64"),
            },
            config.publicKey
        );
    } catch {
        throw new ApiError("e-Way Bill authentication payload could not be encrypted", 424);
    }

    const body = await requestJson(`${config.baseUrl}/auth`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "client-id": config.clientId,
            "client-secret": config.clientSecret,
            gstin: config.gstin,
        },
        body: JSON.stringify({ Data: data }),
    });

    if (!isSuccess(body.status ?? body.Status)) {
        const codes = errorCodes(body);
        logger.warn({ codes }, "e-Way Bill authentication was rejected");
        throw failure(codes);
    }

    const nested = (body.data ?? body.Data) as Record<string, unknown> | undefined;
    const authtoken = String(
        body.authtoken ?? body.AuthToken ?? nested?.authtoken ?? nested?.AuthToken ?? ""
    ).trim();
    const encryptedSek = String(
        body.sek ?? body.Sek ?? nested?.sek ?? nested?.Sek ?? ""
    ).trim();
    if (!authtoken || !encryptedSek) {
        throw new ApiError("e-Way Bill authentication did not return a session", 424);
    }

    let sek: Buffer;
    try {
        sek = decryptSek(encryptedSek, appKey);
    } catch {
        throw new ApiError("e-Way Bill session could not be decrypted", 424);
    }

    return {
        authtoken,
        sek,
        expiresAt: Date.now() + 345 * 60 * 1000,
    };
}

async function getSession(force: boolean): Promise<Session> {
    if (!force && session && session.expiresAt > Date.now()) {
        return session;
    }
    if (!force && pendingAuth) {
        return pendingAuth;
    }

    const next = authenticate().then((created) => {
        session = created;
        return created;
    });
    pendingAuth = next;
    try {
        return await next;
    } finally {
        if (pendingAuth === next) pendingAuth = null;
    }
}

async function fetchGstinBody(gstin: string, current: Session): Promise<Record<string, unknown>> {
    const config = requireConfig();
    const url = `${config.baseUrl}/Master/GetGSTINDetails?GSTIN=${encodeURIComponent(gstin)}`;
    return requestJson(url, {
        method: "GET",
        headers: {
            "Content-Type": "application/json",
            "client-id": config.clientId,
            "client-secret": config.clientSecret,
            gstin: config.gstin,
            authtoken: current.authtoken,
        },
    });
}

export async function lookupAgencyGstin(gstin: string): Promise<AgencyGstMetadata> {
    const load = async (force: boolean, retried: boolean): Promise<AgencyGstMetadata> => {
        const current = await getSession(force);
        const body = await fetchGstinBody(gstin, current);
        if (!isSuccess(body.status ?? body.Status)) {
            const codes = errorCodes(body);
            if (!retried && codes.some((code) => TOKEN_ERROR_CODES.has(code))) {
                session = null;
                return load(true, true);
            }
            logger.warn({ codes, gstin }, "e-Way Bill GSTIN lookup was rejected");
            throw failure(codes, gstin);
        }

        let details: Record<string, unknown>;
        try {
            details = readGstinData(body, current.sek);
        } catch (error) {
            logger.warn({ err: error, gstin }, "e-Way Bill GSTIN response could not be decrypted");
            throw new ApiError("e-Way Bill GSTIN details could not be read", 424);
        }
        return toAgencyGstMetadata(details, gstin);
    };

    return load(false, false);
}
