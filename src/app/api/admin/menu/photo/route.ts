import { unstable_rethrow } from "next/navigation";
import { type NextRequest } from "next/server";
import { mediaUrl } from "@/data/menu-edits";
import { isAdminRequest } from "@/server/admin-auth";
import { errorResponse, isSameOrigin, json } from "@/server/http";
import { MEDIA_LIMITS, storeUpload, UploadError } from "@/server/media";

/** Admin: a dish photo (raw body, type in Content-Type). Resized like gallery photos; not listed in the gallery. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    if (!request.body) return errorResponse(400, "invalid_request");
    const mime = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (Number(request.headers.get("content-length") ?? NaN) > MEDIA_LIMITS.photo) return errorResponse(413, "too_large");
    const u = await storeUpload(request.body, mime, "menu");
    return json({ file: u.file, width: u.width, height: u.height, src: mediaUrl(u.file), thumb: u.thumb ? mediaUrl(u.thumb) : null }, 201);
  } catch (error) {
    if (error instanceof UploadError) return errorResponse(error.status, error.code);
    unstable_rethrow(error);
    console.error("[api/admin/menu/photo]", error);
    return errorResponse(503, "unavailable");
  }
}
