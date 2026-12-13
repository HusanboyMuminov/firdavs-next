import "server-only";
import webpush from "web-push";
import { locales, type Locale } from "@/i18n/config";
import { getDb } from "./db";

/** Only real browser push services may be used as endpoints (prevents SSRF). */
const PUSH_HOSTS = [
  /(^|\.)fcm\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/,
];
const B64URL = /^[A-Za-z0-9_-]+$/;

function vapid() {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || process.env.SITE_URL;
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}

export function vapidPublicKey(): string | null {
  return vapid()?.publicKey ?? null;
}

export type PushSubscriptionInput = { endpoint: string; keys: { p256dh: string; auth: string } };

/** Validates a browser PushSubscription.toJSON() payload. */
export function parseSubscription(value: unknown): PushSubscriptionInput | null {
  if (!value || typeof value !== "object") return null;
  const { endpoint, keys } = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof endpoint !== "string" || endpoint.length > 1024) return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !PUSH_HOSTS.some((re) => re.test(url.hostname))) return null;
  const p256dh = keys?.p256dh;
  const auth = keys?.auth;
  if (typeof p256dh !== "string" || !B64URL.test(p256dh) || p256dh.length < 80 || p256dh.length > 100) return null;
  if (typeof auth !== "string" || !B64URL.test(auth) || auth.length < 16 || auth.length > 32) return null;
  return { endpoint, keys: { p256dh, auth } };
}

export function saveSubscription(sub: PushSubscriptionInput, lang: Locale): void {
  getDb()
    .prepare(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, lang, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, lang = excluded.lang`,
    )
    .run(sub.endpoint, sub.keys.p256dh, sub.keys.auth, lang, Date.now());
}

export function removeSubscription(endpoint: string): void {
  const db = getDb();
  db.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?`).run(endpoint);
  db.prepare(`DELETE FROM chat_push WHERE endpoint = ?`).run(endpoint);
}

/* ── Admin devices (alerts about new guests, orders and messages) ───────── */

export function saveAdminSubscription(sub: PushSubscriptionInput, lang: Locale): void {
  getDb()
    .prepare(
      `INSERT INTO admin_push_subscriptions (endpoint, p256dh, auth, lang, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, lang = excluded.lang`,
    )
    .run(sub.endpoint, sub.keys.p256dh, sub.keys.auth, lang, Date.now());
}

export function removeAdminSubscription(endpoint: string): void {
  getDb().prepare(`DELETE FROM admin_push_subscriptions WHERE endpoint = ?`).run(endpoint);
}

export function adminSubscriberCount(): number {
  return (getDb().prepare(`SELECT COUNT(*) AS n FROM admin_push_subscriptions`).get() as { n: number }).n;
}

/* ── Chat: a guest's subscription linked to their conversation ──────────── */

/** Links an existing guest subscription to a chat thread; false if the endpoint isn't subscribed. */
export function linkChatSubscription(thread: string, endpoint: string): boolean {
  const db = getDb();
  if (!db.prepare(`SELECT 1 FROM push_subscriptions WHERE endpoint = ?`).get(endpoint)) return false;
  db.prepare(`INSERT OR IGNORE INTO chat_push (thread, endpoint) VALUES (?, ?)`).run(thread, endpoint);
  return true;
}

/* ── Sending ───────────────────────────────────────────────────────────── */

type Target = { endpoint: string; p256dh: string; auth: string };
export type PushPayload = { title: string; body: string; url: string; tag?: string; renotify?: boolean };

/**
 * Sends one payload per target (in batches). Subscriptions the push service
 * reports as gone (404/410) are removed with `forget`.
 */
export async function deliver(
  targets: { target: Target; payload: PushPayload }[],
  forget: (endpoint: string) => void,
  /** Gives up on a push service that doesn't answer (ms); none = wait as long as it takes. */
  timeout?: number,
) {
  const keys = vapid();
  if (!keys) throw new Error("Web Push is not configured");
  webpush.setVapidDetails(keys.subject, keys.publicKey, keys.privateKey);
  let sent = 0;
  let failed = 0;
  let removed = 0;
  for (let i = 0; i < targets.length; i += 25) {
    const batch = targets.slice(i, i + 25);
    const results = await Promise.allSettled(
      batch.map(({ target, payload }) =>
        webpush.sendNotification(
          { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
          JSON.stringify(payload),
          timeout ? { TTL: 24 * 60 * 60, timeout } : { TTL: 24 * 60 * 60 },
        ),
      ),
    );
    results.forEach((result, j) => {
      if (result.status === "fulfilled") {
        sent += 1;
        return;
      }
      failed += 1;
      const status = (result.reason as { statusCode?: number } | undefined)?.statusCode;
      if (status === 404 || status === 410) {
        forget(batch[j].target.endpoint); // the browser unsubscribed or the subscription expired
        removed += 1;
      }
    });
  }
  return { total: targets.length, sent, failed, removed };
}

export type PushMessage = { title: string; body: string; url: string; lang: Locale | null };

/** Sends to every guest who opted in (optionally one language). */
export async function sendToSubscribers(message: PushMessage) {
  const db = getDb();
  const rows = (
    message.lang
      ? db.prepare(`SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE lang = ?`).all(message.lang)
      : db.prepare(`SELECT endpoint, p256dh, auth FROM push_subscriptions`).all()
  ) as Target[];
  const payload = { title: message.title, body: message.body, url: message.url };
  return deliver(
    rows.map((target) => ({ target, payload })),
    removeSubscription,
  );
}

/* ── Admin broadcast: recipient groups, sent in small parts ─────────────── */

/** guests = everyone who turned notifications on; chat = guests who wrote to us; staff = admin devices. */
export const PUSH_GROUPS = ["guests", "chat", "staff"] as const;
export type PushGroup = (typeof PUSH_GROUPS)[number];
export const isPushGroup = (value: unknown): value is PushGroup =>
  typeof value === "string" && (PUSH_GROUPS as readonly string[]).includes(value);

const GROUP_SQL: Record<PushGroup, string> = {
  guests: `push_subscriptions s WHERE 1`,
  chat: `push_subscriptions s WHERE s.endpoint IN (SELECT endpoint FROM chat_push)`,
  staff: `admin_push_subscriptions s WHERE 1`,
};

/** How many devices each group has: in total ("all") and per language. */
export function pushAudience(): Record<PushGroup, Record<"all" | Locale, number>> {
  const db = getDb();
  const counts = {} as Record<PushGroup, Record<"all" | Locale, number>>;
  for (const group of PUSH_GROUPS) {
    const rows = db.prepare(`SELECT s.lang AS lang, COUNT(*) AS n FROM ${GROUP_SQL[group]} GROUP BY s.lang`).all() as {
      lang: string;
      n: number;
    }[];
    const byLang = Object.fromEntries([["all", 0], ...locales.map((l) => [l, 0])]) as Record<"all" | Locale, number>;
    for (const { lang, n } of rows) {
      byLang.all += n;
      if (lang in byLang && lang !== "all") byLang[lang as Locale] += n;
    }
    counts[group] = byLang;
  }
  return counts;
}

export type BroadcastPart = PushMessage & { group: PushGroup; after: number; limit: number };

/**
 * Sends to the next `limit` devices of a group, after row `after` (a push
 * service that doesn't answer within 10 s counts as failed). `next` is where
 * the following part starts, or null once everyone has been reached; `total`
 * is the size of the whole group right now.
 */
export async function sendBroadcastPart(part: BroadcastPart) {
  const db = getDb();
  const filter = `(@lang IS NULL OR s.lang = @lang)`;
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM ${GROUP_SQL[part.group]} AND ${filter}`).get({ lang: part.lang }) as { n: number }).n;
  const rows = db
    .prepare(
      `SELECT s.rowid AS id, s.endpoint, s.p256dh, s.auth FROM ${GROUP_SQL[part.group]} AND ${filter} AND s.rowid > @after
       ORDER BY s.rowid LIMIT @limit`,
    )
    .all({ lang: part.lang, after: part.after, limit: part.limit }) as (Target & { id: number })[];
  const payload = { title: part.title, body: part.body, url: part.url };
  const result = await deliver(
    rows.map(({ endpoint, p256dh, auth }) => ({ target: { endpoint, p256dh, auth }, payload })),
    part.group === "staff" ? removeAdminSubscription : removeSubscription,
    10_000,
  );
  return { ...result, total, next: rows.length === part.limit ? rows[rows.length - 1].id : null };
}

export const pushReady = (): boolean => vapid() !== null;
