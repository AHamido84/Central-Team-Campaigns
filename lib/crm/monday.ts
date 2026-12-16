import { ConnectorError } from "@/lib/sync/types";

/**
 * Read-only Monday.com GraphQL client. Pinned to one API version so a Monday
 * release can't change the shape of what we read. Nothing here writes to Monday.
 */
export const MONDAY_API_VERSION = "2026-10";
const URL = "https://api.monday.com/v2";
const PAGE = 250;

export interface MondayColumn {
  id: string;
  title: string;
  type: string;
  /** Labels for status and dropdown columns, to pick from on the mapping screen. */
  labels: string[];
}
export interface MondayBoardInfo {
  id: string;
  name: string;
  workspace: string;
  items_count: number;
}
export interface MondayBoardDetail extends MondayBoardInfo {
  columns: MondayColumn[];
  groups: { id: string; title: string }[];
}
export interface MondayItem {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  group: { id: string; title: string } | null;
  /** column id → display text */
  values: Record<string, string>;
}

interface GqlError {
  message?: string;
  extensions?: { code?: string; status_code?: number };
}

export function mondayError(errors: GqlError[] | undefined, status: number, fallback = ""): ConnectorError {
  const e = errors?.[0];
  const code = e?.extensions?.code ?? "";
  const msg = (e?.message ?? fallback).slice(0, 200);
  if (status === 401 || /unauthor|not authenticated|invalid token/i.test(code + msg)) return new ConnectorError("badToken", msg);
  if (status === 429 || /complexity|rate.?limit|MAX_CONCURRENCY|DAILY_LIMIT/i.test(code + msg)) return new ConnectorError("rateLimit", msg);
  if (status === 403 || /permission|USER_UNAUTHORIZED|forbidden/i.test(code + msg)) return new ConnectorError("noAccess", msg);
  if (/ResourceNotFound|not found|InvalidBoardId/i.test(code + msg)) return new ConnectorError("boardNotFound", msg);
  return new ConnectorError("apiError", msg || `HTTP ${status}`);
}

export async function gql<T>(token: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  if (!token) throw new ConnectorError("notConfigured");
  let res: Response;
  try {
    res = await fetch(URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: token, "API-Version": MONDAY_API_VERSION },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(45_000),
      cache: "no-store",
    });
  } catch (e) {
    throw new ConnectorError("network", (e as Error).name === "TimeoutError" ? "timeout" : "");
  }
  const body = (await res.json().catch(() => ({}))) as { data?: T; errors?: GqlError[]; error_message?: string; error_code?: string };
  if (!res.ok || body.errors?.length || body.error_code) throw mondayError(body.errors, res.status, body.error_message ?? body.error_code);
  return body.data as T;
}

/** Status and dropdown labels from settings_str (both old and new shapes). */
export function columnLabels(type: string, settingsStr: string): string[] {
  if (type !== "status" && type !== "dropdown") return [];
  try {
    const s = JSON.parse(settingsStr || "{}") as { labels?: Record<string, string> | { id: number; name: string }[] };
    if (Array.isArray(s.labels)) return s.labels.map((l) => l.name).filter(Boolean);
    return Object.values(s.labels ?? {}).filter(Boolean);
  } catch {
    return [];
  }
}

/** Display text of a column value. Mirror and connect columns have no `text`, only display_value. */
export function valueText(v: { type: string; text: string | null; value: string | null; display_value?: string | null }): string {
  if (v.display_value) return v.display_value.trim();
  if (v.type === "checkbox") {
    try {
      return (JSON.parse(v.value ?? "{}") as { checked?: boolean | string }).checked ? "v" : "";
    } catch {
      return v.text ?? "";
    }
  }
  if (v.type === "phone") {
    try {
      const p = (JSON.parse(v.value ?? "{}") as { phone?: string }).phone;
      if (p) return p.trim();
    } catch {
      /* use text */
    }
  }
  return (v.text ?? "").trim();
}

export async function mondayMe(token: string) {
  const d = await gql<{ me: { name: string; account: { name: string; slug: string } } }>(token, "query { me { name account { name slug } } }");
  return { name: d.me.name, account: d.me.account?.name ?? "", slug: d.me.account?.slug ?? "" };
}

export async function listBoards(token: string): Promise<MondayBoardInfo[]> {
  const out: MondayBoardInfo[] = [];
  for (let page = 1; page <= 20; page++) {
    const d = await gql<{ boards: { id: string; name: string; type: string; items_count: number | null; workspace: { name: string } | null }[] }>(
      token,
      "query ($page: Int!) { boards(limit: 100, page: $page, state: active, order_by: used_at) { id name type items_count workspace { name } } }",
      { page },
    );
    out.push(...d.boards.filter((b) => b.type === "board").map((b) => ({ id: String(b.id), name: b.name, workspace: b.workspace?.name ?? "Main workspace", items_count: b.items_count ?? 0 })));
    if (d.boards.length < 100) break;
  }
  return out;
}

export async function boardDetail(token: string, boardId: string): Promise<MondayBoardDetail> {
  const d = await gql<{ boards: { id: string; name: string; items_count: number | null; workspace: { name: string } | null; columns: { id: string; title: string; type: string; settings_str: string }[]; groups: { id: string; title: string }[] }[] }>(
    token,
    "query ($ids: [ID!]) { boards(ids: $ids) { id name items_count workspace { name } columns { id title type settings_str } groups { id title } } }",
    { ids: [boardId] },
  );
  const b = d.boards[0];
  if (!b) throw new ConnectorError("boardNotFound", boardId);
  return {
    id: String(b.id),
    name: b.name,
    workspace: b.workspace?.name ?? "Main workspace",
    items_count: b.items_count ?? 0,
    columns: b.columns.filter((c) => c.id !== "name").map((c) => ({ id: c.id, title: c.title, type: c.type, labels: columnLabels(c.type, c.settings_str) })),
    groups: b.groups,
  };
}

type RawItem = {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  group: { id: string; title: string } | null;
  column_values: { id: string; type: string; text: string | null; value: string | null; display_value?: string | null }[];
};
const ITEM_FIELDS = `id name created_at updated_at group { id title }
  column_values(ids: $cols) { id type text value
    ... on MirrorValue { display_value }
    ... on BoardRelationValue { display_value }
    ... on DependencyValue { display_value } }`;

const toItem = (i: RawItem): MondayItem => ({
  id: String(i.id),
  name: i.name,
  created_at: i.created_at,
  updated_at: i.updated_at,
  group: i.group,
  values: Object.fromEntries(i.column_values.map((v) => [v.id, valueText(v)])),
});

/** Every item on a board, reading only the given columns. Follows the cursor until the end. */
export async function boardItems(token: string, boardId: string, columnIds: string[], opts: { limit?: number; deadline?: number } = {}): Promise<{ items: MondayItem[]; complete: boolean }> {
  const cols = [...new Set(columnIds.filter(Boolean))];
  const max = opts.limit ?? Infinity;
  const first = await gql<{ boards: { items_page: { cursor: string | null; items: RawItem[] } }[] }>(
    token,
    `query ($ids: [ID!], $cols: [String!], $limit: Int!) { boards(ids: $ids) { items_page(limit: $limit) { cursor items { ${ITEM_FIELDS} } } } }`,
    { ids: [boardId], cols, limit: Math.min(PAGE, max) },
  );
  const b = first.boards[0];
  if (!b) throw new ConnectorError("boardNotFound", boardId);
  const items = b.items_page.items.map(toItem);
  let cursor = b.items_page.cursor;
  while (cursor && items.length < max) {
    if (opts.deadline && Date.now() > opts.deadline) return { items, complete: false };
    const d = await gql<{ next_items_page: { cursor: string | null; items: RawItem[] } }>(
      token,
      `query ($cursor: String!, $cols: [String!], $limit: Int!) { next_items_page(cursor: $cursor, limit: $limit) { cursor items { ${ITEM_FIELDS} } } }`,
      { cursor, cols, limit: PAGE },
    );
    items.push(...d.next_items_page.items.map(toItem));
    cursor = d.next_items_page.cursor;
  }
  return { items: items.slice(0, max === Infinity ? undefined : max), complete: !cursor || items.length >= max };
}
