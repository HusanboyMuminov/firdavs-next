import { unstable_rethrow } from "next/navigation";
import { type NextRequest } from "next/server";
import { isAdminRequest } from "@/server/admin-auth";
import { errorResponse, isSameOrigin, json } from "@/server/http";
import { acceptOrder } from "@/server/orders";

/**
 * Admin or the kitchen's signed-in device: accept an order. The guest gets one
 * in-app notice ("Your order has been accepted"); accepting again changes nothing.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    const id = Number((await params).id);
    if (!Number.isInteger(id) || id < 1) return errorResponse(400, "invalid_request");
    const result = acceptOrder(id);
    if (result === "not_found") return errorResponse(404, "not_found");
    if (result === "cancelled") return errorResponse(409, "cancelled");
    if (result === "not_delivered") return errorResponse(409, "not_delivered");
    return json({ id, acceptedAt: result.order.acceptedAt, alreadyAccepted: !result.changed });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/admin/orders/accept]", error);
    return errorResponse(503, "unavailable");
  }
}
