"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { restaurant } from "@/data/restaurant";
import { orderTotal, useCart, type CartItem } from "@/lib/cart";
import { formatPrice, priceLabel, unitPrice } from "@/lib/format";
import { formatStamp } from "@/lib/intl";
import { trackOrder } from "@/lib/notifications";
import { orderTypeOf, tablesOf, type OrderType } from "@/lib/order-type";
import { CANCEL_WINDOW_MS, cancelMessage, cancelState } from "@/lib/order-cancel";
import { readHistory, readPhone, rememberOrder, rememberPhone, serverNow, syncServerClock, writeHistory, type HistoryEntry } from "@/lib/order-history";
import { availableOf, refreshStock, SHOW_LEFT_AT, useStock } from "@/lib/stock";
import { useApp } from "./AppContext";
import { BagIcon, CheckIcon, CloseIcon, CopyIcon, DineIcon, MessageIcon, MinusIcon, PlusIcon, TelegramIcon, TrashIcon } from "./icons";
import styles from "./Cart.module.css";

/**
 * Ordering: dishes go into the cart → "Order" → table number → "Confirm".
 * The order is saved on the server and sent to the kitchen phone by SMS (via
 * the SMS provider configured on the server). If that SMS can't go out, the
 * guest is told so and can send the same text from their own phone.
 */

type Phase = "cart" | "table" | "done";
type Channel = "sms" | "telegram";
type Result = {
  order: { id: number; number: number; table: string; total: number; unpriced: number; createdAt: number };
  channel: Channel;
  /** Delivery status of the chosen channel (SMS or Telegram bot). */
  sms: "sent" | "failed" | "not_configured" | "pending";
  text: string;
  /** The server's clock when it answered. */
  now?: number;
  /** This order's request id (only this browser knows it). */
  requestId?: string;
};

/** Time left to cancel, "2:05". */
const left = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Tables 1–14 only: no 0, signs, decimals, letters, leading zeros or empty input. */
const isTable = (value: string) => /^[1-9]\d?$/.test(value) && Number(value) <= restaurant.tables;

/** Optional phone: 8–15 digits, an optional leading +, spaces/dashes allowed. */
const isPhone = (value: string) => /^\+?[\d\s()-]+$/.test(value) && /^\d{8,15}$/.test(value.replace(/\D/g, ""));

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * SMS order the server confirmed and saved, sent from the guest's own SMS app
 * (no SMS provider on the server) — shown as "Your order has been accepted!".
 * A failed or still-pending delivery is never shown as a success.
 */
const receivedBySms = (channel: string | undefined, status: string) => channel !== "telegram" && status === "not_configured";

/**
 * Is this connection the restaurant Wi-Fi? Asked when "Order" is pressed. If the
 * check itself can't be made (offline), the order step opens anyway — the server
 * checks the order again, so nothing slips through.
 */
async function onRestaurantWifi(): Promise<boolean> {
  try {
    const response = await fetch("/api/orders/network", { cache: "no-store" });
    if (!response.ok) return true;
    return ((await response.json()) as { allowed?: boolean }).allowed !== false;
  } catch {
    return true;
  }
}

function newRequestId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** sms: link with the text filled in (iOS expects "&body=", everyone else "?body="). */
function smsLink(body: string): string {
  const ios =
    typeof navigator !== "undefined" &&
    (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
  return `sms:${restaurant.orderPhone}${ios ? "&" : "?"}body=${encodeURIComponent(body)}`;
}

/**
 * Floating cart button — hidden while the cart is empty, except while one of this device's orders can
 * still be cancelled (3 minutes): the cart sheet lists it with "Cancel order", also after a reload.
 */
export function CartButton({ onOpen }: { onOpen: () => void }) {
  const { t } = useApp();
  const { count, ready } = useCart();
  const [cancellable, setCancellable] = useState(false);
  useEffect(() => {
    if (count > 0) return;
    const check = () => setCancellable(readHistory().some((e) => cancelState(e, serverNow()) === "window"));
    const first = setTimeout(check, 0);
    const timer = setInterval(check, 5000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [count]);
  if (!ready || (count === 0 && !cancellable)) return null;
  return (
    <button type="button" className={styles.fab} onClick={onOpen} aria-label={t.cart.open(count)}>
      <BagIcon size={21} />
      <span className={styles.fabLabel}>{t.cart.button}</span>
      {count > 0 && <span className={styles.fabCount}>{count > 99 ? "99+" : count}</span>}
    </button>
  );
}

function TotalRow({ items }: { items: readonly CartItem[] }) {
  const { t } = useApp();
  const { amount, unpriced } = orderTotal(items);
  return (
    <div className={styles.total}>
      <div className={styles.totalRow}>
        <span>{t.cart.total}</span>
        <span className={styles.totalValue}>
          {unpriced === items.length ? t.cart.totalByStaff : formatPrice(amount)}
        </span>
      </div>
      {unpriced > 0 && unpriced < items.length && <p className={styles.totalNote}>{t.cart.partialTotal}</p>}
    </div>
  );
}

/** "₩12,000 × 2 = ₩24,000", "₩2,500 / ₩3,500" (size-dependent) or nothing (no price yet). */
function LinePrice({ item }: { item: CartItem }) {
  const unit = unitPrice(item.dish);
  if (unit !== null) {
    return (
      <span className={styles.linePrice}>
        {formatPrice(unit)} × {item.qty} = <strong>{formatPrice(unit * item.qty)}</strong>
      </span>
    );
  }
  const label = priceLabel(item.dish);
  return label ? <span className={styles.linePrice}>{label}</span> : null;
}

export function CartSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, lang } = useApp();
  const { items, changeQty, clear } = useCart();
  const stock = useStock();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [phase, setPhase] = useState<Phase>("cart");
  const [table, setTable] = useState("");
  const [channel, setChannel] = useState<Channel | null>(null); // the guest always chooses: SMS or Telegram bot (never preselected)
  const [orderType, setOrderType] = useState<OrderType | null>(null); // dine-in (tables 1–12) or takeaway (13–14), chosen by the guest
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [copied, setCopied] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null); // the order being cancelled
  const [cancelNote, setCancelNote] = useState<{ text: string; ok: boolean } | null>(null); // "Order #n was cancelled" (or why not)
  const [now, setNow] = useState(0); // the server's time, ticking while an order can still be cancelled
  const [phone, setPhone] = useState(""); // optional, remembered on this device for 2 hours
  const [history, setHistory] = useState<HistoryEntry[]>([]); // this device's orders, last 2 days
  const [checking, setChecking] = useState(false); // restaurant Wi-Fi check after "Order"
  const smsOpened = useRef<string | null>(null); // the order whose SMS app was already opened
  const sending = useRef(false); // blocks a second Confirm (or Cancel) while one is on its way
  const requestId = useRef<string | null>(null); // one per order: a retried Confirm can't order twice

  // Start over at the item list every time the sheet opens (adjusted during render).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setHistory(readHistory()); // this device's orders from the last 2 days
      setPhone(readPhone()); // empty once its 2 hours are over
    }
    if (open && phase !== "done") {
      setPhase("cart");
      setError(null);
      setCancelNote(null);
      setChannel(null);
    }
  }
  if (items.length === 0 && phase === "table") setPhase("cart");

  const timeFormat = useMemo(
    () => new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: restaurant.timeZone }),
    [lang],
  );

  // On open: fresh statuses for this device's recent orders from the server.
  useEffect(() => {
    if (!open) return;
    const saved = readHistory();
    if (saved.length === 0) return;
    let cancelled = false;
    fetch("/api/orders/status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestIds: saved.map((e) => e.requestId) }),
    })
      .then((r) => (r.ok ? (r.json() as Promise<{ orders: HistoryEntry[]; now?: number }>) : null))
      .then((data) => {
        if (cancelled || !data) return;
        syncServerClock(data.now);
        setNow(serverNow());
        // The server only reports the last 2 days: anything it no longer knows is dropped.
        const byId = new Map(data.orders.map((o) => [o.requestId, o]));
        const next = saved.filter((e) => byId.has(e.requestId)).map((e) => ({ ...e, ...byId.get(e.requestId)! }));
        writeHistory(next);
        setHistory(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  // A one-second clock while one of this device's orders may still be cancelled (3 minutes from the
  // server's order time — reloading the page doesn't give more time).
  const watching = open && [...(result ? [result.order.createdAt] : []), ...history.map((e) => e.createdAt)].some((at) => at + CANCEL_WINDOW_MS > now);
  useEffect(() => {
    if (!watching) return;
    const tick = () => setNow(serverNow());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [watching]);

  // Mirror `open` onto the native <dialog>.
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      el.scrollTop = 0;
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  // Escape closes through the parent so state stays in sync.
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    const onCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    el.addEventListener("cancel", onCancel);
    return () => el.removeEventListener("cancel", onCancel);
  }, [onClose]);

  const tableNo = table.trim();

  const toTable = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (checking) return;
    setError(null);
    setCancelNote(null);
    setChecking(true);
    const allowed = await onRestaurantWifi();
    setChecking(false);
    if (!allowed) {
      setError(t.cart.wifiOnly);
      return;
    }
    requestId.current = newRequestId(); // a new order (the cart may have changed)
    setOrderType(isTable(tableNo) ? orderTypeOf(tableNo) : null); // a remembered table keeps its own type
    setPhase("table");
  };

  // Enter in the table field: never pick a channel for the guest — ask.
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!sending.current) setError(t.cart.chooseChannel);
  };

  // The guest taps "SMS" or "Telegram Bot": the order is sent right away with that choice.
  const send = (chosen: Channel) => {
    if (sending.current) return;
    if (!orderType) {
      setError(t.cart.chooseType);
      return;
    }
    // Dine-in = tables 1–12, takeaway = 13–14: never a table of the other type.
    if (orderType === "takeaway" ? !tablesOf("takeaway").includes(tableNo) : !isTable(tableNo)) {
      setError(orderType === "takeaway" ? t.cart.takeawayPick : t.cart.dineInInvalid);
      return;
    }
    if (orderTypeOf(tableNo) !== orderType) {
      setError(t.cart.takeawayOnly);
      return;
    }
    if (phone.trim() && !isPhone(phone.trim())) {
      setError(t.cart.phoneInvalid);
      return;
    }
    setChannel(chosen);
    void placeOrder(chosen);
  };

  // One request id per order: pressing Confirm twice, or "Send again" after a failed
  // Telegram attempt, never creates a second order or sends a second message.
  const chooseType = (type: OrderType) => {
    setOrderType(type);
    setError(null);
    // keep the table only if it belongs to the chosen type
    setTable((current) => (isTable(current.trim()) && orderTypeOf(current.trim()) === type ? current : ""));
  };

  const placeOrder = async (chosen: Channel) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    requestId.current ??= newRequestId();
    const id = requestId.current;
    const body = JSON.stringify({
      requestId: id,
      table: tableNo,
      orderType: orderTypeOf(tableNo),
      lang,
      channel: chosen,
      phone: phone.trim() || undefined,
      items: items.map(({ dish, qty }) => ({ id: dish.id, qty })),
    });
    try {
      // A phone with Wi-Fi and mobile data on may send one request over mobile data
      // (refused: it isn't the restaurant Wi-Fi). Try again a moment later — the same
      // request id, so a retry can never create a second order.
      let response = await fetch("/api/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body });
      for (let retry = 0; response.status === 403 && retry < 2; retry++) {
        const code = ((await response.clone().json().catch(() => ({}))) as { error?: string }).error;
        if (code !== "wifi_required") break;
        await wait(1500);
        response = await fetch("/api/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body });
      }
      if (!response.ok) {
        const failure = (await response.json().catch(() => ({}))) as { error?: string; items?: { id: string; available: number }[] };
        const code = failure.error;
        if (code === "out_of_stock") {
          // Nothing was ordered: say which dishes are short and how many are left.
          const short = (failure.items ?? []).map(({ id, available }) => {
            const name = items.find((i) => i.dish.id === id)?.dish.name[lang] ?? id;
            return `${name} — ${available > 0 ? t.cart.onlyLeft(available) : t.cart.soldOut}`;
          });
          setError(t.cart.outOfStock(short.join(", ")));
          void refreshStock();
          return;
        }
        const messages: Record<string, string> = {
          invalid_table: t.cart.tableUnknown,
          invalid_table_type: t.cart.wrongType,
          wifi_required: t.cart.wifiOnly,
          invalid_phone: t.cart.phoneInvalid,
          rate_limited: t.cart.tooMany,
        };
        setError((code && messages[code]) || t.cart.failed);
        return;
      }
      let data = (await response.json()) as Result;
      // "pending": an earlier press of this order is being sent right now (its reply was
      // lost, e.g. while the phone switched networks). Wait for that outcome instead of
      // reporting it as not sent — the same request id never sends a second message.
      for (let attempt = 0; data.sms === "pending" && attempt < 8; attempt++) {
        await wait(1500);
        const again = await fetch("/api/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body });
        if (!again.ok) break;
        data = (await again.json()) as Result;
      }
      syncServerClock(data.now);
      setNow(serverNow());
      setResult({ ...data, requestId: id ?? undefined });
      setCopied(false);
      setPhase("done");
      trackOrder(id); // so "Your order has been accepted" can reach this device
      void refreshStock(); // the order took from the stock
      rememberPhone(phone.trim());
      setHistory(
        rememberOrder({
          requestId: id,
          number: data.order.number,
          table: data.order.table,
          total: data.order.total,
          unpriced: data.order.unpriced,
          createdAt: data.order.createdAt,
          channel: data.channel,
          status: data.sms,
          items: items.map(({ dish, qty }) => ({ name: dish.name.uz, qty })),
        }),
      );
      if (data.sms === "sent") clear(); // delivered: the cart is done
      // Direct SMS: open the phone's SMS app with the order filled in, once per order
      // (the guest taps Send; a web page can't send an SMS by itself).
      else if (data.channel === "sms" && data.sms !== "pending" && smsOpened.current !== id) {
        smsOpened.current = id;
        // A link click (not a page navigation), so the menu stays open behind the SMS app.
        const link = document.createElement("a");
        link.href = smsLink(data.text);
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
    } catch {
      setError(t.cart.offline);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const copyText = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.text);
      setCopied(true);
    } catch {
      // Clipboard blocked — the text stays visible and selectable.
    }
  };

  // "Cancel order" (SMS and Telegram orders alike): the server decides — within 3 minutes of the order
  // once the kitchen has it. SMS order: the tap itself opened the guest's SMS app with the cancellation
  // (see CancelControl); Telegram order: the server's bot tells the kitchen. Later it's refused. The
  // dishes stay in the cart unless it was already cleared.
  const cancelOrder = async (target: { requestId: string; number: number }, viaSms: boolean, e?: { preventDefault(): void }) => {
    if (sending.current) {
      e?.preventDefault(); // one at a time: no second SMS app either
      return;
    }
    const onResult = requestId.current === target.requestId && result !== null;
    sending.current = true;
    setCancelling(target.requestId);
    setError(null);
    setCancelNote(null);
    const fail = (text: string) => (onResult ? setError(text) : setCancelNote({ text, ok: false }));
    try {
      const response = await fetch("/api/orders", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: target.requestId }),
        keepalive: true, // completes while the SMS app is in front
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string; changed?: boolean; kitchen?: string | null; text?: string | null; via?: string | null };
      if (response.status === 409 && data.error === "too_late") {
        fail(t.cart.tooLate);
        return;
      }
      // 404: the server has no such order, so there is nothing left to send either.
      if (!response.ok && response.status !== 404) {
        fail(t.cart.cancelFailed);
        return;
      }
      let note = t.cart.cancelled(target.number);
      if (data.changed && data.via === "telegram" && data.kitchen === "sent") note = t.cart.cancelledTelegram(target.number);
      else if (data.changed && viaSms) note = t.cart.cancelledSms(target.number);
      setCancelNote({ text: note, ok: true });
      setHistory((h) => {
        const next = h.map((e) => (e.requestId === target.requestId ? { ...e, status: "cancelled" } : e));
        writeHistory(next);
        return next;
      });
      if (onResult) {
        setResult(null);
        requestId.current = null;
        setPhase("cart");
      }
    } catch {
      fail(t.cart.offline);
    } finally {
      sending.current = false;
      setCancelling(null);
    }
  };

  /** The result screen's "Cancel order" (with the time left), or — once 3 minutes have passed — why not. */
  const cancelButton = (r: Result) => {
    const state = cancelState({ channel: r.channel, status: r.sms, createdAt: r.order.createdAt }, now);
    if (state === "closed") return null;
    if (state === "late") return <p className={styles.cancelLate}>{t.cart.tooLate}</p>;
    const busyHere = Boolean(r.requestId) && cancelling === r.requestId;
    const sms = r.channel !== "telegram" && state === "window" ? cancelMessage(r.order.number, r.order.table) : null;
    return (
      <CancelControl
        className={styles.cancel}
        sms={sms}
        onCancel={(e) => (r.requestId ? void cancelOrder({ requestId: r.requestId, number: r.order.number }, Boolean(sms), e) : e.preventDefault())}
        disabled={Boolean(cancelling) || busy}
        busy={busyHere}
      >
        {busyHere ? t.cart.cancelling : t.cart.cancelOrder}
        {!busyHere && state === "window" && now > 0 && <span className={styles.cancelLeft}>{left(r.order.createdAt + CANCEL_WINDOW_MS - now)}</span>}
      </CancelControl>
    );
  };

  const finish = () => {
    clear();
    setTable("");
    setResult(null);
    requestId.current = null;
    setPhase("cart");
    onClose();
  };

  const title =
    phase === "table"
      ? t.cart.tableTitle
      : phase === "done" && result
        ? `${t.cart.orderNumber(result.order.number)} · ${timeFormat.format(result.order.createdAt)}`
        : t.cart.title;

  return (
    <dialog
      ref={dialogRef}
      className={styles.sheet}
      aria-labelledby="cart-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose(); // tap on the backdrop
      }}
    >
      <div className={styles.panel}>
        <header className={styles.head}>
          <h2 id="cart-title" className={styles.title}>
            {title}
          </h2>
          <button type="button" className={styles.close} aria-label={t.close} onClick={onClose}>
            <CloseIcon size={22} />
          </button>
        </header>

        {phase === "cart" && cancelNote !== null && (
          <p className={styles.notice} role={cancelNote.ok ? "status" : "alert"} data-tone={cancelNote.ok ? undefined : "warn"}>
            {cancelNote.ok ? <CheckIcon size={17} /> : <MessageIcon size={17} />}
            {cancelNote.text}
          </p>
        )}

        {phase === "done" && result ? (
          <div className={styles.flow} role="status">
            {result.channel !== "telegram" && (receivedBySms(result.channel, result.sms) || result.sms === "sent") ? (
              // SMS order accepted at once: sent by the server, or by the guest's SMS app (already opened).
              <>
                <div className={styles.sentIcon} aria-hidden="true">
                  <CheckIcon size={30} />
                </div>
                <p className={styles.resultTitle}>{t.cart.received}</p>
                <p className={styles.thanks}>{t.cart.thanks}</p>
                <p className={styles.sentHint}>
                  {result.sms === "sent"
                    ? orderTypeOf(result.order.table) === "takeaway"
                      ? t.cart.takeawaySentHint(result.order.table)
                      : t.cart.sentHint(result.order.table)
                    : t.cart.smsDirectHint(restaurant.phoneDisplay)}
                </p>
              </>
            ) : result.sms === "sent" ? (
              <>
                <div className={styles.sentIcon} aria-hidden="true">
                  <CheckIcon size={30} />
                </div>
                <p className={styles.resultTitle}>{t.cart.sentTitle}</p>
                <p className={styles.sentHint}>
                  {orderTypeOf(result.order.table) === "takeaway"
                    ? t.cart.takeawaySentHint(result.order.table)
                    : t.cart.sentHint(result.order.table)}
                </p>
              </>
            ) : (
              <>
                <div className={`${styles.sentIcon} ${styles.warnIcon}`} aria-hidden="true">
                  <MessageIcon size={28} />
                </div>
                <p className={styles.resultTitle}>{t.cart.savedTitle}</p>
                <p className={styles.sentHint}>
                  {result.channel !== "telegram"
                    ? result.sms === "not_configured"
                      ? t.cart.smsDirectHint(restaurant.phoneDisplay)
                      : t.cart.savedHint(restaurant.phoneDisplay)
                    : result.sms === "not_configured"
                      ? t.cart.telegramOff
                      : t.cart.savedHintTelegram}
                </p>
              </>
            )}
            <div className={styles.fallback}>
              <pre className={styles.message}>{result.text}</pre>
              {result.sms !== "sent" && (
                <button type="button" className={styles.copyBtn} onClick={copyText} aria-live="polite">
                  {copied ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
                  {copied ? t.cart.copied : t.cart.copy}
                </button>
              )}
            </div>
            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
            <div className={styles.footer}>
              {result.sms !== "sent" && (
                <div className={styles.actions}>
                  {/* Telegram only: try the bot again (same order — never a second message). */}
                  {result.channel === "telegram" && result.sms !== "not_configured" && (
                    <button
                      type="button"
                      className={styles.primary}
                      onClick={() => void placeOrder("telegram")}
                      disabled={busy || Boolean(cancelling)}
                      aria-busy={busy || undefined}
                    >
                      <TelegramIcon size={19} />
                      {busy ? t.cart.sending : t.cart.retryTelegram}
                    </button>
                  )}
                  {cancelButton(result)}
                </div>
              )}
              {result.sms === "sent" ? (
                // Delivered: "Cancel order" (3 minutes) next to "Done".
                <div className={styles.actions}>
                  <button type="button" className={styles.primary} onClick={finish} disabled={Boolean(cancelling) || busy}>
                    <CheckIcon size={18} />
                    {t.cart.done}
                  </button>
                  {cancelButton(result)}
                </div>
              ) : (
                <button type="button" className={styles.ghost} onClick={finish} disabled={Boolean(cancelling) || busy}>
                  <CheckIcon size={18} />
                  {t.cart.done}
                </button>
              )}
            </div>
          </div>
        ) : items.length === 0 ? (
          <div className={styles.empty}>
            <BagIcon size={34} />
            <p className={styles.emptyTitle}>{t.cart.empty}</p>
            <p className={styles.emptyHint}>{t.cart.emptyHint}</p>
            <RecentOrders entries={history} now={now} cancelling={cancelling} onCancel={cancelOrder} />
          </div>
        ) : phase === "cart" ? (
          <form onSubmit={toTable}>
            <ul className={styles.lines}>
              {items.map((item) => {
                const { dish, qty } = item;
                const available = availableOf(stock, dish.id); // null = no limit
                return (
                  <li key={dish.id} className={styles.line}>
                    <div className={styles.lineText}>
                      <span className={styles.lineName} lang="uz">
                        {dish.name.uz}
                      </span>
                      {lang !== "uz" && (
                        <span className={styles.lineAlt} lang={lang}>
                          {dish.name[lang]}
                        </span>
                      )}
                      <LinePrice item={item} />
                      <StockNote dishId={dish.id} />
                    </div>
                    <div className={styles.qty}>
                      {/* −1 each press; the dish leaves the cart only when its quantity reaches 0. */}
                      <button type="button" aria-label={t.cart.decrease} onClick={() => changeQty(dish.id, qty - 1)}>
                        <MinusIcon size={16} />
                      </button>
                      <span className={styles.qtyValue} aria-live="polite">
                        {qty}
                      </span>
                      <button
                        type="button"
                        aria-label={available !== null && qty >= available ? t.cart.noMore : t.cart.increase}
                        disabled={available !== null && qty >= available}
                        onClick={() => changeQty(dish.id, qty + 1)}
                      >
                        <PlusIcon size={16} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
            <div className={styles.footer}>
              <TotalRow items={items} />
              <button type="submit" className={styles.primary} disabled={checking} aria-busy={checking || undefined}>
                {checking ? t.cart.checkingWifi : t.cart.order}
              </button>
              <button type="button" className={styles.ghost} onClick={clear}>
                <TrashIcon size={16} />
                {t.cart.clear}
              </button>
            </div>
            <RecentOrders entries={history} now={now} cancelling={cancelling} onCancel={cancelOrder} />
          </form>
        ) : (
          <form
            className={styles.flow}
            onSubmit={submit}
            noValidate
            onKeyDown={(e) => {
              // Enter / the keyboard's "Done": close the keyboard and ask — never pick SMS or Telegram for the guest.
              if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement)) return;
              e.preventDefault();
              e.target.blur();
              if (!sending.current) setError(t.cart.chooseChannel);
            }}
          >
            {/* Dine-in (tables 1–12) or takeaway (tables 13–14) — the guest chooses. */}
            <div className={styles.typeField} role="radiogroup" aria-labelledby="cart-type">
              <span id="cart-type" className={styles.flowHint}>
                {t.cart.orderTypeTitle}
              </span>
              <div className={styles.typeOptions}>
                {(["dine_in", "takeaway"] as const).map((type) => (
                  <button
                    key={type}
                    type="button"
                    role="radio"
                    aria-checked={orderType === type}
                    className={styles.typeOption}
                    data-kind={type}
                    data-active={orderType === type || undefined}
                    onClick={() => chooseType(type)}
                    disabled={busy}
                  >
                    {type === "dine_in" ? <DineIcon size={22} /> : <BagIcon size={22} />}
                    <span className={styles.typeText}>
                      <strong>{type === "dine_in" ? t.cart.dineIn : t.cart.takeaway}</strong>
                      <small>{type === "dine_in" ? t.cart.dineInHint : t.cart.takeawayHint}</small>
                    </span>
                  </button>
                ))}
              </div>
            </div>
            {orderType === "dine_in" && (
              <label className={styles.tableField}>
                <span className={styles.flowHint}>{t.cart.tableHint}</span>
                <input
                  className={styles.tableInput}
                  value={table}
                  onChange={(e) => {
                    setTable(e.target.value.slice(0, 4)); // kept as typed: anything but 1–12 is rejected with a message
                    setError(null);
                  }}
                  placeholder={`${t.cart.tablePlaceholder} (1–12)`}
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  enterKeyHint="done"
                  autoFocus
                  aria-label={t.cart.tableTitle}
                  aria-invalid={
                    [t.cart.tableInvalid, t.cart.tableUnknown, t.cart.dineInInvalid, t.cart.takeawayOnly].includes(error ?? "") ||
                    undefined
                  }
                />
              </label>
            )}
            {orderType === "takeaway" && (
              <div className={styles.typeField} role="radiogroup" aria-labelledby="cart-takeaway">
                <span id="cart-takeaway" className={styles.flowHint}>
                  {t.cart.takeawayPick}
                </span>
                <div className={styles.takeawayTables}>
                  {tablesOf("takeaway").map((n) => (
                    <button
                      key={n}
                      type="button"
                      role="radio"
                      aria-checked={tableNo === n}
                      className={styles.takeawayTable}
                      data-active={tableNo === n || undefined}
                      onClick={() => {
                        setTable(n);
                        setError(null);
                      }}
                      disabled={busy}
                    >
                      {t.admin.orders.table(n)}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <label className={styles.phoneField}>
              <span className={styles.flowHint}>{t.cart.phoneLabel}</span>
              <input
                className={styles.phoneInput}
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={phone}
                maxLength={24}
                onChange={(e) => {
                  setPhone(e.target.value);
                  setError(null);
                }}
                placeholder={t.cart.phonePlaceholder}
                aria-invalid={error === t.cart.phoneInvalid || undefined}
              />
              <span className={styles.phoneNote}>{t.cart.phoneNote}</span>
            </label>
            <div className={styles.review}>
              <ul className={styles.reviewList}>
                {items.map(({ dish, qty }) => (
                  <li key={dish.id}>
                    <span lang="uz">{dish.name.uz}</span>
                    <span className={styles.reviewQty}>× {qty}</span>
                  </li>
                ))}
              </ul>
              <TotalRow items={items} />
            </div>
            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
            <div className={styles.channels} role="group" aria-labelledby="cart-channel">
              <p id="cart-channel" className={styles.flowHint}>
                {t.cart.channelTitle}
              </p>
              <div className={styles.channelOptions} data-count={restaurant.orderChannels.length}>
                {restaurant.orderChannels.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={styles.channelSend}
                    data-kind={c}
                    data-active={channel === c || undefined}
                    onClick={() => send(c)}
                    disabled={busy || !orderType || !tableNo}
                    aria-busy={(busy && channel === c) || undefined}
                  >
                    {c === "sms" ? <MessageIcon size={19} /> : <TelegramIcon size={19} />}
                    {busy && channel === c ? t.cart.sending : c === "sms" ? t.cart.viaSms : t.cart.viaTelegram}
                  </button>
                ))}
              </div>
            </div>
            <div className={styles.footer}>
              <p className={styles.confirmNote}>{t.cart.confirmNote}</p>
              <button type="button" className={styles.ghost} onClick={() => setPhase("cart")} disabled={busy}>
                {t.cart.back}
              </button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}

/** "Add to cart" — a round "+" on dish cards, a full-width button in the dish sheet. */
export function AddToCartButton({
  dishId,
  variant = "full",
  className,
}: {
  dishId: string;
  variant?: "full" | "icon" | "stepper";
  className?: string;
}) {
  const { t } = useApp();
  const { add, changeQty, qtyOf, ready } = useCart();
  const [justAdded, setJustAdded] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const qty = ready ? qtyOf(dishId) : 0;
  // Stock set by the admin: null = no limit (as before); 0 = SOLD OUT.
  const available = availableOf(useStock(), dishId);
  const soldOut = available === 0;
  const atLimit = available !== null && qty >= available;

  const onAdd = () => {
    if (atLimit) return;
    add(dishId);
    setJustAdded(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setJustAdded(false), 1100);
  };

  // Menu cards: a compact − qty + on the photo ("−" only once the dish is in the
  // cart; each press is exactly one, and the dish leaves the cart only at 0).
  if (variant === "stepper") {
    if (soldOut && qty === 0) return <span className={`${styles.soldOutPill} ${className ?? ""}`}>{t.cart.soldOut}</span>;
    return (
      <span className={`${styles.stepper} ${className ?? ""}`}>
        {qty > 0 && (
          <>
            <button type="button" className={styles.stepBtn} aria-label={t.cart.decrease} onClick={() => changeQty(dishId, qty - 1)}>
              <MinusIcon size={15} />
            </button>
            <span className={styles.stepQty} aria-live="polite">
              {qty > 99 ? "99+" : qty}
            </span>
          </>
        )}
        <button
          type="button"
          className={styles.stepBtn}
          data-added={justAdded || undefined}
          aria-label={atLimit ? t.cart.noMore : qty > 0 ? t.cart.addOneMore(qty) : t.cart.add}
          disabled={atLimit}
          onClick={onAdd}
        >
          {justAdded ? <CheckIcon size={15} /> : <PlusIcon size={15} />}
        </button>
      </span>
    );
  }

  if (variant === "icon") {
    if (soldOut && qty === 0) return <span className={`${styles.soldOutPill} ${className ?? ""}`}>{t.cart.soldOut}</span>;
    return (
      <button
        type="button"
        className={`${styles.quickAdd} ${className ?? ""}`}
        data-added={justAdded || undefined}
        aria-label={atLimit ? t.cart.noMore : qty > 0 ? t.cart.addOneMore(qty) : t.cart.add}
        disabled={atLimit}
        onClick={onAdd}
      >
        {justAdded ? <CheckIcon size={18} /> : <PlusIcon size={18} />}
        {qty > 0 && (
          <span className={styles.quickCount} aria-hidden="true">
            {qty > 99 ? "99+" : qty}
          </span>
        )}
      </button>
    );
  }

  return (
    <button
      type="button"
      className={`${styles.addBtn} ${className ?? ""}`}
      data-added={justAdded || undefined}
      disabled={atLimit}
      onClick={onAdd}
    >
      {justAdded ? <CheckIcon size={20} /> : <BagIcon size={20} />}
      {justAdded ? t.cart.added : atLimit ? (soldOut ? t.cart.soldOut : t.cart.noMore) : t.cart.add}
      {qty > 0 && !justAdded && <span className={styles.addCount}>{t.cart.inCart(qty)}</span>}
    </button>
  );
}

/**
 * "SOLD OUT", or "Only N left" once 4 or fewer remain; nothing for dishes without a limit.
 * `hideSoldOut` where the add button already says SOLD OUT (menu card, dish sheet).
 */
export function StockNote({ dishId, className, hideSoldOut }: { dishId: string; className?: string; hideSoldOut?: boolean }) {
  const { t } = useApp();
  const available = availableOf(useStock(), dishId);
  if (available === null || available > SHOW_LEFT_AT || (hideSoldOut && available === 0)) return null;
  return (
    <span className={`${styles.stockNote} ${className ?? ""}`} data-soldout={available === 0 || undefined}>
      {available === 0 ? t.cart.soldOut : t.cart.onlyLeft(available)}
    </span>
  );
}

/**
 * This device's orders from the last 2 days (number, time, table, total, status). An order placed in the
 * last 3 minutes (server time) can be cancelled here too — also after the page was reloaded.
 */
/**
 * "Cancel order". For an SMS order the kitchen has, it is the sms: link itself (to the restaurant's
 * phone, with the cancellation filled in): the guest's own tap opens their SMS app — no browser prompt
 * or block, as a page opening it by itself would get — and the same tap cancels the order on the server.
 */
function CancelControl({
  sms,
  className,
  disabled,
  busy,
  onCancel,
  children,
}: {
  sms: string | null;
  className: string;
  disabled: boolean;
  busy: boolean;
  onCancel: (e: { preventDefault(): void }) => void;
  children: ReactNode;
}) {
  if (!sms)
    return (
      <button type="button" className={className} onClick={onCancel} disabled={disabled} aria-busy={busy || undefined}>
        {children}
      </button>
    );
  return (
    <a
      href={smsLink(sms)}
      role="button"
      className={className}
      aria-disabled={disabled || undefined}
      aria-busy={busy || undefined}
      onClick={(e) => (disabled ? e.preventDefault() : onCancel(e))}
    >
      {children}
    </a>
  );
}

function RecentOrders({
  entries,
  now,
  cancelling,
  onCancel,
}: {
  entries: HistoryEntry[];
  now: number;
  cancelling: string | null;
  onCancel: (target: { requestId: string; number: number }, viaSms: boolean, e?: { preventDefault(): void }) => void;
}) {
  const { t, lang } = useApp();
  if (entries.length === 0) return null;
  const label = (e: HistoryEntry) =>
    e.status === "cancelled"
      ? t.cart.historyCancelled
      : e.acceptedAt
        ? t.cart.historyAccepted
        : e.status === "sent"
          ? t.cart.historySent
          : receivedBySms(e.channel, e.status)
            ? t.cart.received
            : t.cart.historySaved;
  return (
    <section className={styles.history} aria-label={t.cart.historyTitle}>
      <h3 className={styles.historyTitle}>{t.cart.historyTitle}</h3>
      <ul className={styles.historyList}>
        {entries.map((e) => (
          <li key={e.requestId} className={styles.historyRow}>
            <span className={styles.historyNo}>#{e.number}</span>
            <span className={styles.historyMeta}>
              {formatStamp(e.createdAt, lang, restaurant.timeZone)} · {t.admin.orders.table(e.table)} ·{" "}
              {orderTypeOf(e.table) === "takeaway" ? t.cart.takeaway : t.cart.dineIn}
              {e.total > 0 ? ` · ${formatPrice(e.total)}${e.unpriced > 0 ? " +" : ""}` : ""}
            </span>
            <span
              className={styles.historyStatus}
              data-status={
                e.acceptedAt && e.status !== "cancelled" ? "accepted" : receivedBySms(e.channel, e.status) ? "sent" : e.status
              }
            >
              {label(e)}
            </span>
            {e.items && e.items.length > 0 && (
              <span className={styles.historyItems} lang="uz">
                {e.items.map((i) => `${i.name} × ${i.qty}`).join(", ")}
              </span>
            )}
            {now > 0 && cancelState(e, now) === "window" && (
              <CancelControl
                className={styles.historyCancel}
                sms={e.channel !== "telegram" ? cancelMessage(e.number, e.table) : null}
                onCancel={(ev) => onCancel({ requestId: e.requestId, number: e.number }, e.channel !== "telegram", ev)}
                disabled={cancelling !== null}
                busy={cancelling === e.requestId}
              >
                {cancelling === e.requestId ? t.cart.cancelling : t.cart.cancelOrder}
                {cancelling !== e.requestId && <span className={styles.cancelLeft}>{left(e.createdAt + CANCEL_WINDOW_MS - now)}</span>}
              </CancelControl>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
