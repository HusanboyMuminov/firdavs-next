import { unstable_rethrow } from "next/navigation";
import { connection, type NextRequest } from "next/server";
import { isAdminRequest } from "@/server/admin-auth";
import { errorResponse, json } from "@/server/http";
import { networkStatus } from "@/server/order-access";

/**
 * Guest: may this connection place an order (restaurant Wi-Fi)? Asked when
 * "Order" is pressed so a guest on mobile data learns it at once; the order
 * itself is checked again on the server. A signed-in admin device may order
 * from any network.
 */
export async function GET(request: NextRequest) {
  await connection();
  try {
    return json({ allowed: networkStatus(request).allowed || isAdminRequest(request) });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/orders/network]", error);
    return errorResponse(503, "unavailable");
  }
}
