import type { StaticImageData } from "next/image";
import { locales, type Localized } from "@/i18n/config";
import { mediaUrl } from "@/lib/media-url";
import { categories, type CategoryId, type Dish } from "./menu";

/**
 * Changes an admin made to the menu in the dashboard (stored in the database).
 * For a dish from menu.ts only the edited fields are set; a dish an admin added
 * (`custom`) has all of them. Orders keep their own copy of names and prices,
 * so editing, hiding or deleting a dish never changes past orders.
 */
export type MenuEdit = {
  id: string;
  custom: boolean;
  category?: CategoryId;
  name?: Localized;
  description?: Localized;
  ingredients?: Localized;
  /** Present when the price was edited (null = not shown, priced by staff). */
  price?: number | null;
  /** An uploaded photo: a Cloudinary URL, or a file in the media folder. */
  photo?: { file: string; width: number; height: number };
  active: boolean;
  deleted: boolean;
  updatedAt: number;
};

export const EMPTY_TEXT: Localized = { uz: "", ko: "", ru: "", en: "", kk: "", tg: "", ky: "", zh: "" };
export const isCategory = (value: unknown): value is CategoryId => categories.some((c) => c.id === value);

/** The URL of an uploaded file (Cloudinary, or the same route as the gallery files). */
export { mediaUrl };

/**
 * Edits saved before a language was added have no text for it: use the dish's
 * own translation, else the Uzbek text — never an empty name.
 */
function complete(text: Partial<Localized>, base: Localized | undefined): Localized {
  return Object.fromEntries(locales.map((l) => [l, text[l] || base?.[l] || text.uz || ""])) as Localized;
}

/** The dish as guests see it after the admin's edits, or null if it's hidden/deleted. */
export function mergeDish(base: Dish | undefined, edit: MenuEdit | undefined): Dish | null {
  if (!edit) return base ?? null;
  if (edit.deleted || !edit.active) return null;
  if (!base && !edit.custom) return null;
  const dish: Dish = base
    ? { ...base }
    : {
        id: edit.id,
        category: edit.category ?? "extras",
        name: edit.name ?? EMPTY_TEXT,
        ingredients: edit.ingredients ?? EMPTY_TEXT,
        description: edit.description ?? EMPTY_TEXT,
        price: edit.price ?? null,
      };
  if (edit.category) dish.category = edit.category;
  if (edit.name) dish.name = complete(edit.name, base?.name);
  if (edit.description) dish.description = complete(edit.description, base?.description);
  if (edit.ingredients) dish.ingredients = complete(edit.ingredients, base?.ingredients);
  if (edit.price !== undefined) {
    dish.price = edit.price;
    delete dish.priceTo; // an edited price is one price
  }
  if (edit.photo) {
    const src: StaticImageData = { src: mediaUrl(edit.photo.file), width: edit.photo.width, height: edit.photo.height };
    dish.photo = { src };
  }
  return dish;
}
