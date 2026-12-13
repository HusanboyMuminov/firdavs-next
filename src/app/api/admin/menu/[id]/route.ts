import { unstable_rethrow } from "next/navigation";
import { type NextRequest } from "next/server";
import { isAdminRequest } from "@/server/admin-auth";
import { errorResponse, isSameOrigin, json, readJson } from "@/server/http";
import { deleteMenuItem, restoreMenuItem, setMenuActive } from "@/server/menu-admin";

type Params = { params: Promise<{ id: string }> };

/** Admin: delete a dish (past orders keep their own copy of it). */
export async function DELETE(request: NextRequest, { params }: Params) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    return (await deleteMenuItem((await params).id)) ? json({ ok: true }) : errorResponse(404, "not_found");
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/admin/menu DELETE]", error);
    return errorResponse(503, "unavailable");
  }
}

/** Admin: { action: "activate" | "deactivate" | "restore" }. */
export async function POST(request: NextRequest, { params }: Params) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    const id = (await params).id;
    const action = (await readJson(request))?.action;
    const done =
      action === "restore" ? restoreMenuItem(id) : action === "activate" || action === "deactivate" ? setMenuActive(id, action === "activate") : null;
    if (done === null) return errorResponse(400, "invalid_request");
    return done ? json({ ok: true }) : errorResponse(404, "not_found");
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/admin/menu POST action]", error);
    return errorResponse(503, "unavailable");
  }
}
