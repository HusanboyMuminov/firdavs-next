/**
 * Cancelling a table order — one rule for SMS and Telegram orders, shared by the server (which
 * decides) and the cart (which shows the button). An order the kitchen has can be cancelled within
 * 3 minutes of being placed (the server's time, so reloading the page never resets it); one that
 * never reached the kitchen (its sending failed) can be cancelled any time.
 */
export const CANCEL_WINDOW_MS = 3 * 60_000;

/** The kitchen's cancellation message (SMS from the guest's phone, or the Telegram bot). */
export const cancelMessage = (number: number, table: string) =>
  `BUYURTMA BEKOR QILINMOQDA! Order ID: #${number}. Stol: ${table}. Mijoz buyurtmani bekor qilmoqchi.`;

type OrderState = { channel?: string; status: string; createdAt: number };

/** The kitchen has it: delivered by the server, or an SMS order sent from the guest's own SMS app. */
export const reachedKitchen = (o: Pick<OrderState, "channel" | "status">) =>
  o.status === "sent" || (o.channel !== "telegram" && o.status === "not_configured");

/** "open" = any time (never reached the kitchen), "window" = still within 3 minutes, "late", or "closed". */
export function cancelState(o: OrderState, now: number): "open" | "window" | "late" | "closed" {
  if (o.status === "cancelled" || o.status === "pending") return "closed";
  if (!reachedKitchen(o)) return "open";
  return now <= o.createdAt + CANCEL_WINDOW_MS ? "window" : "late";
}
