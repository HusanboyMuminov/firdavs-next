import { NextResponse, type NextRequest } from "next/server";
import { clearSessionCookie, currentDevice, revokeDevice } from "@/server/admin-auth";
import { errorResponse, isSameOrigin } from "@/server/http";

type Ctx = { params: Promise<{ id: string }> };

/** Admin: remove a device (it is signed out at once). Removing this device signs it out too. */
export async function DELETE(request: NextRequest, { params }: Ctx) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  try {
    const me = currentDevice(request);
    if (!me) return errorResponse(401, "unauthorized");
    const id = Number((await params).id);
    if (!Number.isInteger(id) || id <= 0) return errorResponse(400, "invalid_request");
    if (!revokeDevice(id)) return errorResponse(404, "not_found");
    const response = NextResponse.json({ ok: true, self: id === me.id }, { headers: { "Cache-Control": "no-store" } });
    if (id === me.id) clearSessionCookie(response, request);
    return response;
  } catch (error) {
    console.error("[api/admin/devices DELETE]", error);
    return errorResponse(503, "unavailable");
  }
}
