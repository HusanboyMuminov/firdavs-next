import { unstable_rethrow } from "next/navigation";
import { connection, type NextRequest } from "next/server";
import { isAdminRequest } from "@/server/admin-auth";
import { errorResponse, isSameOrigin, json } from "@/server/http";
import { hiddenBuiltIns, listMedia, MEDIA_LIMITS, saveUpload, UploadError } from "@/server/media";

/** Admin: everything in the gallery (uploads + which built-in photos are hidden). */
export async function GET(request: NextRequest) {
  await connection();
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    return json({ uploads: listMedia(), hidden: hiddenBuiltIns() });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/admin/gallery GET]", error);
    return errorResponse(503, "unavailable");
  }
}

/**
 * Admin: upload one photo or video. The file is the raw request body (its type
 * in Content-Type), the caption in ?caption=. Works from any network — the
 * restaurant-Wi-Fi rule applies to guest orders only.
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    if (!request.body) return errorResponse(400, "invalid_request");
    const mime = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const caption = (request.nextUrl.searchParams.get("caption") ?? "").trim().slice(0, 80);
    // Refuse a declared oversize at once; the streaming limit below still applies to everything.
    const declared = Number(request.headers.get("content-length") ?? NaN);
    if (declared > MEDIA_LIMITS[mime.startsWith("video/") ? "video" : "photo"]) return errorResponse(413, "too_large");
    const item = await saveUpload(request.body, mime, caption);
    return json({ item }, 201);
  } catch (error) {
    if (error instanceof UploadError) return errorResponse(error.status, error.code);
    unstable_rethrow(error);
    console.error("[api/admin/gallery POST]", error);
    return errorResponse(503, "unavailable");
  }
}
