import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { errorResponse, json } from "@/server/http";
import { hiddenBuiltIns, listMedia } from "@/server/media";

/** Public: photos/videos uploaded by the admin, and built-in photos the admin removed. */
export async function GET() {
  await connection();
  try {
    const uploads = listMedia().map((m) => ({
      id: m.id,
      kind: m.kind,
      src: m.src,
      thumb: m.thumb,
      width: m.width,
      height: m.height,
      caption: m.caption,
    }));
    return json({ uploads, hidden: hiddenBuiltIns() });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/gallery]", error);
    return errorResponse(503, "unavailable");
  }
}
