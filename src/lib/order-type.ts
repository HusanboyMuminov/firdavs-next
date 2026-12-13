import { restaurant } from "@/data/restaurant";

/**
 * Dine-in or takeaway: tables 1–12 are in the dining room, tables 13–14 are
 * for takeaway only. The type follows from the table number, so past orders
 * show the right type without any stored field.
 */
export type OrderType = "dine_in" | "takeaway";

export const isOrderType = (value: unknown): value is OrderType => value === "dine_in" || value === "takeaway";

export function orderTypeOf(table: string | number): OrderType {
  return Number(table) > restaurant.dineInTables ? "takeaway" : "dine_in";
}

/** The table numbers of one type, e.g. takeaway → ["13", "14"]. */
export function tablesOf(type: OrderType): string[] {
  const all = Array.from({ length: restaurant.tables }, (_, i) => String(i + 1));
  return all.filter((n) => orderTypeOf(n) === type);
}
