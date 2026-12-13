import { type NextRequest } from "next/server";
import { createRateLimiter, clientIp, errorResponse, isSameOrigin, json, readJson } from "@/server/http";
import { guestOrders } from "@/server/orders";

const limiter = createRateLimiter(120, 10 * 60_000);
const REQUEST_ID = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * Guest: the status of their own recent orders, by the request ids only their
 * browser knows ({ requestIds }). Orders older than 2 days are not returned.
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  if (!limiter.take(clientIp(request))) return errorResponse(429, "rate_limited");
  const ids = (await readJson(request, 4096))?.requestIds;
  if (!Array.isArray(ids) || ids.length > 50 || !ids.every((id) => typeof id === "string" && REQUEST_ID.test(id))) {
    return errorResponse(400, "invalid_request");
  }
  try {
    return json({ orders: guestOrders(ids as string[]), now: Date.now() }); // now: the server's clock (cancel window)
  } catch (error) {
    console.error("[api/orders/status]", error);
    return errorResponse(503, "unavailable");
  }
}
