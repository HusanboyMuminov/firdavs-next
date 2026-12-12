import { unstable_rethrow } from "next/navigation";
import { type NextRequest } from "next/server";
import { gallery } from "@/data/gallery";
import { isAdminRequest } from "@/server/admin-auth";
import { errorResponse, isSameOrigin, json } from "@/server/http";
import { deleteMedia, setBuiltInHidden } from "@/server/media";

type Ctx = { params: Promise<{ id: string }> };

const isBuiltIn = (id: string) => gallery.some((g) => g.id === id);

/** Admin: delete an uploaded item, or hide a built-in photo. */
export async function DELETE(request: NextRequest, { params }: Ctx) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    const { id } = await params;
    if (isBuiltIn(id)) {
      setBuiltInHidden(id, true);
      return json({ ok: true });
    }
    if (!/^[A-Za-z0-9_-]{8,32}$/.test(id)) return errorResponse(400, "invalid_request");
    return deleteMedia(id) ? json({ ok: true }) : errorResponse(404, "not_found");
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/admin/gallery DELETE]", error);
    return errorResponse(503, "unavailable");
  }
}

/** Admin: show a hidden built-in photo again. */
export async function POST(request: NextRequest, { params }: Ctx) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    const { id } = await params;
    if (!isBuiltIn(id)) return errorResponse(404, "not_found");
    setBuiltInHidden(id, false);
    return json({ ok: true });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/admin/gallery POST restore]", error);
    return errorResponse(503, "unavailable");
  }
}
