import "server-only";
import { cloudResized } from "@/lib/media-url";
import { CloudError, cloudAssetOf, cloudConfig, cloudFetchText, cloudList, cloudPutText, cloudTextHead } from "./cloudinary";
import { getDb } from "./db";

/**
 * The menu's and gallery's records — the admin's dish edits (with each dish's photo), the gallery's
 * uploads, and the built-in photos taken off the gallery — kept in Cloudinary as well as in SQLite.
 *
 * Why: on Render without a persistent disk the database file starts over on every deploy or restart.
 * The photos stayed in Cloudinary, but the database rows pointing to them were lost, so dishes went
 * back to their old photos. Now every change is also saved to one small JSON file in this site's
 * Cloudinary folder, and a server that starts with these tables empty fills them from it before it
 * takes any request (src/instrumentation.ts).
 *
 * Never an older copy over a newer one: before each save the copy's version in Cloudinary is checked;
 * if another server wrote it meanwhile (the old and the new one overlap during a deploy), its rows are
 * taken in first. Rows are only ever added from the copy, never replaced or deleted.
 *
 * Once (the first time a copy without the "recovered" mark is read): gallery photos/videos in this
 * site's Cloudinary folder that no gallery record lists — records lost before these copies existed —
 * are put back (same files, nothing uploaded or deleted). Dish photos can't be: nothing recorded which
 * dish had which photo; they're only counted in the log.
 *
 * Only on Render (or MEDIA_RECORDS_SYNC=1; "0" turns it off), so a computer using the same Cloudinary
 * account for development never writes its own data over the live site's.
 */

const TABLES = ["menu_items", "gallery_media", "gallery_hidden"] as const;
const RETRY_MS = 30_000;
type Cfg = NonNullable<ReturnType<typeof cloudConfig>>;
type Saved = { v: 1; recovered?: number; tables: Record<string, unknown> };

type State = {
  /** Restored (or nothing to restore): saving may start. Until then nothing is written over the copy. */
  ready: boolean;
  /** The tables were empty when this server started. */
  fresh: boolean | null;
  restoring: Promise<void> | null;
  /** The JSON last saved (or restored), and the copy's version in Cloudinary then. */
  saved: string | null;
  version: number | null;
  /** The one-time recovery from the Cloudinary folder is done. */
  recovered: boolean;
  chain: Promise<boolean>;
  retrying: boolean;
};
// Shared by every bundle that loads this module (instrumentation and routes).
const g = globalThis as typeof globalThis & { __firdavsMediaRecords?: State };
const state = (g.__firdavsMediaRecords ??= { ready: false, fresh: null, restoring: null, saved: null, version: null, recovered: false, chain: Promise.resolve(true), retrying: false });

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
  return JSON.stringify({ v: 1, recovered: state.recovered ? 1 : 0, tables });
}

function parse(text: string): Saved {
  const data = JSON.parse(text) as Partial<Saved>;
  if (data?.v !== 1 || !data.tables || typeof data.tables !== "object") throw new Error("unknown records format");
  return data as Saved;
}

/** Adds the saved rows that aren't there (rows already there win). Returns how many were added. */
function fill(saved: Saved): number {
  const db = getDb();
  let added = 0;
  db.transaction(() => {
    for (const table of TABLES) {
      const rows = saved.tables[table];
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

const MIME: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" };

/** The one-time recovery (see above). False if Cloudinary couldn't be asked — tried again at the next start. */
async function recoverGallery(cfg: Cfg): Promise<boolean> {
  try {
    const db = getDb();
    const prefix = `${cfg.folder}/gallery/`;
    const listed = new Set((db.prepare("SELECT file FROM gallery_media").all() as { file: string }[]).map((r) => cloudAssetOf(cfg, r.file)?.publicId));
    const insert = db.prepare(
      "INSERT OR IGNORE INTO gallery_media (id, kind, file, thumb, mime, size, width, height, caption, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?)",
    );
    let added = 0;
    for (const type of ["image", "video"] as const) {
      for (const f of await cloudList(cfg, type, prefix)) {
        const id = f.publicId.slice(prefix.length);
        const mime = MIME[f.format.toLowerCase()];
        if (!/^[A-Za-z0-9_-]{8,32}$/.test(id) || listed.has(f.publicId) || !mime || cloudAssetOf(cfg, f.url)?.publicId !== f.publicId) continue;
        const thumb = type === "image" ? cloudResized(f.url, 640, 78) : null;
        added += insert.run(id, type === "video" ? "video" : "photo", f.url, thumb, mime, f.bytes, f.width, f.height, f.createdAt).changes;
      }
    }
    const linked = new Set((db.prepare("SELECT photo FROM menu_items WHERE photo IS NOT NULL").all() as { photo: string }[]).map((r) => cloudAssetOf(cfg, r.photo)?.publicId));
    const loose = (await cloudList(cfg, "image", `${cfg.folder}/menu/`)).filter((f) => !linked.has(f.publicId)).length;
    console.info(
      `[media] recovery: ${added} gallery item(s) put back from Cloudinary` +
        (loose ? `; ${loose} dish photo(s) in Cloudinary aren't linked to any dish (which dish isn't recorded anywhere) — kept, not deleted` : ""),
    );
    return true;
  } catch (error) {
    console.error("[media] recovery from Cloudinary failed (tried again at the next start):", reason(error));
    return false;
  }
}

/**
 * At server start (before requests): the saved records are added to the database (all of them when it
 * starts empty). If Cloudinary can't be reached it's tried again every 30 s; until then nothing is saved.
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
    const head = await cloudTextHead(cfg, recordsId(cfg));
    const text = head ? await cloudFetchText(head.url) : null;
    let saved: Saved | null = null;
    try {
      saved = text === null ? null : parse(text);
    } catch (error) {
      console.error("[media] the saved menu/gallery records couldn't be read:", reason(error));
    }
    const added = saved ? fill(saved) : 0;
    state.version = head?.version ?? null;
    state.recovered = saved?.recovered === 1;
    if (saved && state.fresh) state.saved = text; // unchanged since: no need to upload it again
    console.info(text === null ? "[media] no saved menu/gallery records yet" : `[media] restored ${added} menu/gallery record(s) from Cloudinary`);
  } catch (error) {
    console.error(`[media] couldn't read the saved menu/gallery records (trying again in ${RETRY_MS / 1000} s):`, reason(error));
    setTimeout(() => void restoreMediaRecords(), RETRY_MS).unref?.();
    return;
  }
  if (!state.recovered) state.recovered = await recoverGallery(cfg);
  state.ready = true;
  void saveMediaRecords(); // keep the copy in step with this database
}

/**
 * Saves the records to Cloudinary now, after any save already on its way. True when the copy matches
 * the database (or there's nothing to keep in step) — callers delete a replaced file only then, so a
 * restored record never points to a deleted file.
 */
export function saveMediaRecords(): Promise<boolean> {
  const cfg = syncConfig();
  if (!cfg) return Promise.resolve(true);
  if (!state.ready) return Promise.resolve(false);
  state.chain = state.chain.then(() => upload(cfg));
  return state.chain;
}

async function upload(cfg: Cfg): Promise<boolean> {
  try {
    const id = recordsId(cfg);
    const head = await cloudTextHead(cfg, id);
    if (head && head.version !== state.version) {
      // Written meanwhile by another server: take in its rows first — never an older copy over a newer one.
      try {
        const added = fill(parse(await cloudFetchText(head.url)));
        if (added) console.info(`[media] took in ${added} record(s) saved by another server`);
      } catch (error) {
        if (error instanceof CloudError) throw error; // couldn't download: try again later
        console.error("[media] the saved menu/gallery records couldn't be read (they're replaced):", reason(error));
      }
      state.version = head.version;
      state.saved = null;
    }
    const json = snapshot();
    if (json === state.saved) return true;
    state.version = await cloudPutText(cfg, id, json);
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
