import "server-only";
import { isLocale, type Locale } from "@/i18n/config";
import { ui } from "@/i18n/ui";
import { orderTypeOf } from "@/lib/order-type";
import { getDb } from "./db";
import { deliver, pushReady, removeAdminSubscription, removeSubscription, type PushPayload } from "./push";

/**
 * Push alerts that the server sends on its own:
 *  - to the admin's devices: a new guest's first visit, a new or cancelled order, a new message;
 *  - to a guest: the restaurant replied to their message.
 * Nothing is sent unless Web Push is configured and the device opted in.
 */

export type AdminEvent =
  | { kind: "guest"; guestLang: string; today: number }
  | { kind: "order"; id: number; number: number; table: string; items: number; total: string }
  | { kind: "cancel"; id: number; number: number; table: string }
  | { kind: "message"; guest: string; preview: string };

type Text = { title: string; body: string };

const langName = (code: string) => code.toUpperCase();

/** "Restoranda" / "Olib ketish" — tables 1–12 are dine-in, 13–14 takeaway. */
const typeOf = (lang: Locale, table: string) =>
  orderTypeOf(table) === "takeaway" ? ui[lang].cart.takeaway : ui[lang].cart.dineIn;

const ADMIN_TEXT: Record<Locale, (e: AdminEvent) => Text> = {
  uz: (e) =>
    e.kind === "cancel"
      ? { title: `Buyurtma #${e.number} bekor qilindi · Stol ${e.table} · ${typeOf("uz", e.table)}`, body: "Mehmon buyurtmani bekor qildi." }
      : e.kind === "guest"
      ? { title: "Yangi mehmon", body: `Menyuni birinchi marta ochdi (${langName(e.guestLang)}) · bugun ${e.today} ta yangi` }
      : e.kind === "order"
        ? { title: `Yangi buyurtma #${e.number} · Stol ${e.table} · ${typeOf("uz", e.table)}`, body: `${e.items} ta taom · ${e.total}` }
        : { title: `Yangi xabar · Mehmon ${e.guest}`, body: e.preview },
  ko: (e) =>
    e.kind === "cancel"
      ? { title: `주문 #${e.number} 취소 · 테이블 ${e.table} · ${typeOf("ko", e.table)}`, body: "손님이 주문을 취소했습니다." }
      : e.kind === "guest"
      ? { title: "새 손님", body: `처음으로 메뉴를 열었습니다 (${langName(e.guestLang)}) · 오늘 새 손님 ${e.today}명` }
      : e.kind === "order"
        ? { title: `새 주문 #${e.number} · 테이블 ${e.table} · ${typeOf("ko", e.table)}`, body: `${e.items}개 · ${e.total}` }
        : { title: `새 메시지 · 고객 ${e.guest}`, body: e.preview },
  ru: (e) =>
    e.kind === "cancel"
      ? { title: `Заказ #${e.number} отменён · стол ${e.table} · ${typeOf("ru", e.table)}`, body: "Гость отменил заказ." }
      : e.kind === "guest"
      ? { title: "Новый гость", body: `Впервые открыл меню (${langName(e.guestLang)}) · сегодня новых: ${e.today}` }
      : e.kind === "order"
        ? { title: `Новый заказ #${e.number} · стол ${e.table} · ${typeOf("ru", e.table)}`, body: `Позиций: ${e.items} · ${e.total}` }
        : { title: `Новое сообщение · гость ${e.guest}`, body: e.preview },
  en: (e) =>
    e.kind === "cancel"
      ? { title: `Order #${e.number} cancelled · Table ${e.table} · ${typeOf("en", e.table)}`, body: "The guest cancelled this order." }
      : e.kind === "guest"
      ? { title: "New guest", body: `Opened the menu for the first time (${langName(e.guestLang)}) · ${e.today} new today` }
      : e.kind === "order"
        ? { title: `New order #${e.number} · Table ${e.table} · ${typeOf("en", e.table)}`, body: `${e.items} item(s) · ${e.total}` }
        : { title: `New message · Guest ${e.guest}`, body: e.preview },
  kk: (e) =>
    e.kind === "cancel"
      ? { title: `Тапсырыс #${e.number} тоқтатылды · ${e.table}-үстел · ${typeOf("kk", e.table)}`, body: "Қонақ тапсырысты тоқтатты." }
      : e.kind === "guest"
      ? { title: "Жаңа қонақ", body: `Мәзірді алғаш рет ашты (${langName(e.guestLang)}) · бүгін ${e.today} жаңа қонақ` }
      : e.kind === "order"
        ? { title: `Жаңа тапсырыс #${e.number} · ${e.table}-үстел · ${typeOf("kk", e.table)}`, body: `${e.items} тағам · ${e.total}` }
        : { title: `Жаңа хабарлама · Қонақ ${e.guest}`, body: e.preview },
  tg: (e) =>
    e.kind === "cancel"
      ? { title: `Фармоиши #${e.number} бекор шуд · Мизи ${e.table} · ${typeOf("tg", e.table)}`, body: "Меҳмон фармоишро бекор кард." }
      : e.kind === "guest"
      ? { title: "Меҳмони нав", body: `Менюро бори аввал кушод (${langName(e.guestLang)}) · имрӯз ${e.today} меҳмони нав` }
      : e.kind === "order"
        ? { title: `Фармоиши нав #${e.number} · Мизи ${e.table} · ${typeOf("tg", e.table)}`, body: `${e.items} таом · ${e.total}` }
        : { title: `Паёми нав · Меҳмон ${e.guest}`, body: e.preview },
  ky: (e) =>
    e.kind === "cancel"
      ? { title: `Буйрутма #${e.number} жокко чыгарылды · ${e.table}-үстөл · ${typeOf("ky", e.table)}`, body: "Конок буйрутманы жокко чыгарды." }
      : e.kind === "guest"
      ? { title: "Жаңы конок", body: `Менюну биринчи жолу ачты (${langName(e.guestLang)}) · бүгүн ${e.today} жаңы конок` }
      : e.kind === "order"
        ? { title: `Жаңы буйрутма #${e.number} · ${e.table}-үстөл · ${typeOf("ky", e.table)}`, body: `${e.items} тамак · ${e.total}` }
        : { title: `Жаңы билдирүү · Конок ${e.guest}`, body: e.preview },
  zh: (e) =>
    e.kind === "cancel"
      ? { title: `订单 #${e.number} 已取消 · ${e.table} 号桌 · ${typeOf("zh", e.table)}`, body: "顾客取消了此订单。" }
      : e.kind === "guest"
      ? { title: "新访客", body: `首次打开菜单（${langName(e.guestLang)}）· 今日新访客 ${e.today} 位` }
      : e.kind === "order"
        ? { title: `新订单 #${e.number} · ${e.table} 号桌 · ${typeOf("zh", e.table)}`, body: `${e.items} 项 · ${e.total}` }
        : { title: `新消息 · 顾客 ${e.guest}`, body: e.preview },
};

const REPLY_TITLE: Record<Locale, string> = {
  uz: "FIRDAVS RESTAURANT javob berdi",
  ko: "FIRDAVS RESTAURANT의 답장",
  ru: "Ответ от FIRDAVS RESTAURANT",
  en: "FIRDAVS RESTAURANT replied",
  kk: "FIRDAVS RESTAURANT жауап берді",
  tg: "FIRDAVS RESTAURANT ҷавоб дод",
  ky: "FIRDAVS RESTAURANT жооп берди",
  zh: "FIRDAVS RESTAURANT 已回复",
};

const preview = (text: string) => (text.length > 120 ? `${text.slice(0, 117)}…` : text);

/** Alerts every admin device. Errors are logged, never thrown (alerts must not break requests). */
export async function notifyAdmins(event: AdminEvent): Promise<void> {
  if (!pushReady()) return;
  try {
    const rows = getDb()
      .prepare(`SELECT endpoint, p256dh, auth, lang FROM admin_push_subscriptions`)
      .all() as { endpoint: string; p256dh: string; auth: string; lang: string }[];
    if (rows.length === 0) return;
    // A cancellation replaces that order's "new order" alert on the device.
    const tag =
      event.kind === "guest"
        ? "new-guest"
        : event.kind === "order" || event.kind === "cancel"
          ? `order-${event.id}`
          : `chat-${event.guest}`;
    const targets = rows.map((row) => {
      const lang: Locale = isLocale(row.lang) ? row.lang : "en";
      const text = ADMIN_TEXT[lang](event.kind === "message" ? { ...event, preview: preview(event.preview) } : event);
      const payload: PushPayload = { ...text, url: `/${lang}/admin`, tag, renotify: event.kind !== "guest" };
      return { target: row, payload };
    });
    await deliver(targets, removeAdminSubscription);
  } catch (error) {
    console.error("[notify] admin alert failed:", error);
  }
}

/** Tells a guest the restaurant replied (only devices they linked to the conversation). */
export async function notifyGuestReply(thread: string, lang: string, reply: string): Promise<void> {
  if (!pushReady()) return;
  try {
    const rows = getDb()
      .prepare(
        `SELECT s.endpoint, s.p256dh, s.auth, s.lang FROM chat_push c
           JOIN push_subscriptions s ON s.endpoint = c.endpoint WHERE c.thread = ?`,
      )
      .all(thread) as { endpoint: string; p256dh: string; auth: string; lang: string }[];
    if (rows.length === 0) return;
    const targets = rows.map((row) => {
      const l: Locale = isLocale(row.lang) ? row.lang : isLocale(lang) ? lang : "en";
      return {
        target: row,
        payload: { title: REPLY_TITLE[l], body: preview(reply), url: `/${l}/info#chat`, tag: "chat-reply", renotify: true },
      };
    });
    await deliver(targets, removeSubscription);
  } catch (error) {
    console.error("[notify] reply alert failed:", error);
  }
}

/** Guests seen for the first time today (Korean time) — for the "new guest" alert. */
export function newGuestsToday(): number {
  const KST = 9 * 3_600_000;
  const startOfDay = Math.floor((Date.now() + KST) / 86_400_000) * 86_400_000 - KST;
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM (SELECT visitor, MIN(started_at) AS first FROM visits GROUP BY visitor) WHERE first >= ?`,
    )
    .get(startOfDay) as { n: number };
  return row.n;
}
