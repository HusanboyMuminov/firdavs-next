import "server-only";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { finished } from "node:stream/promises";
import { getDb } from "./db";

/**
 * Gallery uploads (admin only). Files are streamed straight to disk — never
 * held in memory — and checked by their actual bytes, not just the declared
 * type. Photos are resized once on upload (1600 px + a 640 px thumbnail) so the
 * gallery never serves multi-megabyte originals; videos are stored as is.
 *
 * Files live in MEDIA_DIR (default: a "media" folder next to the database), so
 * they survive restarts on the same persistent disk as the database.
 */

// Files stream to disk, so size costs no memory. The video limit stays under the 100 MB a request
// may have on Render (Cloudflare in front of it refuses bigger ones).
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

const fileUrl = (name: string) => `/api/gallery/file/${name}`;
const toItem = (r: Row): MediaItem => ({
  id: r.id,
  kind: r.kind,
  src: fileUrl(r.file),
  thumb: r.thumb ? fileUrl(r.thumb) : null,
  width: r.width,
  height: r.height,
  caption: r.caption,
  size: r.size,
  createdAt: r.created_at,
});

export function listMedia(): MediaItem[] {
  return (getDb().prepare("SELECT * FROM gallery_media ORDER BY created_at DESC").all() as Row[]).map(toItem);
}

export function hiddenBuiltIns(): string[] {
  return (getDb().prepare("SELECT item_id FROM gallery_hidden").all() as { item_id: string }[]).map((r) => r.item_id);
}

export function setBuiltInHidden(itemId: string, hidden: boolean): void {
  const db = getDb();
  if (hidden) db.prepare("INSERT OR IGNORE INTO gallery_hidden (item_id) VALUES (?)").run(itemId);
  else db.prepare("DELETE FROM gallery_hidden WHERE item_id = ?").run(itemId);
}

export function deleteMedia(id: string): boolean {
  const db = getDb();
  const row = db.prepare("SELECT * FROM gallery_media WHERE id = ?").get(id) as Row | undefined;
  if (!row) return false;
  db.prepare("DELETE FROM gallery_media WHERE id = ?").run(id);
  for (const name of [row.file, row.thumb]) if (name) fs.rmSync(mediaPath(name), { force: true });
  return true;
}

export type StoredUpload = {
  id: string;
  kind: "photo" | "video";
  file: string;
  thumb: string | null;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
};

/** Streams one upload to disk and records it in the gallery. Throws UploadError for anything not allowed. */
export async function saveUpload(body: ReadableStream<Uint8Array>, mime: string, caption: string): Promise<MediaItem> {
  const u = await storeUpload(body, mime);
  getDb()
    .prepare(
      "INSERT INTO gallery_media (id, kind, file, thumb, mime, size, width, height, caption, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(u.id, u.kind, u.file, u.thumb, u.mime, u.size, u.width, u.height, caption, Date.now());
  return toItem(getDb().prepare("SELECT * FROM gallery_media WHERE id = ?").get(u.id) as Row);
}

/**
 * Streams one upload to disk (photos resized to 1600 px + a 640 px thumbnail) without
 * listing it anywhere — e.g. a dish photo. `photoOnly` refuses videos.
 */
export async function storeUpload(body: ReadableStream<Uint8Array>, mime: string, photoOnly = false): Promise<StoredUpload> {
  const type = TYPES[mime];
  if (!type || (photoOnly && type.kind !== "photo")) throw new UploadError(415, "unsupported_type");
  const limit = MEDIA_LIMITS[type.kind];
  const id = randomBytes(9).toString("base64url");
  const tmp = mediaPath(`${id}.upload`);
  let size = 0;
  let head = Buffer.alloc(0);
  let checked = false;
  let failure: UploadError | null = null;
  const reader = body.getReader();
  const out = fs.createWriteStream(tmp);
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
      if (!out.write(value)) await once(out, "drain");
    }
    if (!checked) failure ??= new UploadError(415, "unsupported_type");
  } catch {
    failure ??= new UploadError(400, "upload_failed");
  } finally {
    out.end();
    await finished(out).catch(() => {});
  }
  if (failure) {
    fs.rmSync(tmp, { force: true });
    throw failure;
  }

  if (type.kind === "video") {
    const file = `${id}.${type.ext}`;
    fs.renameSync(tmp, mediaPath(file));
    return { id, kind: "video", file, thumb: null, mime, size, width: null, height: null };
  } else {
    const file = `${id}.jpg`;
    const thumb = `${id}-t.jpg`;
    try {
      const sharp = (await import("sharp")).default;
      sharp.cache(false); // keep memory flat on small servers
      sharp.concurrency(1);
      const options = { limitInputPixels: 50_000_000, failOn: "error" as const };
      const big = await sharp(tmp, options)
        .rotate()
        .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 82, mozjpeg: true })
        .toFile(mediaPath(file));
      await sharp(tmp, options)
        .rotate()
        .resize({ width: 640, height: 640, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 78, mozjpeg: true })
        .toFile(mediaPath(thumb));
      return { id, kind: "photo", file, thumb, mime: "image/jpeg", size: big.size, width: big.width, height: big.height };
    } catch {
      for (const name of [file, thumb]) fs.rmSync(mediaPath(name), { force: true });
      throw new UploadError(415, "unreadable_image");
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}

/** Removes stored files (e.g. a replaced dish photo). */
export function removeFiles(...names: (string | null | undefined)[]): void {
  for (const name of names) if (name) fs.rmSync(mediaPath(name), { force: true });
}
