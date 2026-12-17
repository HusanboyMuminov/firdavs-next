import "server-only";
import { randomBytes } from "node:crypto";
import { dishById, type CategoryId, type Dish } from "@/data/menu";
import { isCategory, mergeDish, type MenuEdit } from "@/data/menu-edits";
import { locales, type Localized } from "@/i18n/config";
import { getDb } from "./db";
import { isPhotoRef, migrateLocalMedia, releaseMedia, UploadError, verifyStored } from "./media";
import { saveMediaRecords } from "./media-records";

/**
 * Menu changes made in the admin dashboard. A dish from menu.ts gets a row only
 * once it's edited, and only the fields that differ are stored (so later changes
 * in menu.ts still show for everything else). Dishes added by an admin are
 * stored in full. Orders keep their own copy of names and prices, so nothing
 * here ever changes a past order.
 */

type Row = {
  id: string;
  custom: number;
  category: string | null;
  name: string | null;
  description: string | null;
  ingredients: string | null;
  price: number | null;
  price_set: number;
  photo: string | null;
  photo_w: number | null;
  photo_h: number | null;
  active: number;
  deleted: number;
  updated_at: number;
};

const toEdit = (r: Row): MenuEdit => ({
  id: r.id,
  custom: r.custom === 1,
  ...(r.category && isCategory(r.category) ? { category: r.category } : {}),
  ...(r.name ? { name: JSON.parse(r.name) as Localized } : {}),
  ...(r.description ? { description: JSON.parse(r.description) as Localized } : {}),
  ...(r.ingredients ? { ingredients: JSON.parse(r.ingredients) as Localized } : {}),
  ...(r.price_set ? { price: r.price } : {}),
  ...(r.photo ? { photo: { file: r.photo, width: r.photo_w ?? 1200, height: r.photo_h ?? 900 } } : {}),
  active: r.active === 1,
  deleted: r.deleted === 1,
  updatedAt: r.updated_at,
});

const getRow = (id: string) => getDb().prepare("SELECT * FROM menu_items WHERE id = ?").get(id) as Row | undefined;

export function menuEdits(): MenuEdit[] {
  void migrateLocalMedia();
  return (getDb().prepare("SELECT * FROM menu_items ORDER BY rowid").all() as Row[]).map(toEdit);
}

/** The dish as it can be ordered right now (null = unknown, switched off or deleted). */
export function liveDish(id: string): Dish | null {
  const row = getRow(id);
  return mergeDish(dishById.get(id), row ? toEdit(row) : undefined);
}

/** A dish of the menu (built-in, or added and not deleted) — for stock and statistics. */
export function isMenuDish(id: string): boolean {
  if (dishById.has(id)) return true;
  return Boolean(getDb().prepare("SELECT 1 FROM menu_items WHERE id = ? AND custom = 1 AND deleted = 0").get(id));
}

export type MenuInput = {
  id?: string;
  category: CategoryId;
  name: Localized;
  description: Localized;
  ingredients: Localized;
  price: number | null;
  /** undefined = keep, null = remove the uploaded photo, object = a new upload. */
  photo?: { file: string; width: number; height: number } | null;
  active: boolean;
};

function text(value: unknown, max: number, fallback: string): Localized | null {
  if (!value || typeof value !== "object") return null;
  const out = {} as Localized;
  for (const lang of locales) {
    const v = (value as Record<string, unknown>)[lang];
    if (v !== undefined && typeof v !== "string") return null;
    const s = (v ?? "").trim();
    if (s.length > max) return null;
    out[lang] = s || fallback; // an empty translation shows the Uzbek text
  }
  return out;
}

/** Checks a dish sent from the dashboard; null if anything is off. */
export function parseMenuInput(body: Record<string, unknown> | null): MenuInput | null {
  if (!body) return null;
  const rawName = body.name as Record<string, unknown> | undefined;
  const uz = typeof rawName?.uz === "string" ? rawName.uz.trim() : "";
  if (!uz || uz.length > 80) return null;
  const name = text(body.name, 80, uz);
  const description = text(body.description ?? {}, 600, "");
  const ingredients = text(body.ingredients ?? {}, 300, "");
  const { id, category, price, photo, active } = body;
  if (!name || !description || !ingredients || !isCategory(category) || typeof active !== "boolean") return null;
  if (id !== undefined && (typeof id !== "string" || id.length > 64)) return null;
  if (!(price === null || (typeof price === "number" && Number.isInteger(price) && price >= 0 && price <= 10_000_000))) return null;
  if (photo !== undefined && photo !== null) {
    const p = photo as Record<string, unknown>;
    if (typeof p.file !== "string" || !isPhotoRef(p.file) || !Number.isInteger(p.width) || !Number.isInteger(p.height)) return null;
  }
  return {
    id: id as string | undefined,
    category,
    name,
    description,
    ingredients,
    price,
    photo: photo as MenuInput["photo"],
    active,
  };
}

function newId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[ʻʼ'`’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${slug || "taom"}-${randomBytes(3).toString("hex")}`;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Adds a dish (no id) or saves an edit; null if the dish doesn't exist. A new photo must really be
 * stored before it's saved; the old one is deleted only after the dish points to the new one.
 */
export async function saveMenuItem(input: MenuInput): Promise<MenuEdit | null> {
  const base = input.id ? dishById.get(input.id) : undefined;
  const before = input.id ? getRow(input.id) : undefined;
  if (input.id && !base && !(before && before.custom === 1 && before.deleted === 0)) return null;
  const newPhoto = input.photo?.file ?? null;
  const works = newPhoto && newPhoto !== before?.photo ? await verifyStored(newPhoto) : true;
  if (works === false) throw new UploadError(400, "photo_missing");
  const existing = input.id ? getRow(input.id) : undefined; // re-read: the check above waited
  const oldPhoto = existing?.photo ?? null;
  const edit = writeMenuItem(input, base, existing);
  const saved = await saveMediaRecords(); // kept in Cloudinary too (see media-records.ts)
  const kept = edit.photo?.file ?? null;
  // Replaced or removed: delete the old file (only if nothing else uses it, and once the saved records no
  // longer point to it). If the new one couldn't be confirmed, keep it.
  if (oldPhoto && oldPhoto !== kept && (kept === null || works === true) && saved) await releaseMedia(oldPhoto);
  return edit;
}

function writeMenuItem(input: MenuInput, base: Dish | undefined, existing: Row | undefined): MenuEdit {
  const db = getDb();
  const id = input.id ?? newId(input.name.uz);
  const photo = input.photo === undefined ? (existing?.photo ? { file: existing.photo, width: existing.photo_w ?? 1200, height: existing.photo_h ?? 900 } : null) : input.photo;

  // For a menu.ts dish only what differs is stored.
  const category = base && input.category === base.category ? null : input.category;
  const name = base && same(input.name, base.name) ? null : JSON.stringify(input.name);
  const description = base && same(input.description, base.description) ? null : JSON.stringify(input.description);
  const ingredients = base ? (same(input.ingredients, base.ingredients) ? null : JSON.stringify(input.ingredients)) : Object.values(input.ingredients).some(Boolean) ? JSON.stringify(input.ingredients) : null;
  const priceSet = !base || input.price !== base.price ? 1 : 0;
  if (base && !category && !name && !description && !ingredients && !priceSet && !photo && input.active) {
    db.prepare("DELETE FROM menu_items WHERE id = ?").run(id); // identical to menu.ts again
    return { id, custom: false, active: true, deleted: false, updatedAt: Date.now() };
  }
  db.prepare(
    `INSERT INTO menu_items (id, custom, category, name, description, ingredients, price, price_set, photo, photo_w, photo_h, active, deleted, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT(id) DO UPDATE SET category = excluded.category, name = excluded.name, description = excluded.description, ingredients = excluded.ingredients,
       price = excluded.price, price_set = excluded.price_set, photo = excluded.photo, photo_w = excluded.photo_w,
       photo_h = excluded.photo_h, active = excluded.active, deleted = 0, updated_at = excluded.updated_at`,
  ).run(
    id,
    base ? 0 : 1,
    category,
    name,
    description,
    ingredients,
    priceSet ? input.price : null,
    priceSet,
    photo?.file ?? null,
    photo?.width ?? null,
    photo?.height ?? null,
    input.active ? 1 : 0,
    Date.now(),
  );
  return toEdit(getRow(id)!);
}

/** Switches a dish on or off for guests (it stays in the dashboard). */
export function setMenuActive(id: string, active: boolean): boolean {
  const db = getDb();
  let changed = false;
  if (getRow(id)) changed = db.prepare("UPDATE menu_items SET active = ?, updated_at = ? WHERE id = ? AND deleted = 0").run(active ? 1 : 0, Date.now(), id).changes > 0;
  else if (!dishById.has(id)) return false;
  else changed = db.prepare("INSERT INTO menu_items (id, custom, price_set, active, deleted, updated_at) VALUES (?, 0, 0, ?, 0, ?)").run(id, active ? 1 : 0, Date.now()).changes > 0;
  if (changed) void saveMediaRecords();
  return changed;
}

/**
 * Deletes a dish from the menu. An added dish is removed for good (with its photo and stock);
 * a menu.ts dish is only marked deleted, so it can be restored. Past orders keep their copy.
 */
export async function deleteMenuItem(id: string): Promise<boolean> {
  const db = getDb();
  const row = getRow(id);
  if (row?.custom === 1) {
    db.prepare("DELETE FROM menu_items WHERE id = ?").run(id);
    db.prepare("DELETE FROM dish_stock WHERE dish_id = ?").run(id);
    // after the dish is gone (also from the saved records), and only if nothing else uses the file
    if (await saveMediaRecords()) await releaseMedia(row.photo);
    return true;
  }
  if (!dishById.has(id)) return false;
  if (row) db.prepare("UPDATE menu_items SET deleted = 1, updated_at = ? WHERE id = ?").run(Date.now(), id);
  else db.prepare("INSERT INTO menu_items (id, custom, price_set, active, deleted, updated_at) VALUES (?, 0, 0, 1, 1, ?)").run(id, Date.now());
  await saveMediaRecords();
  return true;
}

/** Brings back a deleted menu.ts dish. */
export function restoreMenuItem(id: string): boolean {
  const changed = getDb().prepare("UPDATE menu_items SET deleted = 0, active = 1, updated_at = ? WHERE id = ? AND custom = 0").run(Date.now(), id).changes > 0;
  if (changed) void saveMediaRecords();
  return changed;
}
