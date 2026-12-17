export const locales = ["uz", "ko", "ru", "en", "kk", "tg", "ky", "zh"] as const;

export type Locale = (typeof locales)[number];

/** First visit (no saved choice): the menu opens in Uzbek. */
export const defaultLocale: Locale = "uz";

/** Cookie that remembers the guest's language so the next visit renders in it. */
export const LOCALE_COOKIE = "menu-lang";

/** Short labels for the language picker. */
export const localeLabels: Record<Locale, string> = {
  uz: "UZ",
  ko: "한국어",
  ru: "RU",
  en: "EN",
  kk: "ҚАЗ",
  tg: "ТОҶ",
  ky: "КЫР",
  zh: "中文",
};

/** Native names (picker menu + accessible labels). */
export const localeNames: Record<Locale, string> = {
  uz: "Oʻzbekcha",
  ko: "한국어",
  ru: "Русский",
  en: "English",
  kk: "Қазақша",
  tg: "Тоҷикӣ",
  ky: "Кыргызча",
  zh: "简体中文",
};

/** Every translatable string exists in all eight languages (enforced by TypeScript). */
export type Localized<T = string> = Record<Locale, T>;

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (locales as readonly string[]).includes(value);
}
