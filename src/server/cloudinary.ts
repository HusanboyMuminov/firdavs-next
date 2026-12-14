import "server-only";
import { createHash } from "node:crypto";
import fs from "node:fs";

/**
 * Cloudinary — permanent storage for uploaded photos and videos — over its REST API (no SDK).
 * Set CLOUDINARY_URL=cloudinary://<api_key>:<api_secret>@<cloud_name> (Cloudinary console →
 * API Keys), or CLOUDINARY_CLOUD_NAME + CLOUDINARY_API_KEY + CLOUDINARY_API_SECRET.
 * Files go under CLOUDINARY_FOLDER (default "firdavs"); nothing outside it is ever deleted.
 */

export type ResourceType = "image" | "video";
type Config = { cloud: string; key: string; secret: string; folder: string; api: string };

export class CloudError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** A value as pasted: surrounding quotes, and a copied "CLOUDINARY_URL=" in front, are tolerated. */
const env = (name: string) => process.env[name]?.trim().replace(/^(["'])(.*)\1$/, "$2").replace(/^CLOUDINARY_URL=/, "").trim() || undefined;
const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
/** Real names, keys and secrets are letters, digits, "-" and "_"; the console's template ("<api_key>") isn't one. */
const usable = (v: string) => /^[A-Za-z0-9_-]+$/.test(v) && !/^(your[_-]?)?(api[_-]?key|api[_-]?secret|cloud[_-]?name)$/i.test(v);
let warned = false;

export function cloudConfig(): Config | null {
  let cloud = env("CLOUDINARY_CLOUD_NAME");
  let key = env("CLOUDINARY_API_KEY");
  let secret = env("CLOUDINARY_API_SECRET");
  const raw = env("CLOUDINARY_URL");
  const url = /^cloudinary:\/\/([^:]+):([^@]+)@([^/?#\s]+)/.exec(raw ?? "");
  if (url) [key, secret, cloud] = [decode(url[1]), decode(url[2]), url[3]];
  if (!cloud || !key || !secret || ![cloud, key, secret].every(usable)) {
    // Set, but not usable (e.g. "<api_key>:<api_secret>" left in): no uploads, and say why — never the values.
    if ((raw || cloud || key || secret) && !warned) {
      warned = true;
      console.warn("[media] Cloudinary is not set up correctly: CLOUDINARY_URL must be cloudinary://<api_key>:<api_secret>@<cloud_name> with the real API key and secret (Cloudinary console → API Keys). Uploads are refused until then.");
    }
    return null;
  }
  const folder = (process.env.CLOUDINARY_FOLDER?.trim() || "firdavs").replace(/[^A-Za-z0-9_/-]/g, "").replace(/^\/+|\/+$/g, "") || "firdavs";
  // CLOUDINARY_API_URL: tests only (a local stand-in for the API).
  const api = (process.env.CLOUDINARY_API_URL?.trim() || "https://api.cloudinary.com").replace(/\/+$/, "");
  return { cloud, key, secret, folder, api };
}

const timestamp = () => String(Math.floor(Date.now() / 1000));

/** Cloudinary's request signature: the parameters sorted by name, then the API secret, SHA-1. */
function signed(cfg: Config, params: Record<string, string>): FormData {
  const toSign = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) form.append(k, v);
  form.append("api_key", cfg.key);
  form.append("signature", createHash("sha1").update(toSign + cfg.secret).digest("hex"));
  return form;
}

async function call(url: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; body: Record<string, unknown> | null }> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new CloudError(0, error instanceof Error ? error.name : "network"); // network error or timeout
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: response.status, body };
}

export type CloudAsset = { url: string; bytes: number; width: number | null; height: number | null };

/**
 * Uploads a file (streamed from disk, never loaded into memory) under a new public id. overwrite=false:
 * an existing file is never replaced — sending the same id again just returns what's already stored.
 */
export async function cloudUpload(
  cfg: Config,
  file: string,
  type: ResourceType,
  publicId: string,
  tags: string[],
  timeoutMs: number,
): Promise<CloudAsset> {
  const form = signed(cfg, { overwrite: "false", public_id: publicId, tags: tags.join(","), timestamp: timestamp() });
  form.append("file", await fs.openAsBlob(file), publicId.split("/").pop());
  const { status, body } = await call(`${cfg.api}/v1_1/${encodeURIComponent(cfg.cloud)}/${type}/upload`, { method: "POST", body: form }, timeoutMs);
  const error = (body?.error as { message?: string } | undefined)?.message;
  if (status !== 200 || !body || error) throw new CloudError(status, error ?? "upload_failed");
  // Verify it's the file asked for, really stored: the right id, an https URL in our cloud, not empty.
  const url = typeof body.secure_url === "string" ? body.secure_url : "";
  const asset = cloudAssetOf(cfg, url);
  if (body.public_id !== publicId || asset?.publicId !== publicId || asset.type !== type || !(Number(body.bytes) > 0)) {
    throw new CloudError(status, "unexpected_reply");
  }
  const dim = (v: unknown) => (typeof v === "number" && v > 0 ? Math.round(v) : null);
  return { url, bytes: Number(body.bytes), width: dim(body.width), height: dim(body.height) };
}

/** Deletes a stored file (and its CDN copies). True when it's gone (or was never there). */
export async function cloudDestroy(cfg: Config, type: ResourceType, publicId: string): Promise<boolean> {
  const form = signed(cfg, { invalidate: "true", public_id: publicId, timestamp: timestamp() });
  const { body } = await call(`${cfg.api}/v1_1/${encodeURIComponent(cfg.cloud)}/${type}/destroy`, { method: "POST", body: form }, 20_000);
  return body?.result === "ok" || body?.result === "not found";
}

/** Whether a file is stored: true / false, or null when Cloudinary couldn't be asked. */
export async function cloudExists(cfg: Config, type: ResourceType, publicId: string): Promise<boolean | null> {
  const id = publicId.split("/").map(encodeURIComponent).join("/");
  const auth = Buffer.from(`${cfg.key}:${cfg.secret}`).toString("base64");
  try {
    const { status } = await call(`${cfg.api}/v1_1/${encodeURIComponent(cfg.cloud)}/resources/${type}/upload/${id}`, { headers: { Authorization: `Basic ${auth}` } }, 15_000);
    return status === 200 ? true : status === 404 ? false : null;
  } catch {
    return null;
  }
}

/** Saves a small text file (Cloudinary "raw") under a fixed id, replacing the one before. Throws if it isn't stored. */
export async function cloudPutText(cfg: Config, publicId: string, text: string): Promise<void> {
  const form = signed(cfg, { invalidate: "true", overwrite: "true", public_id: publicId, timestamp: timestamp() });
  form.append("file", new Blob([text], { type: "application/json" }), publicId.split("/").pop());
  const { status, body } = await call(`${cfg.api}/v1_1/${encodeURIComponent(cfg.cloud)}/raw/upload`, { method: "POST", body: form }, 20_000);
  const error = (body?.error as { message?: string } | undefined)?.message;
  if (status !== 200 || !body || error || body.public_id !== publicId) throw new CloudError(status, error ?? "upload_failed");
}

/** Reads such a file back: its text, or null when there is none. Throws when Cloudinary can't be asked. */
export async function cloudGetText(cfg: Config, publicId: string): Promise<string | null> {
  const id = publicId.split("/").map(encodeURIComponent).join("/");
  const auth = Buffer.from(`${cfg.key}:${cfg.secret}`).toString("base64");
  // The current version's address — each version has its own, so no cache can serve an older one.
  const { status, body } = await call(`${cfg.api}/v1_1/${encodeURIComponent(cfg.cloud)}/resources/raw/upload/${id}`, { headers: { Authorization: `Basic ${auth}` } }, 10_000);
  if (status === 404) return null;
  const url = typeof body?.secure_url === "string" ? body.secure_url : "";
  if (status !== 200 || !url.startsWith(`https://res.cloudinary.com/${cfg.cloud}/raw/upload/`)) throw new CloudError(status, "lookup_failed");
  // CLOUDINARY_DELIVERY_URL: tests only (a local stand-in for res.cloudinary.com).
  const delivery = process.env.CLOUDINARY_DELIVERY_URL?.trim().replace(/\/+$/, "");
  let response: Response;
  try {
    response = await fetch(delivery ? url.replace("https://res.cloudinary.com", delivery) : url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    throw new CloudError(0, error instanceof Error ? error.name : "network");
  }
  if (!response.ok) throw new CloudError(response.status, "download_failed");
  return response.text();
}

const ASSET_URL = /^https:\/\/res\.cloudinary\.com\/([^/]+)\/(image|video)\/upload\/v\d+\/(.+)\.[A-Za-z0-9]+$/;

/** The stored file behind a URL — only for files of this cloud, in this site's folder. */
export function cloudAssetOf(cfg: Config, url: string): { type: ResourceType; publicId: string } | null {
  const m = ASSET_URL.exec(url);
  if (!m || m[1] !== cfg.cloud || !m[3].startsWith(`${cfg.folder}/`) || !/^[A-Za-z0-9_/-]+$/.test(m[3])) return null;
  return { type: m[2] as ResourceType, publicId: m[3] };
}
