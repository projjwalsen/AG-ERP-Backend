import { networkInterfaces } from "os";
import { Request } from "express";

const MAX_METADATA_BYTES = 2 * 1024;

const isLoopback = (ip: string) =>
    ip === "::1" || ip === "localhost" || ip.startsWith("127.");

/**
 * Primary LAN IPv4 of the machine running this server, cached after the
 * first lookup. Used when a request comes from localhost itself (local
 * dev / same-machine browser), where the only peer address available is
 * 127.0.0.1 / ::1 — the log should show the machine's real IP instead.
 */
let cachedHostIp: string | null | undefined;
const hostLanIp = (): string | null => {
    if (cachedHostIp !== undefined) return cachedHostIp;
    cachedHostIp = null;
    for (const entries of Object.values(networkInterfaces())) {
        for (const entry of entries || []) {
            if (entry && entry.family === "IPv4" && !entry.internal) {
                cachedHostIp = entry.address;
                return cachedHostIp;
            }
        }
    }
    return cachedHostIp;
};

/**
 * Best-effort client IP.
 * Prefers the first x-forwarded-for hop (set by the hosting proxy), then
 * req.ip / socket address. IPv4-mapped IPv6 prefixes are stripped.
 * A loopback result (request from the server machine itself) is replaced
 * with that machine's LAN IP so logs never show 127.0.0.1 / ::1.
 */
export const getClientIp = (req: Request): string | null => {
    const forwarded = req.headers["x-forwarded-for"];
    const forwardedValue = Array.isArray(forwarded) ? forwarded[0] : forwarded;

    const raw =
        (typeof forwardedValue === "string" && forwardedValue.split(",")[0].trim()) ||
        (typeof req.headers["x-real-ip"] === "string" && (req.headers["x-real-ip"] as string).trim()) ||
        req.ip ||
        req.socket?.remoteAddress ||
        "";

    if (!raw) return null;

    const ip = raw.replace(/^::ffff:/i, "").slice(0, 64);
    return isLoopback(ip) ? (hostLanIp() ?? ip) : ip;
};

/**
 * Metadata only carries small, known values (file name, file size, counters),
 * so this just drops empty keys and enforces a size cap.
 */
export const sanitizeMetadata = (
    metadata?: Record<string, unknown> | null
): Record<string, unknown> | null => {
    if (!metadata) return null;

    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(metadata)) {
        if (value !== undefined && value !== null && value !== "") {
            cleaned[key] = typeof value === "string" ? value.slice(0, 500) : value;
        }
    }

    if (Object.keys(cleaned).length === 0) return null;

    if (Buffer.byteLength(JSON.stringify(cleaned), "utf8") > MAX_METADATA_BYTES) {
        return { truncated: true };
    }

    return cleaned;
};

/**
 * Copies only the allow-listed keys that exist on `source`.
 */
export const pick = (
    source: any,
    keys: string[]
): Record<string, unknown> => {
    const output: Record<string, unknown> = {};

    if (!source || typeof source !== "object" || Array.isArray(source)) {
        return output;
    }

    for (const key of keys) {
        if (source[key] !== undefined && source[key] !== null && source[key] !== "") {
            output[key] = source[key];
        }
    }

    return output;
};
