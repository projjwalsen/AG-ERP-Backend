import crypto from "crypto";

export function normalizeBase64(value: string): string {
    return value.replace(/\s+/g, "");
}

export function publicKeyFromConfig(raw: string): string {
    const trimmed = raw.trim().replace(/\\n/g, "\n");
    if (trimmed.includes("BEGIN PUBLIC KEY")) {
        return trimmed;
    }

    const body = normalizeBase64(trimmed);
    const lines = body.match(/.{1,64}/g) ?? [];
    return `-----BEGIN PUBLIC KEY-----\n${lines.join("\n")}\n-----END PUBLIC KEY-----\n`;
}

export function encryptAuthData(
    payload: Record<string, string>,
    publicKeyPem: string
): string {
    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
    const encrypted = crypto.publicEncrypt(
        {
            key: publicKeyPem,
            padding: crypto.constants.RSA_PKCS1_PADDING,
        },
        Buffer.from(encoded, "utf8")
    );
    return encrypted.toString("base64");
}

function aesAlgorithm(key: Buffer): string {
    if (key.length === 16) return "aes-128-ecb";
    if (key.length === 24) return "aes-192-ecb";
    if (key.length === 32) return "aes-256-ecb";
    throw new Error("e-Way Bill encryption key has an unexpected length");
}

export function encryptAesFromBytes(plain: Buffer, key: Buffer): string {
    const cipher = crypto.createCipheriv(aesAlgorithm(key), key, null);
    return Buffer.concat([cipher.update(plain), cipher.final()]).toString("base64");
}

export function decryptAesToBuffer(encryptedB64: string, key: Buffer): Buffer {
    const decipher = crypto.createDecipheriv(aesAlgorithm(key), key, null);
    const encrypted = Buffer.from(normalizeBase64(encryptedB64), "base64");
    return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

export function decryptSek(encryptedSek: string, appKey: Buffer): Buffer {
    return decryptAesToBuffer(encryptedSek, appKey);
}

export function readGstinData(
    body: Record<string, unknown>,
    sek: Buffer
): Record<string, unknown> {
    const data = body.data ?? body.Data;
    if (data && typeof data === "object") {
        return data as Record<string, unknown>;
    }
    if (typeof data !== "string" || !data.trim()) {
        throw new Error("e-Way Bill GST lookup returned no GSTIN details");
    }

    const rekField = body.rek ?? body.Rek;
    if (typeof rekField !== "string" || !rekField.trim()) {
        const decoded = Buffer.from(normalizeBase64(data), "base64").toString("utf8");
        return JSON.parse(decoded) as Record<string, unknown>;
    }

    const rek = decryptAesToBuffer(rekField, sek);
    const jsonBytes = decryptAesToBuffer(data, rek);
    return JSON.parse(jsonBytes.toString("utf8")) as Record<string, unknown>;
}
