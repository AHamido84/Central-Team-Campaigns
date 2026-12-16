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

export async function saveCompanyToken(provider: string, companyId: string, token: string, actor: string) {
  const existing = (await getAll("Secrets", { includeDeleted: true })).find((r) => r.provider === provider && r.company_id === companyId);
  const data = { ciphertext: encryptSecret(token), hint: maskSecret(token), is_deleted: false, updated_by: actor };
  if (existing) await update("Secrets", existing.id, data, actor);
  else await insert("Secrets", { provider, company_id: companyId, ...data }, actor);
}

export async function removeCompanyToken(provider: string, companyId: string, actor: string) {
  const existing = (await rows(provider)).find((r) => r.company_id === companyId);
  // Overwrite the ciphertext too, so nothing usable stays in the Sheet.
  if (existing) await update("Secrets", existing.id, { ciphertext: "", hint: "", is_deleted: true, updated_by: actor }, actor);
}
