/**
 * The guest's own recent orders (kept on this device for 2 days) and the phone
 * number they typed (2 hours only). Expired entries are dropped whenever they're
 * read; the server also refuses to report orders older than 2 days. Orders
 * themselves are never deleted on the server.
 */

/** Phone number: 2 hours. */
export const GUEST_RETENTION_MS = 2 * 60 * 60_000;
/** The guest's order history: 2 days. */
export const ORDER_HISTORY_MS = 2 * 24 * 60 * 60_000;
const ORDERS_KEY = "firdavs:orders";
const PHONE_KEY = "firdavs:phone";

export type HistoryEntry = {
  requestId: string;
  number: number;
  table: string;
  total: number;
  unpriced: number;
  createdAt: number;
  channel: "sms" | "telegram";
  status: string;
  items?: { name: string; qty: number }[];
  acceptedAt?: number | null;
};

function load<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function store(key: string, value: unknown) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // private mode / storage full: history is a convenience only
  }
}

export function readHistory(): HistoryEntry[] {
  const since = Date.now() - ORDER_HISTORY_MS;
  const all = load<HistoryEntry[]>(ORDERS_KEY);
  const fresh = Array.isArray(all) ? all.filter((e) => e && typeof e.createdAt === "number" && e.createdAt > since) : [];
  if (Array.isArray(all) && fresh.length !== all.length) store(ORDERS_KEY, fresh.length ? fresh : null);
  return fresh;
}

export function writeHistory(entries: HistoryEntry[]) {
  store(ORDERS_KEY, entries.length ? entries.slice(0, 50) : null);
}

export function rememberOrder(entry: HistoryEntry): HistoryEntry[] {
  const next = [entry, ...readHistory().filter((e) => e.requestId !== entry.requestId)].slice(0, 50);
  writeHistory(next);
  return next;
}

// The server's clock (from its replies): the 3-minute cancel window counts from the server's order
// time, so a phone whose clock is off — or a reloaded page — never shows a wrong deadline.
let clockSkew = 0;
export const syncServerClock = (serverNow: unknown) => {
  if (typeof serverNow === "number" && Number.isFinite(serverNow)) clockSkew = serverNow - Date.now();
};
export const serverNow = () => Date.now() + clockSkew;

export function readPhone(): string {
  const saved = load<{ value: string; expiresAt: number }>(PHONE_KEY);
  if (!saved || typeof saved.value !== "string" || !(saved.expiresAt > Date.now())) {
    if (saved) store(PHONE_KEY, null);
    return "";
  }
  return saved.value;
}

export function rememberPhone(value: string) {
  store(PHONE_KEY, value ? { value, expiresAt: Date.now() + GUEST_RETENTION_MS } : null);
}
