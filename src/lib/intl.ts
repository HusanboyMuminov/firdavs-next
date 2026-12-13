import type { Locale } from "@/i18n/config";

/**
 * Date and relative-time labels. Browsers ship little or no Uzbek, Kazakh,
 * Tajik or Kyrgyz locale data (Chrome prints "-3 s" or "M11 18"), so those are
 * formatted here by hand; the other languages use the browser's Intl data.
 */

type Unit = "second" | "minute" | "hour" | "day";
type HandMade = {
  months: string[];
  /** Indexed like Date#getUTCDay (Sunday first). */
  weekdays: string[];
  /** "18-noyabr, chorshanba" */
  long: (day: number, month: string, weekday: string) => string;
  units: Record<Unit, string>;
  now: string;
  ago: (value: number, unit: string) => string;
};

const HAND_MADE: Partial<Record<Locale, HandMade>> = {
  uz: {
    months: ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avgust", "sentabr", "oktabr", "noyabr", "dekabr"],
    weekdays: ["yakshanba", "dushanba", "seshanba", "chorshanba", "payshanba", "juma", "shanba"],
    long: (d, m, w) => `${d}-${m}, ${w}`,
    units: { second: "soniya", minute: "daqiqa", hour: "soat", day: "kun" },
    now: "hozir",
    ago: (v, u) => `${v} ${u} oldin`,
  },
  kk: {
    months: ["қаңтар", "ақпан", "наурыз", "сәуір", "мамыр", "маусым", "шілде", "тамыз", "қыркүйек", "қазан", "қараша", "желтоқсан"],
    weekdays: ["жексенбі", "дүйсенбі", "сейсенбі", "сәрсенбі", "бейсенбі", "жұма", "сенбі"],
    long: (d, m, w) => `${d} ${m}, ${w}`,
    units: { second: "секунд", minute: "минут", hour: "сағат", day: "күн" },
    now: "қазір",
    ago: (v, u) => `${v} ${u} бұрын`,
  },
  tg: {
    months: ["январ", "феврал", "март", "апрел", "май", "июн", "июл", "август", "сентябр", "октябр", "ноябр", "декабр"],
    weekdays: ["якшанбе", "душанбе", "сешанбе", "чоршанбе", "панҷшанбе", "ҷумъа", "шанбе"],
    long: (d, m, w) => `${d} ${m}, ${w}`,
    units: { second: "сония", minute: "дақиқа", hour: "соат", day: "рӯз" },
    now: "ҳозир",
    ago: (v, u) => `${v} ${u} пеш`,
  },
  ky: {
    months: ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"],
    weekdays: ["жекшемби", "дүйшөмбү", "шейшемби", "шаршемби", "бейшемби", "жума", "ишемби"],
    long: (d, m, w) => `${d}-${m}, ${w}`,
    units: { second: "секунд", minute: "мүнөт", hour: "саат", day: "күн" },
    now: "азыр",
    ago: (v, u) => `${v} ${u} мурун`,
  },
};

/** "2026-11-18" (a calendar date) → "11/18" (short) or "Wed, November 18" (long), per language. */
export function formatDay(date: string, lang: Locale, style: "short" | "long"): string {
  const [y, m, d] = date.split("-").map(Number);
  const utc = Date.UTC(y, m - 1, d);
  const hand = HAND_MADE[lang];
  if (hand) {
    if (style === "short") return `${String(d).padStart(2, "0")}.${String(m).padStart(2, "0")}`;
    return hand.long(d, hand.months[m - 1], hand.weekdays[new Date(utc).getUTCDay()]);
  }
  return new Intl.DateTimeFormat(lang, {
    timeZone: "UTC",
    ...(style === "short" ? { month: "numeric", day: "numeric" } : { weekday: "short", month: "long", day: "numeric" }),
  }).format(utc);
}

/** A moment in the given time zone → "13.12 04:01" (uz, ru, kk, tg, ky) / "12. 13. 04:01" (ko) / "12/13 04:01" (en). */
export function formatStamp(ms: number, lang: Locale, timeZone: string): string {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
  const time = new Intl.DateTimeFormat(lang, { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(ms);
  return `${formatDay(day, lang, "short")} ${time}`;
}

const relative = new Map<Locale, Intl.RelativeTimeFormat>();

/** Milliseconds elapsed → "5 minutes ago" / "5 daqiqa oldin" / "5분 전" / "5 минут назад". */
export function formatAgo(elapsedMs: number, lang: Locale): string {
  let value = Math.max(0, Math.round(elapsedMs / 1000));
  let unit: Unit = "second";
  if (value >= 60) {
    value = Math.round(value / 60);
    unit = "minute";
    if (value >= 60) {
      value = Math.round(value / 60);
      unit = "hour";
      if (value >= 24) {
        value = Math.round(value / 24);
        unit = "day";
      }
    }
  }
  const hand = HAND_MADE[lang];
  if (hand) return value === 0 ? hand.now : hand.ago(value, hand.units[unit]);
  let rtf = relative.get(lang);
  if (!rtf) {
    rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
    relative.set(lang, rtf);
  }
  return rtf.format(-value, unit);
}
