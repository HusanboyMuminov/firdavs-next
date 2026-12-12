import { type NextRequest } from "next/server";
import { clientIp, createRateLimiter, errorResponse, isSameOrigin, json, readJson } from "@/server/http";
import { guestNotifications } from "@/server/orders";

// Guests on the restaurant Wi-Fi share one IP and the app checks while an order is open.
const limiter = createRateLimiter(1500, 10 * 60_000);
const REQUEST_ID = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * Guest: in-app notices for their own orders ({ requestIds } — ids only their
 * browser knows), from the last 10 days.
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  if (!limiter.take(clientIp(request))) return errorResponse(429, "rate_limited");
  const ids = (await readJson(request, 8192))?.requestIds;
  if (!Array.isArray(ids) || ids.length > 50 || !ids.every((id) => typeof id === "string" && REQUEST_ID.test(id))) {
    return errorResponse(400, "invalid_request");
  }
  try {
    return json({ notifications: guestNotifications(ids as string[]) });
  } catch (error) {
    console.error("[api/notifications]", error);
    return errorResponse(503, "unavailable");
  }
}
