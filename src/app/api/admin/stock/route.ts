import { unstable_rethrow } from "next/navigation";
import { connection, type NextRequest } from "next/server";
import { isAdminRequest } from "@/server/admin-auth";
import { errorResponse, isSameOrigin, json, readJson } from "@/server/http";
import { isMenuDish } from "@/server/menu-admin";
import { MAX_STOCK, publicStock, setStock } from "@/server/stock";

/** Admin: current stock of every counted or SOLD OUT dish. */
export async function GET(request: NextRequest) {
  await connection();
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    return json({ stock: publicStock() });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/admin/stock GET]", error);
    return errorResponse(503, "unavailable");
  }
}

/** Admin: { dishId, qty: number | null (null = don't count), soldOut: boolean }. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    const body = await readJson(request);
    const dishId = body?.dishId;
    const qty = body?.qty;
    const soldOut = body?.soldOut;
    if (
      typeof dishId !== "string" ||
      !isMenuDish(dishId) ||
      typeof soldOut !== "boolean" ||
      !(qty === null || (typeof qty === "number" && Number.isInteger(qty) && qty >= 0 && qty <= MAX_STOCK))
    ) {
      return errorResponse(400, "invalid_request");
    }
    return json({ dishId, ...setStock(dishId, qty, soldOut) });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/admin/stock POST]", error);
    return errorResponse(503, "unavailable");
  }
}
