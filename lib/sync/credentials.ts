import { decryptSecret, encryptSecret, maskSecret } from "@/lib/crypto/secrets";
import { getAll, insert, update } from "@/lib/sheets/repository";

export interface TokenStatus {
  company_id: string;
  provider: string;
  hint: string;
  updated_at: string;
  updated_by: string;
  /** false when the saved value can't be decrypted (the key changed). */
  readable: boolean;
}

async function rows(provider: string) {
  return (await getAll("Secrets").catch(() => [])).filter((r) => r.provider === provider);
}

/** The company's token in plain text, server side only. "" when none. */
export async function companyToken(provider: string, companyId: string): Promise<string> {
  const row = (await rows(provider)).find((r) => r.company_id === companyId);
  return row ? decryptSecret(row.ciphertext) : "";
}

/** Plain tokens for many companies at once (one Sheet read). */
export async function companyTokens(provider: string): Promise<Map<string, string>> {
  return new Map((await rows(provider)).map((r) => [r.company_id, decryptSecret(r.ciphertext)]));
}

/** What the screens may show: a mask and who changed it, never the token. */
export async function tokenStatuses(provider: string): Promise<TokenStatus[]> {
  return (await rows(provider)).map((r) => ({
    company_id: r.company_id,
    provider,
    hint: r.hint,
    updated_at: r.updated_at,
    updated_by: r.updated_by || r.created_by,
    readable: decryptSecret(r.ciphertext) !== "",
  }));
}

/** `hint` replaces the default "••••last4" (e.g. the signed-in account name for OAuth logins). */
export async function saveCompanyToken(provider: string, companyId: string, token: string, actor: string, hint?: string) {
  const existing = (await getAll("Secrets", { includeDeleted: true })).find((r) => r.provider === provider && r.company_id === companyId);
  const keep = actor === "sync" && existing?.hint ? existing.hint : undefined;
  const data = { ciphertext: encryptSecret(token), hint: hint ?? keep ?? maskSecret(token), is_deleted: false, updated_by: actor };
  if (existing) await update("Secrets", existing.id, data, actor);
  else await insert("Secrets", { provider, company_id: companyId, ...data }, actor);
}

export async function removeCompanyToken(provider: string, companyId: string, actor: string) {
  const existing = (await rows(provider)).find((r) => r.company_id === companyId);
  // Overwrite the ciphertext too, so nothing usable stays in the Sheet.
  if (existing) await update("Secrets", existing.id, { ciphertext: "", hint: "", is_deleted: true, updated_by: actor }, actor);
}

/* ---------- Platform app keys (client id / secret), one set per platform ---------- */

/** Secrets row that holds a platform app's keys, not a company's token. */
export const APP_SCOPE = "*app";

export async function appCredentials(provider: string): Promise<Record<string, string>> {
  const raw = await companyToken(provider, APP_SCOPE);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}

/** Keeps saved values for fields left empty, so a form can change one key without retyping the others. */
export async function saveAppCredentials(provider: string, values: Record<string, string>, actor: string) {
  const current = await appCredentials(provider);
  const merged = { ...current };
  for (const [k, v] of Object.entries(values)) if (v.trim()) merged[k] = v.trim();
  await saveCompanyToken(provider, APP_SCOPE, JSON.stringify(merged), actor);
  return merged;
}

/** Which app fields are filled, and the last 4 characters of each, for the settings screen. */
export async function appCredentialStatus(provider: string): Promise<Record<string, string>> {
  const app = await appCredentials(provider);
  return Object.fromEntries(Object.entries(app).filter(([, v]) => v).map(([k, v]) => [k, maskSecret(v)]));
}

/** Everything a connector needs for one company. A refreshed token is saved back encrypted. */
export async function connContext(provider: string, companyId: string, token?: string) {
  const [value, app] = await Promise.all([token !== undefined ? Promise.resolve(token) : companyToken(provider, companyId), appCredentials(provider)]);
  return {
    token: value,
    app,
    save: async (next: string) => {
      if (next && next !== value) await saveCompanyToken(provider, companyId, next, "sync");
    },
  };
}
