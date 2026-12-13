import "server-only";
import { restaurant } from "@/data/restaurant";
import { formatPrice, priceLabel, unitPrice } from "@/lib/format";
import { CANCEL_WINDOW_MS, cancelState } from "@/lib/order-cancel";
import { orderTypeOf } from "@/lib/order-type";
import { getDb, kstDay } from "./db";
import { liveDish } from "./menu-admin";
import { kitchenNumber, sendSms, smsProvider } from "./sms";
import { returnStock, takeStock } from "./stock";
import { sendTelegram, telegramReady } from "./telegram";

/**
 * Table orders: stored first, then sent to the kitchen — by SMS or through the
 * restaurant's Telegram bot, whichever the guest chose. Prices are always taken
 * from the menu on the server, never from the browser.
 */

export type OrderLine = { id: string; name: string; qty: number; unit: number | null; label: string | null };
export type OrderChannel = "sms" | "telegram";
/** Delivery status of the chosen channel (the name predates the Telegram option). */
export type SmsStatus = "sent" | "failed" | "not_configured";
export type Order = {
  id: number;
  /** Number within the Korean calendar day (#1, #2, … from midnight KST); never changes. */
  number: number;
  table: string;
  lines: OrderLine[];
  total: number;
  /** Lines without a fixed price (staff adds them). */
  unpriced: number;
  lang: string;
  createdAt: number;
  channel: OrderChannel;
  smsStatus: SmsStatus | "pending" | "cancelled";
  /** Why the last send failed (admin only, e.g. "Telegram 400: Bad Request: chat not found"). */
  error: string | null;
  /** Phone the guest left, only while it's kept (2 hours). */
  phone: string | null;
  /** When an admin or the kitchen device accepted it (the guest is notified once). */
  acceptedAt: number | null;
};

export const MAX_LINES = 50;
export const MAX_QTY = 99;
/** How long a guest's phone number and order history are kept for them. */
export const GUEST_RETENTION_MS = 2 * 60 * 60_000;
/** Rolling window of the admin's per-table history and of guests' in-app notices. */
export const HISTORY_MS = 10 * 24 * 60 * 60_000;

/** "1" … "14" only (no 0, signs, decimals, letters or leading zeros). */
export function isTableNumber(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d?$/.test(value) && Number(value) <= restaurant.tables;
}

/** Optional phone: digits with an optional leading +, spaces/dashes allowed; 8–15 digits. */
export function parsePhone(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 24 || !/^\+?[\d\s()-]+$/.test(value.trim())) return undefined;
  const digits = value.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return undefined;
  return (value.trim().startsWith("+") ? "+" : "") + digits;
}

/** Validates [{ id, qty }] against the menu; null if anything is off. */
export function parseItems(value: unknown): OrderLine[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_LINES) return null;
  const lines: OrderLine[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const { id, qty } = (item ?? {}) as { id?: unknown; qty?: unknown };
    const dish = typeof id === "string" ? liveDish(id) : null; // with the admin's edits; off/deleted = not orderable
    if (!dish || seen.has(dish.id) || typeof qty !== "number" || !Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
      return null;
    }
    seen.add(dish.id);
    lines.push({ id: dish.id, name: dish.name.uz, qty, unit: unitPrice(dish), label: priceLabel(dish) });
  }
  return lines;
}

type Row = {
  id: number;
  day_seq: number;
  table_no: string;
  lines: string;
  total: number;
  unpriced: number;
  lang: string;
  created_at: number;
  channel: OrderChannel;
  sms_status: Order["smsStatus"];
  sms_error: string | null;
  phone: string | null;
  accepted_at: number | null;
};

const toOrder = (r: Row): Order => ({
  id: r.id,
  number: r.day_seq,
  table: r.table_no,
  lines: JSON.parse(r.lines) as OrderLine[],
  total: r.total,
  unpriced: r.unpriced,
  lang: r.lang,
  createdAt: r.created_at,
  channel: r.channel,
  smsStatus: r.sms_status,
  error: r.sms_error,
  phone: r.phone,
  acceptedAt: r.accepted_at,
});

// A contact row past its expiry is never read, even before the cleanup removes it.
const SELECT = `SELECT o.id, o.day_seq, o.table_no, o.lines, o.total, o.unpriced, o.lang, o.created_at, o.channel,
  o.sms_status, o.sms_error, c.phone, o.accepted_at
  FROM orders o LEFT JOIN order_contacts c ON c.order_id = o.id AND c.expires_at > unixepoch() * 1000`;

/** Deletes guests' phone numbers older than 2 hours (orders themselves are kept). */
export function purgeExpiredContacts(): void {
  getDb().prepare("DELETE FROM order_contacts WHERE expires_at <= ?").run(Date.now());
}

// Also on a timer, so numbers disappear on time even when nobody orders.
type Timers = typeof globalThis & { __firdavsContactPurge?: ReturnType<typeof setInterval> };
const timers = globalThis as Timers;
if (!timers.__firdavsContactPurge) {
  timers.__firdavsContactPurge = setInterval(() => {
    try {
      purgeExpiredContacts();
      purgeOldNotifications();
    } catch (error) {
      console.error("[orders] contact cleanup failed:", error);
    }
  }, 5 * 60_000);
  timers.__firdavsContactPurge.unref?.();
}

export function orderExists(requestId: string): boolean {
  return Boolean(getDb().prepare("SELECT 1 FROM orders WHERE request_id = ?").get(requestId));
}

/**
 * Stores the order once per request id; a repeated request returns the existing one.
 * The daily number is assigned inside one write transaction (and a unique index on
 * (day, day_seq)), so simultaneous orders can never share or skip a number.
 */
export function createOrder(input: {
  requestId: string;
  table: string;
  lines: OrderLine[];
  lang: string;
  channel: OrderChannel;
  phone?: string | null;
}) {
  const db = getDb();
  const total = input.lines.reduce((sum, l) => sum + (l.unit ?? 0) * l.qty, 0);
  const unpriced = input.lines.filter((l) => l.unit === null).length;
  const create = db.transaction(() => {
    const existing = db.prepare(`${SELECT} WHERE o.request_id = ?`).get(input.requestId) as Row | undefined;
    if (existing) return { order: toOrder(existing), duplicate: true };
    takeStock(db, input.lines); // throws OutOfStockError (and saves nothing) if a counted dish is short
    const now = Date.now();
    const day = kstDay(now);
    const info = db
      .prepare(
        `INSERT INTO orders (request_id, table_no, lines, total, unpriced, lang, created_at, channel, sms_status, day, day_seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, (SELECT COALESCE(MAX(day_seq), 0) + 1 FROM orders WHERE day = ?))`,
      )
      .run(input.requestId, input.table, JSON.stringify(input.lines), total, unpriced, input.lang, now, input.channel, day, day);
    const id = Number(info.lastInsertRowid);
    if (input.phone) {
      db.prepare("INSERT INTO order_contacts (order_id, phone, expires_at) VALUES (?, ?, ?)").run(id, input.phone, now + GUEST_RETENTION_MS);
    }
    return { order: toOrder(db.prepare(`${SELECT} WHERE o.id = ?`).get(id) as Row), duplicate: false };
  });
  return create.immediate();
}

const kst = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** The kitchen message (fixed format for the staff, Uzbek dish names). */
export function orderText(order: Order): string {
  const lines = order.lines.map((l, i) => {
    const price =
      l.unit !== null
        ? ` — ${formatPrice(l.unit)}${l.qty > 1 ? ` = ${formatPrice(l.unit * l.qty)}` : ""}`
        : l.label
          ? ` — ${l.label}`
          : " — price by staff";
    return `${i + 1}. ${l.name} × ${l.qty}${price}`;
  });
  const total =
    order.unpriced === 0
      ? formatPrice(order.total)
      : order.total > 0
        ? `${formatPrice(order.total)} + ${order.unpriced} item(s) priced by staff`
        : "to be confirmed by staff";
  return [
    "FIRDAVS RESTAURANT",
    `Order #${order.number} · Table ${order.table} · ${orderTypeOf(order.table) === "takeaway" ? "TAKEAWAY / Olib ketish" : "DINE-IN / Restoranda"}`,
    `${kst.format(new Date(order.createdAt))} (KST)`,
    ...(order.phone ? [`Tel: ${order.phone}`] : []),
    "",
    ...lines,
    "",
    `Total: ${total}`,
  ].join("\n");
}

function setSmsStatus(id: number, status: Order["smsStatus"], error: string | null) {
  getDb().prepare("UPDATE orders SET sms_status = ?, sms_error = ? WHERE id = ?").run(status, error, id);
}

/**
 * Sends the order to the kitchen (SMS or Telegram bot, as chosen) and records the result. An SMS
 * order without a server SMS provider is sent from the guest's own SMS app (opened with the text);
 * once saved it's accepted at once, like a delivered one. A failed delivery is never accepted.
 */
export async function deliverOrder(order: Order): Promise<SmsStatus> {
  const telegram = order.channel === "telegram";
  if (telegram ? !telegramReady() : !smsProvider()) {
    setSmsStatus(order.id, "not_configured", null);
    if (!telegram) acceptSafely(order.id);
    return "not_configured";
  }
  setSmsStatus(order.id, "pending", null); // while it's on its way the order can't be cancelled
  try {
    if (telegram) await sendTelegram(orderText(order));
    else await sendSms(kitchenNumber(), orderText(order));
    setSmsStatus(order.id, "sent", null);
    // The kitchen has it (Telegram/SMS accepted the message): tell the guest — once (see acceptOrder).
    acceptSafely(order.id);
    return "sent";
  } catch (error) {
    console.error(`[orders] ${telegram ? "Telegram" : "SMS"} for order #${order.id} failed:`, error);
    setSmsStatus(order.id, "failed", (error instanceof Error ? error.message : String(error)).slice(0, 300));
    return "failed";
  }
}

function acceptSafely(id: number) {
  try {
    acceptOrder(id);
  } catch (error) {
    console.error(`[orders] accepting order #${id} failed:`, error);
  }
}

/** The SMS that tells the kitchen an order is cancelled (fixed text for the staff). */
export const cancelText = (order: Order) => `BUYURTMA BEKOR QILINMOQDA! Order ID: #${order.number}. Mijoz buyurtmani bekor qilmoqchi.`;

/** How the kitchen was told: by the server ("sent", see `via`), or — "not_configured"/"failed" — the guest's own SMS app. */
export type KitchenNotice = "sent" | "failed" | "not_configured";

export type CancelResult =
  | { order: Order; changed: boolean; kitchen: KitchenNotice | null; text: string | null; via?: "telegram" | "sms" }
  | "not_found"
  | "not_cancellable"
  | "too_late";

/**
 * The one cancellation service for SMS and Telegram orders (only the guest's browser knows the request id).
 * An order the kitchen has can be cancelled within 3 minutes of being placed, then the kitchen is told once;
 * after that it's refused ("too_late") and nothing is sent. An order that never reached the kitchen (its
 * sending failed) can be cancelled any time and needs no SMS. One atomic update decides, so a double tap or
 * two devices can't cancel twice or send two SMS. The cancelled order stays on the admin list.
 */
export async function cancelOrder(requestId: string, now = Date.now()): Promise<CancelResult> {
  const db = getDb();
  const row = db.prepare(`${SELECT} WHERE o.request_id = ?`).get(requestId) as Row | undefined;
  if (!row) return "not_found";
  // Already cancelled (a second press or device): nothing is changed or sent again.
  if (row.sms_status === "cancelled") return { order: toOrder(row), changed: false, kitchen: null, text: null };
  const state = cancelState({ channel: row.channel, status: row.sms_status, createdAt: row.created_at }, now);
  if (state === "closed") return "not_cancellable"; // on its way to the kitchen right now
  if (state === "late") return "too_late";
  const delivered = state === "window";
  const cancel = db.transaction(() => {
    const { changes } = db
      .prepare("UPDATE orders SET sms_status = 'cancelled' WHERE id = ? AND sms_status = ? AND (? = 0 OR created_at >= ?)")
      .run(row.id, row.sms_status, delivered ? 1 : 0, now - CANCEL_WINDOW_MS);
    if (changes > 0) returnStock(db, JSON.parse(row.lines) as OrderLine[]); // the food isn't made
    return changes;
  });
  if (cancel.immediate() === 0) {
    const again = db.prepare(`${SELECT} WHERE o.id = ?`).get(row.id) as Row;
    if (again.sms_status === "cancelled") return { order: toOrder(again), changed: false, kitchen: null, text: null }; // the other press won
    return "not_cancellable";
  }
  const order = toOrder({ ...row, sms_status: "cancelled" });
  if (!delivered) return { order, changed: true, kitchen: null, text: null };
  const text = cancelText(order);
  // The kitchen hears it where it got the order: a Telegram order in the Telegram chat (if that fails,
  // by SMS); an SMS order by SMS. No server SMS: the guest's SMS app (the guest taps Send).
  if (row.channel === "telegram" && telegramReady()) {
    try {
      await sendTelegram(text);
      return { order, changed: true, kitchen: "sent", text, via: "telegram" };
    } catch (error) {
      console.error(`[orders] cancellation Telegram message for order #${order.id} failed:`, error);
    }
  }
  let kitchen: KitchenNotice = "not_configured";
  if (smsProvider()) {
    try {
      await sendSms(kitchenNumber(), text);
      return { order, changed: true, kitchen: "sent", text, via: "sms" };
    } catch (error) {
      console.error(`[orders] cancellation SMS for order #${order.id} failed:`, error);
      kitchen = "failed"; // the guest's SMS app sends it instead
    }
  }
  return { order, changed: true, kitchen, text };
}

/** Deletes guests' in-app notices older than 10 days (orders themselves are kept). */
export function purgeOldNotifications(): void {
  getDb().prepare("DELETE FROM order_notifications WHERE created_at <= ?").run(Date.now() - HISTORY_MS);
}

/**
 * Accepts an order (an admin, or the kitchen's signed-in device). The first
 * acceptance records the time and creates the guest's notice; any later one —
 * from another device or a double tap — changes nothing and notifies no one again.
 */
export function acceptOrder(id: number): { order: Order; changed: boolean } | "not_found" | "cancelled" | "not_delivered" {
  const db = getDb();
  const accept = db.transaction(() => {
    const row = db.prepare(`${SELECT} WHERE o.id = ?`).get(id) as Row | undefined;
    if (!row) return "not_found" as const;
    if (row.sms_status === "cancelled") return "cancelled" as const;
    // Never "accepted" while the kitchen message failed or is still on its way.
    if (row.sms_status === "failed" || row.sms_status === "pending") return "not_delivered" as const;
    if (row.accepted_at !== null) return { order: toOrder(row), changed: false };
    const now = Date.now();
    db.prepare("UPDATE orders SET accepted_at = ? WHERE id = ? AND accepted_at IS NULL").run(now, id);
    db.prepare("INSERT OR IGNORE INTO order_notifications (order_id, kind, created_at) VALUES (?, 'accepted', ?)").run(id, now);
    return { order: toOrder({ ...row, accepted_at: now }), changed: true };
  });
  return accept.immediate();
}

export type GuestNotification = {
  id: number;
  kind: "accepted";
  createdAt: number;
  number: number;
  table: string;
  /** The guest's own order id (their browser sent it), so it knows which order this is about. */
  requestId: string;
};

/** The in-app notices for a guest's own orders (by their request ids) from the last 10 days. */
export function guestNotifications(requestIds: string[]): GuestNotification[] {
  if (requestIds.length === 0) return [];
  purgeOldNotifications();
  const rows = getDb()
    .prepare(
      `SELECT n.id, n.kind, n.created_at, o.day_seq, o.table_no, o.request_id FROM order_notifications n
       JOIN orders o ON o.id = n.order_id
       WHERE o.request_id IN (${requestIds.map(() => "?").join(",")}) AND n.created_at > ? ORDER BY n.id DESC`,
    )
    .all(...requestIds, Date.now() - HISTORY_MS) as {
    id: number;
    kind: "accepted";
    created_at: number;
    day_seq: number;
    table_no: string;
    request_id: string;
  }[];
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    createdAt: r.created_at,
    number: r.day_seq,
    table: r.table_no,
    requestId: r.request_id,
  }));
}

export type TableHistory = {
  table: string;
  entries: { id: number; number: number; createdAt: number; acceptedAt: number | null; items: { name: string; qty: number }[] }[];
};

/**
 * Each table's ordered food over the last 10 days, oldest first (cancelled orders
 * are left out — that food was never made). Older orders simply drop out of this
 * view; nothing is deleted.
 */
export function tableHistory(): TableHistory[] {
  const rows = getDb()
    .prepare(
      `SELECT id, day_seq, table_no, lines, created_at, accepted_at FROM orders
       WHERE created_at > ? AND sms_status != 'cancelled' ORDER BY created_at, id`,
    )
    .all(Date.now() - HISTORY_MS) as { id: number; day_seq: number; table_no: string; lines: string; created_at: number; accepted_at: number | null }[];
  const byTable = new Map<string, TableHistory>();
  for (const r of rows) {
    const entry = byTable.get(r.table_no) ?? { table: r.table_no, entries: [] };
    entry.entries.push({
      id: r.id,
      number: r.day_seq,
      createdAt: r.created_at,
      acceptedAt: r.accepted_at,
      items: (JSON.parse(r.lines) as OrderLine[]).map((l) => ({ name: l.name, qty: l.qty })),
    });
    byTable.set(r.table_no, entry);
  }
  return [...byTable.values()].sort((a, b) => Number(a.table) - Number(b.table));
}

/** How long guests can see their own order history (the orders themselves are kept). */
export const GUEST_HISTORY_MS = 2 * 24 * 60 * 60_000;

/** A guest's own recent orders (by their request ids), only within the 2-day window. */
export function guestOrders(requestIds: string[]) {
  if (requestIds.length === 0) return [];
  const since = Date.now() - GUEST_HISTORY_MS;
  const rows = getDb()
    .prepare(
      `SELECT request_id, day_seq, table_no, total, unpriced, created_at, channel, sms_status, lines, accepted_at FROM orders
       WHERE request_id IN (${requestIds.map(() => "?").join(",")}) AND created_at > ? ORDER BY id DESC`,
    )
    .all(...requestIds, since) as {
    request_id: string;
    day_seq: number;
    table_no: string;
    total: number;
    unpriced: number;
    created_at: number;
    channel: OrderChannel;
    sms_status: Order["smsStatus"];
    lines: string;
    accepted_at: number | null;
  }[];
  return rows.map((r) => ({
    requestId: r.request_id,
    number: r.day_seq,
    table: r.table_no,
    total: r.total,
    unpriced: r.unpriced,
    createdAt: r.created_at,
    channel: r.channel,
    status: r.sms_status,
    items: (JSON.parse(r.lines) as OrderLine[]).map((l) => ({ name: l.name, qty: l.qty })),
    acceptedAt: r.accepted_at,
  }));
}

/** Latest orders for the admin dashboard. */
export function listOrders(limit = 30): Order[] {
  purgeExpiredContacts();
  return (getDb().prepare(`${SELECT} ORDER BY o.id DESC LIMIT ?`).all(limit) as Row[]).map(toOrder);
}
