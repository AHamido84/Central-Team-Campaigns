import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Encrypts small secrets (platform tokens) before they are written to the
 * Sheet. AES-256-GCM with a key derived from SECRETS_KEY, or AUTH_SECRET when
 * SECRETS_KEY is not set. Anyone who opens the Sheet sees only ciphertext.
 * Changing that variable makes saved tokens unreadable: enter them again.
 */
function key(): Buffer {
  const material = process.env.SECRETS_KEY || process.env.AUTH_SECRET || "";
  if (material.length < 16) throw new Error("secretsKeyMissing");
  return Buffer.from(hkdfSync("sha256", material, "qaswarah-ads-hub", "platform-secrets-v1", 32));
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(":");
}

/** Returns "" when the value can't be decrypted (wrong key or tampered). */
export function decryptSecret(stored: string): string {
  const [v, iv, tag, ct] = stored.split(":");
  if (v !== "v1" || !iv || !tag || !ct) return "";
  try {
    const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
  } catch {
    return "";
  }
}

/** "••••a1b2": enough to recognise a token, never enough to use it. */
export const maskSecret = (plain: string) => (plain.length > 8 ? `••••${plain.slice(-4)}` : "••••");
