import { unstable_rethrow } from "next/navigation";
import { connection, type NextRequest } from "next/server";
import { isAdminRequest } from "@/server/admin-auth";
import { errorResponse, json } from "@/server/http";
import { tableHistory } from "@/server/orders";

/** Admin: each table's ordered food over the last 10 days, oldest first. */
export async function GET(request: NextRequest) {
  await connection();
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    return json({ days: 10, tables: tableHistory() });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/admin/table-history]", error);
    return errorResponse(503, "unavailable");
  }
}
