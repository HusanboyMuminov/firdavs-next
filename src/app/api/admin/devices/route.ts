import { unstable_rethrow } from "next/navigation";
import { connection, type NextRequest } from "next/server";
import { currentDevice, listDevices, MAX_DEVICES } from "@/server/admin-auth";
import { errorResponse, json } from "@/server/http";

/** Admin: the signed-in devices (max 5) and which one this is. */
export async function GET(request: NextRequest) {
  await connection();
  try {
    const me = currentDevice(request);
    if (!me) return errorResponse(401, "unauthorized");
    return json({ devices: listDevices(), current: me.id, max: MAX_DEVICES });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/admin/devices]", error);
    return errorResponse(503, "unavailable");
  }
}
