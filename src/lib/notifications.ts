import { useEffect, useSyncExternalStore } from "react";

/**
 * In-app notices for this device's own orders ("Your order has been accepted").
 * The device remembers the random ids of the orders it placed and the notices
 * it received — both for 10 days, like the admin's table history — together
 * with which notices were read. Nothing personal is stored.
 */

export const NOTICE_RETENTION_MS = 10 * 24 * 60 * 60_000;
/** Checked while an order placed in the last 3 hours hasn't been accepted yet: every 10 s for 30 min, then every minute. */
const WATCH_MS = 3 * 60 * 60_000;
const FAST_MS = 30 * 60_000;
const POLL_MS = 10_000;
const ORDERS_KEY = "firdavs:notify-orders";
const NOTICES_KEY = "firdavs:notices";

type TrackedOrder = { requestId: string; at: number };
export type Notice = {
  id: number;
  kind: "accepted";
  createdAt: number;
  number: number;
  table: string;
  requestId: string;
  read: boolean;
};

const listeners = new Set<() => void>();
let cache: readonly Notice[] | null = null;
const EMPTY: readonly Notice[] = [];

function load<T>(key: string): T[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

function save(key: string, value: unknown[]) {
  try {
    if (value.length === 0) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // private mode / storage full: notices still work for this visit
  }
}

function trackedOrders(): TrackedOrder[] {
  const since = Date.now() - NOTICE_RETENTION_MS;
  return load<TrackedOrder>(ORDERS_KEY).filter((o) => o && typeof o.requestId === "string" && o.at > since);
}

function readNotices(): readonly Notice[] {
  if (cache) return cache;
  const since = Date.now() - NOTICE_RETENTION_MS;
  const list = load<Notice>(NOTICES_KEY).filter((n) => n && typeof n.id === "number" && n.createdAt > since);
  cache = list.length ? list.sort((a, b) => b.createdAt - a.createdAt) : EMPTY;
  return cache;
}

function writeNotices(next: Notice[]) {
  save(NOTICES_KEY, next);
  cache = null;
  listeners.forEach((l) => l());
}

/** Remember an order placed on this device, so its notices can reach it. */
export function trackOrder(requestId: string) {
  const list = [{ requestId, at: Date.now() }, ...trackedOrders().filter((o) => o.requestId !== requestId)].slice(0, 50);
  save(ORDERS_KEY, list);
  window.dispatchEvent(new Event("firdavs:order-placed"));
}

/** Fetches new notices for this device's orders and keeps the read/unread state of known ones. */
export async function syncNotices(): Promise<void> {
  const orders = trackedOrders();
  save(ORDERS_KEY, orders); // drop ids older than 10 days
  const known = readNotices();
  if (orders.length === 0) {
    if (known.length) writeNotices([...known]); // drops expired notices too
    return;
  }
  try {
    const response = await fetch("/api/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestIds: orders.map((o) => o.requestId) }),
    });
    if (!response.ok) return;
    const { notifications } = (await response.json()) as { notifications: Omit<Notice, "read">[] };
    const read = new Map(known.map((n) => [n.id, n.read]));
    const fresh = notifications.filter((n) => !read.has(n.id));
    if (fresh.length === 0) return;
    writeNotices([...known, ...fresh.map((n) => ({ ...n, read: false }))]);
  } catch {
    // offline: try again later
  }
}

export function markAllRead() {
  const list = readNotices();
  if (list.some((n) => !n.read)) writeNotices(list.map((n) => ({ ...n, read: true })));
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  const onStorage = (e: StorageEvent) => {
    if (e.key === NOTICES_KEY || e.key === null) {
      cache = null; // changed in another tab
      onChange();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function useNotices() {
  const notices = useSyncExternalStore(subscribe, readNotices, () => EMPTY);
  return { notices, unread: notices.filter((n) => !n.read).length };
}

/** Age (ms) of the newest order from the last 3 hours that hasn't been accepted, or null. */
function waitingAge(): number | null {
  const now = Date.now();
  const accepted = new Set(readNotices().map((n) => n.requestId));
  const open = trackedOrders().filter((o) => o.at > now - WATCH_MS && !accepted.has(o.requestId));
  return open.length ? now - Math.max(...open.map((o) => o.at)) : null;
}

/**
 * Keeps notices up to date while the menu is open: on start, when the app comes
 * back to the foreground, right after an order, and every few seconds while an
 * order is waiting to be accepted.
 */
export function useNoticeSync() {
  useEffect(() => {
    void syncNotices();
    let ticks = 0;
    const tick = () => {
      ticks += 1;
      const age = waitingAge();
      if (document.visibilityState !== "visible" || age === null) return;
      if (age < FAST_MS || ticks % 6 === 0) void syncNotices();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void syncNotices();
    };
    const timer = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("firdavs:order-placed", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("firdavs:order-placed", tick);
    };
  }, []);
}
