import { after, type NextRequest } from "next/server";
import { isLocale } from "@/i18n/config";
import { restaurant } from "@/data/restaurant";
import { formatPrice } from "@/lib/format";
import { isOrderType, orderTypeOf } from "@/lib/order-type";
import { isAdminRequest } from "@/server/admin-auth";
import { clientIp, createRateLimiter, errorResponse, isSameOrigin, json, readJson } from "@/server/http";
import { notifyAdmins } from "@/server/notify";
import { orderIpAllowed } from "@/server/order-access";
import {
  cancelOrder,
  createOrder,
  deliverOrder,
  isTableNumber,
  orderExists,
  orderText,
  parseItems,
  parsePhone,
  purgeExpiredContacts,
} from "@/server/orders";
import { OutOfStockError } from "@/server/stock";

// Per IP (guests on the restaurant Wi-Fi share one); repeated presses of one order don't count twice.
const limiter = createRateLimiter(20, 10 * 60_000);
const cancelLimiter = createRateLimiter(30, 10 * 60_000);
const REQUEST_ID = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * Places a table order: { requestId, table, orderType?, lang, channel: "sms" | "telegram", phone?, items: [{ id, qty }] }.
 * Stored first (with its daily number #N), then sent to the kitchen by SMS or the Telegram bot.
 * The response says honestly whether it went out: "sent" | "failed" | "not_configured".
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  const body = await readJson(request, 8192);
  const requestId = body?.requestId;
  const table = body?.table;
  const lang = body?.lang;
  const lines = parseItems(body?.items);
  const channel: unknown = body?.channel ?? "sms"; // the guest's choice: "sms" | "telegram"
  const phone = parsePhone(body?.phone); // optional; kept 2 hours
  if (
    typeof requestId !== "string" ||
    !REQUEST_ID.test(requestId) ||
    !isLocale(lang) ||
    !lines ||
    (channel !== "sms" && channel !== "telegram") ||
    !restaurant.orderChannels.includes(channel) // SMS ordering is paused (restaurant.orderChannels)
  ) {
    return errorResponse(400, "invalid_request");
  }
  if (phone === undefined) return errorResponse(400, "invalid_phone");
  if (!isTableNumber(table)) return errorResponse(400, "invalid_table"); // tables 1–14 only
  // Dine-in = tables 1–12, takeaway = 13–14: a type that doesn't match the table is refused.
  // (Older pages send no type; it then follows from the table.)
  const orderType: unknown = body?.orderType;
  if (orderType !== undefined && (!isOrderType(orderType) || orderType !== orderTypeOf(table))) {
    return errorResponse(400, "invalid_table_type");
  }
  // Ordering only from the restaurant Wi-Fi (checked here on the server; browsing is never restricted).
  // A signed-in admin device (its own revocable token, checked on the server) may order from any network.
  if (!orderIpAllowed(request) && !isAdminRequest(request)) return errorResponse(403, "wifi_required");

  try {
    purgeExpiredContacts();
    if (!orderExists(requestId) && !limiter.take(clientIp(request))) return errorResponse(429, "rate_limited");
    const { order, duplicate } = createOrder({ requestId, table, lines, lang, channel, phone });
    if (order.smsStatus === "cancelled") return errorResponse(409, "cancelled"); // never sent again
    let sms = order.smsStatus;
    if (!duplicate || sms === "failed") {
      sms = await deliverOrder(order);
      if (!duplicate) {
        const items = order.lines.reduce((n, l) => n + l.qty, 0);
        after(() =>
          notifyAdmins({ kind: "order", id: order.id, number: order.number, table: order.table, items, total: formatPrice(order.total) }),
        );
      }
    }
    return json(
      {
        order: {
          id: order.id,
          number: order.number,
          table: order.table,
          total: order.total,
          unpriced: order.unpriced,
          createdAt: order.createdAt,
        },
        channel: order.channel,
        sms, // delivery status of the chosen channel
        text: orderText(order),
        now: Date.now(), // the server's clock, for the 3-minute cancel window

      },
      duplicate ? 200 : 201,
    );
  } catch (error) {
    // Not enough of a counted dish (or it's SOLD OUT): nothing was saved; say which and how many are left.
    if (error instanceof OutOfStockError) return json({ error: "out_of_stock", items: error.items }, 409);
    console.error("[api/orders]", error);
    return errorResponse(503, "unavailable");
  }
}

/**
 * The guest cancels their order: { requestId } (only their browser knows it). SMS and Telegram orders
 * alike: within 3 minutes of being placed once the kitchen has it (then the server tells the kitchen once,
 * "via" the order's own channel — "kitchen": "sent", or "failed"/"not_configured" if it couldn't), any
 * time if it never reached the kitchen.
 * Later: 409 "too_late", nothing sent. A cancelled order is never sent to the kitchen afterwards.
 */
export async function DELETE(request: NextRequest) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  const requestId = (await readJson(request, 1024))?.requestId;
  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return errorResponse(400, "invalid_request");
  if (!cancelLimiter.take(clientIp(request))) return errorResponse(429, "rate_limited");

  try {
    const result = await cancelOrder(requestId);
    if (result === "not_found") return errorResponse(404, "not_found");
    if (result === "not_cancellable") return errorResponse(409, "not_cancellable");
    if (result === "too_late") return errorResponse(409, "too_late");
    const { order, changed, kitchen, text, via = null } = result;
    if (changed) after(() => notifyAdmins({ kind: "cancel", id: order.id, number: order.number, table: order.table }));
    return json({ order: { id: order.id, number: order.number }, cancelled: true, changed, kitchen, text, via });
  } catch (error) {
    console.error("[api/orders]", error);
    return errorResponse(503, "unavailable");
  }
}
