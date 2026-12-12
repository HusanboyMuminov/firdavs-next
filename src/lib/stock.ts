import { useSyncExternalStore } from "react";

/**
 * Food stock for guests (GET /api/stock): only dishes an admin counts or marked
 * SOLD OUT are listed — every other dish has no limit, exactly as before. Kept
 * fresh while the menu is open and visible, and right after an order.
 */

export type StockEntry = { qty: number | null; soldOut: boolean };
export type StockMap = Readonly<Record<string, StockEntry>>;

/** Guests see how many are left once it's this few. */
export const SHOW_LEFT_AT = 4;
const REFRESH_MS = 30_000;
const EMPTY: StockMap = {};

let current: StockMap = EMPTY;
let currentJson = "{}";
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

export async function refreshStock(): Promise<void> {
  try {
    const response = await fetch("/api/stock", { cache: "no-store" });
    if (!response.ok) return;
    const stock = ((await response.json()) as { stock?: Record<string, StockEntry> }).stock ?? {};
    const json = JSON.stringify(stock);
    if (json === currentJson) return; // unchanged: don't re-render every card
    current = stock;
    currentJson = json;
    listeners.forEach((l) => l());
  } catch {
    // offline: keep what we have (the server checks stock again on every order)
  }
}

const onVisible = () => {
  if (document.visibilityState === "visible") void refreshStock();
};

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  if (listeners.size === 1) {
    void refreshStock();
    timer = setInterval(onVisible, REFRESH_MS);
    document.addEventListener("visibilitychange", onVisible);
  }
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0) {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    }
  };
}

/** Everything counted or sold out (empty during SSR/hydration). */
export function useStock(): StockMap {
  return useSyncExternalStore(subscribe, () => current, () => EMPTY);
}

/** How many can still be ordered: null = no limit, 0 = SOLD OUT. */
export function availableOf(stock: StockMap, dishId: string): number | null {
  const entry = stock[dishId];
  if (!entry) return null;
  return entry.soldOut ? 0 : entry.qty;
}
