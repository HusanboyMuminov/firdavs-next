import { unstable_rethrow } from "next/navigation";
import { connection, type NextRequest } from "next/server";
import { isAdminRequest } from "@/server/admin-auth";
import { errorResponse, isSameOrigin, json, readJson } from "@/server/http";
import { UploadError } from "@/server/media";
import { menuEdits, parseMenuInput, saveMenuItem } from "@/server/menu-admin";

/** Admin: every menu change, including dishes switched off or deleted. */
export async function GET(request: NextRequest) {
  await connection();
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    return json({ edits: menuEdits() });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/admin/menu GET]", error);
    return errorResponse(503, "unavailable");
  }
}

/** Admin: add a dish (no id) or save an edit: { id?, category, name, description, price, photo?, active }. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    const input = parseMenuInput(await readJson(request, 16_384));
    if (!input) return errorResponse(400, "invalid_request");
    const edit = await saveMenuItem(input);
    if (!edit) return errorResponse(404, "not_found");
    return json({ edit }, input.id ? 200 : 201);
  } catch (error) {
    if (error instanceof UploadError) return errorResponse(error.status, error.code); // the new photo isn't stored
    unstable_rethrow(error);
    console.error("[api/admin/menu POST]", error);
    return errorResponse(503, "unavailable");
  }
}
