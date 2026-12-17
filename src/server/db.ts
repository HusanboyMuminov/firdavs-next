import "server-only";
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

/**
 * SQLite database (file path from DATABASE_PATH). Stores anonymous usage
 * analytics, admin devices, push subscriptions, guests' private messages,
 * table orders and the gallery list — no names or guest IP addresses. A phone
 * number a guest adds to an order is deleted automatically after 2 hours.
 * Needs a persistent disk (any Node.js host / Docker volume).
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS presence (
  sid        TEXT PRIMARY KEY,
  visitor    TEXT NOT NULL,
  last_seen  INTEGER NOT NULL,
  path       TEXT NOT NULL,
  lang       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS presence_last_seen ON presence(last_seen);

CREATE TABLE IF NOT EXISTS visits (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  visitor    TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  lang       TEXT NOT NULL,
  entry_path TEXT NOT NULL,
  pageviews  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS visits_visitor ON visits(visitor, last_seen);
CREATE INDEX IF NOT EXISTS visits_started ON visits(started_at);

CREATE TABLE IF NOT EXISTS pageviews (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  ts    INTEGER NOT NULL,
  path  TEXT NOT NULL,
  lang  TEXT NOT NULL,
  dish  TEXT
);
CREATE INDEX IF NOT EXISTS pageviews_ts ON pageviews(ts);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  lang       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Private guest ↔ admin messages. "thread" is the SHA-256 of a random key that
-- only the guest's browser holds; read_at = when the other side read it.
CREATE TABLE IF NOT EXISTS chat_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  thread     TEXT NOT NULL,
  sender     TEXT NOT NULL,
  body       TEXT NOT NULL,
  lang       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at    INTEGER
);
CREATE INDEX IF NOT EXISTS chat_messages_thread ON chat_messages(thread, id);
CREATE INDEX IF NOT EXISTS chat_messages_created ON chat_messages(created_at);

-- Table orders. request_id (one per Confirm) makes a repeated press return the same order.
CREATE TABLE IF NOT EXISTS orders (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL UNIQUE,
  table_no   TEXT NOT NULL,
  lines      TEXT NOT NULL,
  total      INTEGER NOT NULL,
  unpriced   INTEGER NOT NULL,
  lang       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  sms_status TEXT NOT NULL,  -- delivery status of the chosen channel (SMS or Telegram)
  sms_error  TEXT,
  channel    TEXT NOT NULL DEFAULT 'sms',  -- 'sms' | 'telegram' (the guest's choice)
  day        TEXT,     -- Korean calendar day (YYYY-MM-DD) …
  day_seq    INTEGER   -- … and the order's number within that day (shown as #N, never changes)
);
CREATE INDEX IF NOT EXISTS orders_created ON orders(created_at);

-- Phone number a guest left with an order: kept 2 hours, then deleted (the order itself stays).
CREATE TABLE IF NOT EXISTS order_contacts (
  order_id   INTEGER PRIMARY KEY,
  phone      TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS order_contacts_expires ON order_contacts(expires_at);

-- Restaurant Wi-Fi networks allowed to order, added by an admin from inside the restaurant
-- (an IPv4 address, or an IPv6 /64 — phones on IPv6 Wi-Fi don't use the router's IPv4).
CREATE TABLE IF NOT EXISTS allowed_networks (
  cidr       TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- Admin devices (at most 5). Each signs in with the password and gets its own token;
-- only the token's hash is stored.
CREATE TABLE IF NOT EXISTS admin_devices (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  label      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Photos and videos uploaded to the gallery by an admin (files live in MEDIA_DIR).
CREATE TABLE IF NOT EXISTS gallery_media (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,     -- 'photo' | 'video'
  file       TEXT NOT NULL,
  thumb      TEXT,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  width      INTEGER,
  height     INTEGER,
  caption    TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
-- Files the admin uploaded (Cloudinary URL or local file name), until the cleanup has looked at them:
-- one that no gallery item and no dish uses a day later (e.g. a dish photo whose form was never saved)
-- is deleted. Only files listed here are ever cleaned up — never older or unknown ones.
CREATE TABLE IF NOT EXISTS media_uploads (
  ref        TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
-- Built-in gallery photos an admin removed from the gallery.
CREATE TABLE IF NOT EXISTS gallery_hidden (
  item_id TEXT PRIMARY KEY
);

-- Food stock set by an admin. qty NULL = not counted (no limit); sold_out = marked SOLD OUT by hand.
-- Orders take from qty; a guest's cancelled order gives it back.
CREATE TABLE IF NOT EXISTS dish_stock (
  dish_id    TEXT PRIMARY KEY,
  qty        INTEGER,
  sold_out   INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- In-app notices for the guest who placed an order ("Your order has been accepted"); one per order
-- and kind, kept 10 days like the table order history.
CREATE TABLE IF NOT EXISTS order_notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id   INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (order_id, kind)
);
CREATE INDEX IF NOT EXISTS order_notifications_created ON order_notifications(created_at);

-- Menu changes from the admin dashboard: for a menu.ts dish only edited fields (NULL = as in the code),
-- for a dish an admin added (custom = 1) everything. Orders keep their own copy of names and prices.
CREATE TABLE IF NOT EXISTS menu_items (
  id          TEXT PRIMARY KEY,
  custom      INTEGER NOT NULL DEFAULT 0,
  category    TEXT,
  name        TEXT,              -- JSON { uz, ko, ru, en }
  description TEXT,              -- JSON
  ingredients TEXT,              -- JSON (8 languages); NULL = the menu.ts text
  price       INTEGER,
  price_set   INTEGER NOT NULL DEFAULT 0,  -- 1 = price edited (it may be NULL: priced by staff)
  photo       TEXT,              -- uploaded photo file (MEDIA_DIR)
  photo_w     INTEGER,
  photo_h     INTEGER,
  active      INTEGER NOT NULL DEFAULT 1,
  deleted     INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL
);

-- The admin's devices that get alerts (new guests, orders, messages).
CREATE TABLE IF NOT EXISTS admin_push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  lang       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- A guest's push subscription linked to their chat thread (reply alerts).
CREATE TABLE IF NOT EXISTS chat_push (
  thread   TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  PRIMARY KEY (thread, endpoint)
);
`;

type GlobalWithDb = typeof globalThis & { __firdavsDb?: Database.Database };

// Re-applied once per module load, so tables added in an update also appear on
// a connection reused across dev hot reloads (every statement is IF NOT EXISTS).
let schemaApplied = false;

const kstDayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
/** Korean calendar day of a timestamp, "YYYY-MM-DD" (order numbers restart every day). */
export const kstDay = (ms: number) => kstDayFormat.format(ms);

/** Columns added after a table was first created (CREATE TABLE IF NOT EXISTS won't add them). */
function migrate(db: Database.Database) {
  const columns = db.prepare("PRAGMA table_info(orders)").all() as { name: string }[];
  if (!columns.some((c) => c.name === "channel")) {
    db.exec("ALTER TABLE orders ADD COLUMN channel TEXT NOT NULL DEFAULT 'sms'");
  }
  if (!columns.some((c) => c.name === "day")) {
    db.exec("ALTER TABLE orders ADD COLUMN day TEXT; ALTER TABLE orders ADD COLUMN day_seq INTEGER;");
  }
  // When an admin (or the kitchen's signed-in device) accepted the order; set once.
  if (!columns.some((c) => c.name === "accepted_at")) {
    db.exec("ALTER TABLE orders ADD COLUMN accepted_at INTEGER");
  }
  // Ingredients an admin entered for a dish (added later; existing rows keep NULL = built-in text).
  const menuColumns = db.prepare("PRAGMA table_info(menu_items)").all() as { name: string }[];
  if (!menuColumns.some((c) => c.name === "ingredients")) {
    db.exec("ALTER TABLE menu_items ADD COLUMN ingredients TEXT");
  }
  // Older orders get their daily number once (oldest first); numbers are never reassigned.
  const missing = db.prepare("SELECT id, created_at FROM orders WHERE day IS NULL ORDER BY id").all() as {
    id: number;
    created_at: number;
  }[];
  if (missing.length > 0) {
    const next = db.prepare("SELECT COALESCE(MAX(day_seq), 0) + 1 AS n FROM orders WHERE day = ?");
    const set = db.prepare("UPDATE orders SET day = ?, day_seq = ? WHERE id = ?");
    db.transaction(() => {
      for (const row of missing) {
        const day = kstDay(row.created_at);
        set.run(day, (next.get(day) as { n: number }).n, row.id);
      }
    })();
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS orders_day_seq ON orders(day, day_seq)");
}

export function getDb(): Database.Database {
  const g = globalThis as GlobalWithDb;
  if (g.__firdavsDb) {
    if (!schemaApplied) {
      g.__firdavsDb.exec(SCHEMA);
      migrate(g.__firdavsDb);
      schemaApplied = true;
    }
    return g.__firdavsDb;
  }

  // A runtime location (env-configured), not a source file: keep it out of build tracing.
  const file = path.resolve(/*turbopackIgnore: true*/ process.env.DATABASE_PATH || ".data/firdavs.sqlite");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 3000");
  db.exec(SCHEMA);
  migrate(db);
  schemaApplied = true;

  g.__firdavsDb = db; // reuse across hot reloads / requests
  return db;
}
