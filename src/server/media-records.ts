import "server-only";
import { cloudConfig, cloudGetText, cloudPutText } from "./cloudinary";
import { getDb } from "./db";

/**
 * The menu's and gallery's records — the admin's dish edits (with each dish's photo), the gallery's
 * uploads, and the built-in photos taken off the gallery — kept in Cloudinary as well as in SQLite.
 *
 * Why: on Render without a persistent disk the database file starts over on every deploy or restart.
 * The photos stayed in Cloudinary, but the database rows pointing to them were lost, so dishes went
 * back to their old photos. Now every change is also saved to one small JSON file in this site's
 * Cloudinary folder, and a server that starts with these tables empty fills them from it before it
 * takes any request (src/instrumentation.ts). A database that survived is never overwritten: it only
 * keeps the copy up to date.
 *
 * Only on Render (or MEDIA_RECORDS_SYNC=1; "0" turns it off), so a computer using the same Cloudinary
 * account for development never writes its own data over the live site's.
 */

const TABLES = ["menu_items", "gallery_media", "gallery_hidden"] as const;
const RETRY_MS = 30_000;
type Cfg = NonNullable<ReturnType<typeof cloudConfig>>;

type State = {
  /** Restored (or nothing to restore): saving may start. Until then nothing is written over the copy. */
  ready: boolean;
  /** The tables were empty when this server started. */
  fresh: boolean | null;
  restoring: Promise<void> | null;
  pending: boolean;
  saved: string | null;
  chain: Promise<boolean>;
  retrying: boolean;
};
// Shared by every bundle that loads this module (instrumentation and routes).
const g = globalThis as typeof globalThis & { __firdavsMediaRecords?: State };
const state = (g.__firdavsMediaRecords ??= { ready: false, fresh: null, restoring: null, pending: false, saved: null, chain: Promise.resolve(true), retrying: false });

function syncConfig(): Cfg | null {
  const flag = process.env.MEDIA_RECORDS_SYNC?.trim();
  if (flag === "0" || (flag !== "1" && !process.env.RENDER)) return null;
  return cloudConfig();
}

const recordsId = (cfg: Cfg) => `${cfg.folder}/records/media-records.json`;
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200);

function snapshot(): string {
  const db = getDb();
  const tables = Object.fromEntries(TABLES.map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));
  return JSON.stringify({ v: 1, tables });
}

/** Puts the saved rows back (rows already there win). Returns how many were added. */
function fill(text: string): number {
  const data = JSON.parse(text) as { v?: unknown; tables?: Record<string, unknown> };
  if (data?.v !== 1 || !data.tables || typeof data.tables !== "object") throw new Error("unknown records format");
  const db = getDb();
  let added = 0;
  db.transaction(() => {
    for (const table of TABLES) {
      const rows = data.tables?.[table];
      if (!Array.isArray(rows)) continue;
      const columns = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
      for (const row of rows as Record<string, unknown>[]) {
        if (!row || typeof row !== "object") continue;
        const keys = Object.keys(row).filter((k) => columns.has(k) && (row[k] === null || ["string", "number"].includes(typeof row[k])));
        if (keys.length === 0) continue;
        try {
          added += db.prepare(`INSERT OR IGNORE INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => row[k])).changes;
        } catch (error) {
          console.error(`[media] skipped a saved ${table} row:`, reason(error));
        }
      }
    }
  })();
  return added;
}

/**
 * At server start (before requests): a database that starts empty gets the saved records back.
 * If Cloudinary can't be reached it's tried again every 30 s; until then nothing is saved over them.
 */
export function restoreMediaRecords(): Promise<void> {
  state.restoring ??= restore().finally(() => (state.restoring = null));
  return state.restoring;
}

async function restore(): Promise<void> {
  const cfg = syncConfig();
  if (!cfg || state.ready) {
    state.ready = true;
    return;
  }
  try {
    const db = getDb();
    state.fresh ??= TABLES.every((t) => !db.prepare(`SELECT 1 FROM ${t} LIMIT 1`).get());
    if (state.fresh) {
      const text = await cloudGetText(cfg, recordsId(cfg));
      let added = 0;
      try {
        added = text === null ? 0 : fill(text);
        if (text !== null) state.saved = text; // unchanged since: no need to upload it again
      } catch (error) {
        console.error("[media] the saved menu/gallery records couldn't be read:", reason(error));
      }
      console.info(text === null ? "[media] no saved menu/gallery records yet" : `[media] restored ${added} menu/gallery record(s) from Cloudinary`);
    }
    state.ready = true;
  } catch (error) {
    console.error(`[media] couldn't read the saved menu/gallery records (trying again in ${RETRY_MS / 1000} s):`, reason(error));
    setTimeout(() => void restoreMediaRecords(), RETRY_MS).unref?.();
    return;
  }
  // Keep the copy in step with this database (a survived one, or what was just restored plus any change since).
  state.pending = false;
  void saveMediaRecords();
}

/**
 * Saves the records to Cloudinary now, after any save already on its way. True when the copy matches
 * the database (or there's nothing to keep in step) — callers delete a replaced file only then, so a
 * restored record never points to a deleted file.
 */
export function saveMediaRecords(): Promise<boolean> {
  const cfg = syncConfig();
  if (!cfg) return Promise.resolve(true);
  if (!state.ready) {
    state.pending = true;
    return Promise.resolve(false);
  }
  state.chain = state.chain.then(() => upload(cfg));
  return state.chain;
}

async function upload(cfg: Cfg): Promise<boolean> {
  try {
    const json = snapshot();
    if (json === state.saved) return true;
    await cloudPutText(cfg, recordsId(cfg), json);
    state.saved = json;
    return true;
  } catch (error) {
    console.error(`[media] couldn't save the menu/gallery records to Cloudinary (trying again in ${RETRY_MS / 1000} s):`, reason(error));
    if (!state.retrying) {
      state.retrying = true;
      setTimeout(() => {
        state.retrying = false;
        void saveMediaRecords();
      }, RETRY_MS).unref?.();
    }
    return false;
  }
}
