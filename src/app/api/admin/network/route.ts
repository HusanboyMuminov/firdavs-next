import { isIP } from "node:net";
import { unstable_rethrow } from "next/navigation";
import { connection, type NextRequest } from "next/server";
import { isAdminRequest } from "@/server/admin-auth";
import { errorResponse, isSameOrigin, json, readJson } from "@/server/http";
import { addSavedNetwork, networkEntry, networkSettings, networkStatus, removeSavedNetwork } from "@/server/order-access";

function view(request: NextRequest) {
  const { allowed, ip } = networkStatus(request);
  return { ...networkSettings(), current: ip ? { ip, entry: networkEntry(ip), allowed } : null };
}

/** Admin: which networks may order, and the network this device is on right now. */
export async function GET(request: NextRequest) {
  await connection();
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    return json(view(request));
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/admin/network GET]", error);
    return errorResponse(503, "unavailable");
  }
}

/** Admin (inside the restaurant, on its Wi-Fi): save the current network as the restaurant Wi-Fi. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    const { ip } = networkStatus(request);
    if (!ip) return errorResponse(409, "ip_unknown");
    addSavedNetwork(networkEntry(ip));
    return json(view(request));
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/admin/network POST]", error);
    return errorResponse(503, "unavailable");
  }
}

/** Admin: remove a saved network ({ cidr }). */
export async function DELETE(request: NextRequest) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    const cidr = (await readJson(request, 256))?.cidr;
    if (typeof cidr !== "string" || !isIP(cidr.split("/")[0])) return errorResponse(400, "invalid_request");
    removeSavedNetwork(cidr);
    return json(view(request));
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/admin/network DELETE]", error);
    return errorResponse(503, "unavailable");
  }
}
