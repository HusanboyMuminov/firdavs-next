import "server-only";
import type Database from "better-sqlite3";
import { getDb } from "./db";
import { isMenuDish } from "./menu-admin";

/**
 * Food stock, managed by an admin. A dish with no row (or qty NULL) is not
 * counted — exactly as before stock existed. With a quantity, every order takes
 * from it (in the same transaction that saves the order) and an order is refused
 * if there isn't enough; at 0 the dish is SOLD OUT. An admin can also mark a dish
 * SOLD OUT by hand, whatever its quantity.
 */

export type StockEntry = { qty: number | null; soldOut: boolean };
export const MAX_STOCK = 9999;

type Row = { dish_id: string; qty: number | null; sold_out: number; updated_at: number };

/** What guests need: only dishes that are counted or sold out. */
export function publicStock(): Record<string, StockEntry> {
  const rows = getDb().prepare("SELECT dish_id, qty, sold_out FROM dish_stock WHERE qty IS NOT NULL OR sold_out = 1").all() as Row[];
  const out: Record<string, StockEntry> = {};
  for (const r of rows) if (isMenuDish(r.dish_id)) out[r.dish_id] = { qty: r.qty, soldOut: r.sold_out === 1 };
  return out;
}

/** Sets a dish's quantity (null = don't count) and its SOLD OUT mark. */
export function setStock(dishId: string, qty: number | null, soldOut: boolean): StockEntry {
  const db = getDb();
  if (qty === null && !soldOut) db.prepare("DELETE FROM dish_stock WHERE dish_id = ?").run(dishId);
  else {
    db.prepare(
      `INSERT INTO dish_stock (dish_id, qty, sold_out, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(dish_id) DO UPDATE SET qty = excluded.qty, sold_out = excluded.sold_out, updated_at = excluded.updated_at`,
    ).run(dishId, qty, soldOut ? 1 : 0, Date.now());
  }
  return { qty, soldOut };
}

export class OutOfStockError extends Error {
  constructor(readonly items: { id: string; available: number }[]) {
    super("out_of_stock");
  }
}

/**
 * Takes the ordered quantities from stock. Call inside the transaction that
 * saves the order: if anything is short, nothing is taken and the order is not saved.
 */
export function takeStock(db: Database.Database, lines: { id: string; qty: number }[]): void {
  const get = db.prepare("SELECT qty, sold_out FROM dish_stock WHERE dish_id = ?");
  const short: { id: string; available: number }[] = [];
  for (const line of lines) {
    const row = get.get(line.id) as Pick<Row, "qty" | "sold_out"> | undefined;
    if (!row) continue;
    const available = row.sold_out === 1 ? 0 : row.qty;
    if (available !== null && available < line.qty) short.push({ id: line.id, available });
  }
  if (short.length > 0) throw new OutOfStockError(short);
  const take = db.prepare("UPDATE dish_stock SET qty = qty - ?, updated_at = ? WHERE dish_id = ? AND qty IS NOT NULL");
  const now = Date.now();
  for (const line of lines) take.run(line.qty, now, line.id);
}

/** Gives back what a cancelled order took (only for dishes that are still counted). */
export function returnStock(db: Database.Database, lines: { id: string; qty: number }[]): void {
  const give = db.prepare("UPDATE dish_stock SET qty = MIN(qty + ?, ?), updated_at = ? WHERE dish_id = ? AND qty IS NOT NULL");
  const now = Date.now();
  for (const line of lines) give.run(line.qty, MAX_STOCK, now, line.id);
}
