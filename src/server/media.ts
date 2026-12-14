import "server-only";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { finished } from "node:stream/promises";
import { cloudResized, isCloudUrl, mediaUrl } from "@/lib/media-url";
import { CloudError, cloudAssetOf, cloudConfig, cloudDestroy, cloudExists, cloudUpload, type CloudAsset, type ResourceType } from "./cloudinary";
import { getDb } from "./db";
import { saveMediaRecords } from "./media-records";

/**
 * The one media service of the site — gallery photos/videos and dish photos (admin only).
 *
 * Storage: Cloudinary (permanent: survives deploys, rebuilds and restarts) when CLOUDINARY_URL is
 * set. Without it, files go to MEDIA_DIR on this server — for development, or in production only
 * when MEDIA_DIR is set on purpose (a persistent disk). Otherwise uploads are refused rather than
 * written to a disk a deploy wipes. The database keeps each file's reference: a Cloudinary URL,
 * or a local file name (older uploads — copied to Cloudinary automatically once it's set up).
 *
 * Uploads are streamed to a temporary file (never held in memory) and checked by their actual
 * bytes, not just the declared type. Photos are resized once (1600 px; 640 px thumbnails),
 * videos are stored as is. A file is deleted only once nothing in the database points to it.
 */

// Files stream to disk, so size costs no memory. The video limit stays under the 100 MB a request
// may have on Render (Cloudflare in front of it refuses bigger ones) and Cloudinary's free plan.
export const MEDIA_LIMITS = { photo: 40 * 1024 * 1024, video: 95 * 1024 * 1024 } as const;

const TYPES: Record<string, { kind: "photo" | "video"; ext: string }> = {
  "image/jpeg": { kind: "photo", ext: "jpg" },
  "image/png": { kind: "photo", ext: "png" },
  "image/webp": { kind: "photo", ext: "webp" },
  "video/mp4": { kind: "video", ext: "mp4" },
  "video/quicktime": { kind: "video", ext: "mov" },
  "video/webm": { kind: "video", ext: "webm" },
};

export const FILE_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
};

/** A file on this server's disk (older uploads, development). */
const LOCAL_NAME = /^[A-Za-z0-9_-]{8,32}\.(jpg|mp4|mov|webm)$/;
const LOCAL_PHOTO = /^[A-Za-z0-9_-]{8,32}\.jpg$/;

export class UploadError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

export type MediaItem = {
  id: string;
  kind: "photo" | "video";
  src: string;
  thumb: string | null;
  width: number | null;
  height: number | null;
  caption: string;
  size: number;
  createdAt: number;
};

/** Absolute path of a media file — runtime data, not source, so it's kept out of build tracing. */
export function mediaPath(name: string): string {
  return path.join(/*turbopackIgnore: true*/ mediaDir(), name);
}

export function mediaDir(): string {
  const base =
    process.env.MEDIA_DIR ||
    path.join(path.dirname(path.resolve(/*turbopackIgnore: true*/ process.env.DATABASE_PATH || ".data/firdavs.sqlite")), "media");
  fs.mkdirSync(base, { recursive: true });
  return base;
}

/** Where new uploads go: Cloudinary, this server's disk, or nowhere (refused — see above). */
function storage(): "cloud" | "local" | null {
  if (cloudConfig()) return "cloud";
  return process.env.NODE_ENV !== "production" || process.env.MEDIA_DIR ? "local" : null;
}

/** Real file signatures, so a renamed file of another kind is refused. */
function looksLike(head: Buffer, mime: string): boolean {
  if (mime === "image/jpeg") return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  if (mime === "image/png") return head.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  if (mime === "image/webp") return head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP";
  if (mime === "video/mp4" || mime === "video/quicktime") return head.toString("latin1", 4, 8) === "ftyp";
  if (mime === "video/webm") return head.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  return false;
}

type Row = {
  id: string;
  kind: "photo" | "video";
  file: string;
  thumb: string | null;
  width: number | null;
  height: number | null;
  caption: string;
  size: number;
  created_at: number;
};

const toItem = (r: Row): MediaItem => ({
  id: r.id,
  kind: r.kind,
  src: mediaUrl(r.file),
  thumb: r.thumb ? mediaUrl(r.thumb) : null,
  width: r.width,
  height: r.height,
  caption: r.caption,
  size: r.size,
  createdAt: r.created_at,
});

const getRow = (id: string) => getDb().prepare("SELECT * FROM gallery_media WHERE id = ?").get(id) as Row | undefined;

export function listMedia(): MediaItem[] {
  void migrateLocalMedia();
  return (getDb().prepare("SELECT * FROM gallery_media ORDER BY created_at DESC").all() as Row[]).map(toItem);
}

export function hiddenBuiltIns(): string[] {
  return (getDb().prepare("SELECT item_id FROM gallery_hidden").all() as { item_id: string }[]).map((r) => r.item_id);
}

export function setBuiltInHidden(itemId: string, hidden: boolean): void {
  const db = getDb();
  if (hidden) db.prepare("INSERT OR IGNORE INTO gallery_hidden (item_id) VALUES (?)").run(itemId);
  else db.prepare("DELETE FROM gallery_hidden WHERE item_id = ?").run(itemId);
  void saveMediaRecords(); // kept in Cloudinary too (see media-records.ts)
}

/** Removes an uploaded item from the gallery, then its file (unless something else still uses it). */
export async function deleteMedia(id: string): Promise<boolean> {
  const row = getRow(id);
  if (!row) return false;
  getDb().prepare("DELETE FROM gallery_media WHERE id = ?").run(id);
  // The file goes once the saved records no longer list it (else it's kept).
  if (await saveMediaRecords()) await releaseMedia(row.file);
  return true;
}

export type StoredUpload = {
  id: string;
  kind: "photo" | "video";
  /** The reference kept in the database: a Cloudinary URL or a local file name. */
  file: string;
  thumb: string | null;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
};

/** Streams one upload to storage and adds it to the gallery. Throws UploadError for anything not allowed. */
export async function saveUpload(body: ReadableStream<Uint8Array>, mime: string, caption: string): Promise<MediaItem> {
  const u = await storeUpload(body, mime, "gallery");
  try {
    getDb()
      .prepare(
        "INSERT INTO gallery_media (id, kind, file, thumb, mime, size, width, height, caption, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(u.id, u.kind, u.file, u.thumb, u.mime, u.size, u.width, u.height, caption, Date.now());
  } catch (error) {
    await releaseMedia(u.file); // not saved: don't leave the file behind
    throw error;
  }
  await saveMediaRecords();
  return toItem(getRow(u.id)!);
}

/**
 * Replaces an uploaded item's file; its caption and place stay. The new file is stored and checked
 * first, then the database points to it, and only then is the old file deleted. If anything fails,
 * the item keeps its old file. null = no such item.
 */
export async function replaceMedia(id: string, body: ReadableStream<Uint8Array>, mime: string): Promise<MediaItem | null> {
  const old = getRow(id);
  if (!old) {
    await body.cancel().catch(() => {});
    return null;
  }
  const u = await storeUpload(body, mime, "gallery");
  const works = await verifyStored(u.file);
  if (works === false) {
    await releaseMedia(u.file);
    throw new UploadError(502, "storage_failed");
  }
  let changed = 0;
  try {
    changed = getDb()
      .prepare("UPDATE gallery_media SET kind = ?, file = ?, thumb = ?, mime = ?, size = ?, width = ?, height = ? WHERE id = ? AND file = ?")
      .run(u.kind, u.file, u.thumb, u.mime, u.size, u.width, u.height, id, old.file).changes;
  } finally {
    if (!changed) await releaseMedia(u.file); // deleted or replaced meanwhile, or not saved
  }
  if (!changed) return null;
  const saved = await saveMediaRecords();
  if (works && saved) await releaseMedia(old.file);
  else console.warn("[media] new file not confirmed (or records not saved) yet; the old one is kept:", old.file);
  return toItem(getRow(id)!);
}

/**
 * Streams one upload to storage (photos resized to 1600 px) without listing it anywhere — the
 * caller saves the reference. "menu" (dish photos) refuses videos. Every stored file is recorded
 * for the orphan cleanup (see cleanOrphans), so one that's never saved doesn't stay forever.
 */
export async function storeUpload(body: ReadableStream<Uint8Array>, mime: string, purpose: "gallery" | "menu"): Promise<StoredUpload> {
  const u = await storeFile(body, mime, purpose);
  try {
    getDb().prepare("INSERT OR IGNORE INTO media_uploads (ref, created_at) VALUES (?, ?)").run(u.file, Date.now());
  } catch (error) {
    console.error("[media] couldn't record the upload for cleanup:", error); // the upload itself is fine
  }
  return u;
}

async function storeFile(body: ReadableStream<Uint8Array>, mime: string, purpose: "gallery" | "menu"): Promise<StoredUpload> {
  const type = TYPES[mime];
  if (!type || (purpose === "menu" && type.kind !== "photo")) {
    await body.cancel().catch(() => {});
    throw new UploadError(415, "unsupported_type");
  }
  const store = storage();
  const limit = MEDIA_LIMITS[type.kind];
  const id = randomBytes(9).toString("base64url");
  // Cloud: only a temporary working copy here, deleted as soon as the file is stored.
  const tmp = store === "local" ? mediaPath(`${id}.upload`) : path.join(os.tmpdir(), `firdavs-${id}.upload`);
  let size = 0;
  let head = Buffer.alloc(0);
  let checked = false;
  // No storage: still read the request (within the limit) so the reply reaches the browser.
  let failure: UploadError | null = store ? null : new UploadError(503, "storage_not_configured");
  const reader = body.getReader();
  const out = store ? fs.createWriteStream(tmp) : null;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        failure = new UploadError(413, "too_large");
        await reader.cancel(); // over the limit: stop reading at once
        break;
      }
      if (failure) continue; // wrong type: read the rest (within the limit) so the reply reaches the client
      if (!checked) {
        head = Buffer.concat([head, Buffer.from(value)]).subarray(0, 16);
        if (head.length >= 12) {
          checked = true;
          if (!looksLike(head, mime)) {
            failure = new UploadError(415, "unsupported_type");
            continue;
          }
        }
      }
      if (out && !out.write(value)) await once(out, "drain");
    }
    if (!checked) failure ??= new UploadError(415, "unsupported_type");
  } catch {
    failure ??= new UploadError(400, "upload_failed");
  } finally {
    if (out) {
      out.end();
      await finished(out).catch(() => {});
    }
  }
  if (failure || !store) {
    fs.rmSync(tmp, { force: true });
    throw failure ?? new UploadError(503, "storage_not_configured");
  }

  if (type.kind === "video") {
    if (store === "local") {
      const file = `${id}.${type.ext}`;
      fs.renameSync(tmp, mediaPath(file));
      return { id, kind: "video", file, thumb: null, mime, size, width: null, height: null };
    }
    try {
      const asset = await toCloud(tmp, "video", purpose, id);
      return { id, kind: "video", file: asset.url, thumb: null, mime, size: asset.bytes, width: null, height: null };
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  const local = store === "local";
  const file = local ? `${id}.jpg` : `${tmp}.jpg`;
  const thumb = `${id}-t.jpg`;
  try {
    let big: { size: number; width: number; height: number };
    try {
      const sharp = (await import("sharp")).default;
      sharp.cache(false); // keep memory flat on small servers
      sharp.concurrency(1);
      const options = { limitInputPixels: 50_000_000, failOn: "error" as const };
      big = await sharp(tmp, options)
        .rotate()
        .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 82, mozjpeg: true })
        .toFile(local ? mediaPath(file) : file);
      if (local) {
        await sharp(tmp, options)
          .rotate()
          .resize({ width: 640, height: 640, fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 78, mozjpeg: true })
          .toFile(mediaPath(thumb));
      }
    } catch {
      if (local) for (const name of [file, thumb]) fs.rmSync(mediaPath(name), { force: true });
      throw new UploadError(415, "unreadable_image");
    }
    if (local) return { id, kind: "photo", file, thumb, mime: "image/jpeg", size: big.size, width: big.width, height: big.height };
    const asset = await toCloud(file, "image", purpose, id);
    return {
      id,
      kind: "photo",
      file: asset.url,
      thumb: cloudResized(asset.url, 640, 78), // the CDN makes the thumbnail
      mime: "image/jpeg",
      size: asset.bytes,
      width: asset.width ?? big.width,
      height: asset.height ?? big.height,
    };
  } finally {
    fs.rmSync(tmp, { force: true });
    if (!local) fs.rmSync(file, { force: true });
  }
}

/** Puts a file into Cloudinary (a photo is tried twice if the network or Cloudinary fails). */
async function toCloud(file: string, type: ResourceType, purpose: string, id: string): Promise<CloudAsset> {
  const cfg = cloudConfig()!;
  const publicId = `${cfg.folder}/${purpose}/${id}`;
  for (let attempt = 1; ; attempt++) {
    try {
      // Videos: answer within Cloudflare's 100-second limit instead of being cut off.
      return await cloudUpload(cfg, file, type, publicId, ["firdavs", purpose], type === "video" ? 85_000 : 30_000);
    } catch (error) {
      const status = error instanceof CloudError ? error.status : 0;
      console.error(`[media] Cloudinary upload failed (${type}, attempt ${attempt}):`, status, error instanceof Error ? error.message : error);
      const transient = status === 0 || status === 420 || status === 429 || status >= 500;
      if (type === "video" || attempt >= 2 || !transient) throw new UploadError(502, "storage_failed");
    }
  }
}

/** A dish-photo reference the dashboard may save: a local photo, or a photo stored in this site's Cloudinary folder. */
export function isPhotoRef(ref: string): boolean {
  if (LOCAL_PHOTO.test(ref)) return true;
  const cfg = cloudConfig();
  return Boolean(cfg && cloudAssetOf(cfg, ref)?.type === "image");
}

/** Whether a stored file is really there: true / false, or null when it couldn't be checked. */
export async function verifyStored(ref: string): Promise<boolean | null> {
  if (!isCloudUrl(ref)) return LOCAL_NAME.test(ref) && fs.existsSync(mediaPath(ref));
  const cfg = cloudConfig();
  const asset = cfg && cloudAssetOf(cfg, ref);
  return asset ? cloudExists(cfg, asset.type, asset.publicId) : false;
}

/** Still used by a gallery item or a dish? */
function isReferenced(ref: string): boolean {
  return Boolean(
    getDb().prepare("SELECT 1 FROM gallery_media WHERE file = ? OR thumb = ? UNION ALL SELECT 1 FROM menu_items WHERE photo = ? LIMIT 1").get(ref, ref, ref),
  );
}

/**
 * Deletes a stored file once no gallery item and no dish refers to it any more. Only files this site
 * uploaded are ever touched. Never throws — a file that can't be deleted just stays.
 */
export async function releaseMedia(ref: string | null | undefined): Promise<boolean> {
  if (!ref || isReferenced(ref)) return false;
  let gone = false;
  try {
    if (isCloudUrl(ref)) {
      const cfg = cloudConfig();
      const asset = cfg && cloudAssetOf(cfg, ref);
      if (asset) {
        gone = await cloudDestroy(cfg, asset.type, asset.publicId);
        if (!gone) console.warn("[media] Cloudinary didn't delete", asset.publicId);
      }
    } else if (LOCAL_NAME.test(ref)) {
      for (const name of new Set([ref, ref.replace(/\.jpg$/, "-t.jpg")])) fs.rmSync(mediaPath(name), { force: true });
      gone = true;
    }
  } catch (error) {
    console.error("[media] couldn't delete", ref, error instanceof Error ? error.message : error);
  }
  if (gone) getDb().prepare("DELETE FROM media_uploads WHERE ref = ?").run(ref);
  return gone;
}

/** An upload nothing uses this long after it was made is an orphan (a day: no form stays open that long). */
export const ORPHAN_AFTER_MS = 24 * 60 * 60_000;

/**
 * Deletes orphan uploads — files uploaded at least a day ago that no gallery item and no dish uses
 * (e.g. a dish photo whose form was closed without saving). Only files recorded at upload time are
 * considered, so files from before, or a database that was lost and started over, never cause a
 * deletion. Files in use are only taken off the list (deleting them stays with replace/delete).
 */
export async function cleanOrphans(now = Date.now()): Promise<{ deleted: number; inUse: number }> {
  const db = getDb();
  const due = db.prepare("SELECT ref FROM media_uploads WHERE created_at <= ?").all(now - ORPHAN_AFTER_MS) as { ref: string }[];
  let deleted = 0;
  let inUse = 0;
  for (const { ref } of due) {
    if (isReferenced(ref)) {
      db.prepare("DELETE FROM media_uploads WHERE ref = ?").run(ref);
      inUse++;
    } else if (await releaseMedia(ref)) deleted++; // couldn't delete: tried again next time
  }
  if (deleted) console.info(`[media] deleted ${deleted} unused upload(s)`);
  return { deleted, inUse };
}

// The cleanup runs a few minutes after start and then every 6 hours (never during a build).
type Sweep = typeof globalThis & { __firdavsOrphanSweep?: boolean };
if (!(globalThis as Sweep).__firdavsOrphanSweep && process.env.NEXT_PHASE !== "phase-production-build") {
  (globalThis as Sweep).__firdavsOrphanSweep = true;
  const sweep = () => void cleanOrphans().catch((error) => console.error("[media] cleanup failed:", error));
  // MEDIA_CLEANUP_DELAY_MS: tests only.
  setTimeout(sweep, Number(process.env.MEDIA_CLEANUP_DELAY_MS) || 3 * 60_000).unref?.();
  setInterval(sweep, 6 * 60 * 60_000).unref?.();
}

type GlobalWithMigration = typeof globalThis & { __firdavsMediaMigration?: Promise<void> };

/**
 * Once per server start, when Cloudinary is set up: copies uploads still kept on this server's disk
 * to Cloudinary and points the database at the copies. Local files are kept as they are; a file
 * that's missing or fails stays as it was and is tried again on the next start.
 */
export function migrateLocalMedia(): Promise<void> {
  if (!cloudConfig()) return Promise.resolve();
  const g = globalThis as GlobalWithMigration;
  g.__firdavsMediaMigration ??= moveLocalFiles().catch((error) => console.error("[media] migration stopped:", error));
  return g.__firdavsMediaMigration;
}

async function moveLocalFiles(): Promise<void> {
  const db = getDb();
  const gallery = db.prepare("SELECT id, kind, file FROM gallery_media WHERE file NOT LIKE 'https://%'").all() as Pick<Row, "id" | "kind" | "file">[];
  const dishes = db.prepare("SELECT id, photo FROM menu_items WHERE photo IS NOT NULL AND photo NOT LIKE 'https://%'").all() as { id: string; photo: string }[];
  const jobs = [
    ...gallery.map((r) => ({ name: r.file, type: (r.kind === "video" ? "video" : "image") as ResourceType, purpose: "gallery", rowId: r.id })),
    ...dishes.map((r) => ({ name: r.photo, type: "image" as ResourceType, purpose: "menu", rowId: r.id })),
  ];
  if (jobs.length === 0) return;
  let moved = 0;
  let missing = 0;
  let failed = 0;
  for (const job of jobs) {
    if (!LOCAL_NAME.test(job.name) || !fs.existsSync(mediaPath(job.name))) {
      missing++;
      continue;
    }
    try {
      // The same id as the local file: a retry after a crash finds the copy already stored.
      const asset = await toCloud(mediaPath(job.name), job.type, job.purpose, job.name.replace(/\.[a-z0-9]+$/, ""));
      const changed =
        job.purpose === "gallery"
          ? db
              .prepare("UPDATE gallery_media SET file = ?, thumb = ? WHERE id = ? AND file = ?")
              .run(asset.url, job.type === "image" ? cloudResized(asset.url, 640, 78) : null, job.rowId, job.name).changes
          : db.prepare("UPDATE menu_items SET photo = ? WHERE id = ? AND photo = ?").run(asset.url, job.rowId, job.name).changes;
      if (changed) moved++;
      else await releaseMedia(asset.url); // changed meanwhile by an admin: the copy isn't needed
    } catch {
      failed++;
    }
  }
  if (moved) await saveMediaRecords();
  console.info(`[media] copied ${moved} local file(s) to Cloudinary` + (missing ? `, ${missing} missing on disk` : "") + (failed ? `, ${failed} failed (retried next start)` : ""));
}
