import fs from "node:fs";
import { Readable } from "node:stream";
import { unstable_rethrow } from "next/navigation";
import { connection, type NextRequest } from "next/server";
import { errorResponse } from "@/server/http";
import { FILE_TYPES, mediaPath } from "@/server/media";

type Ctx = { params: Promise<{ name: string }> };

const NAME = /^[A-Za-z0-9_-]{8,32}(-t)?\.(jpg|mp4|mov|webm)$/;

/**
 * Serves an uploaded gallery file. Names are random and never reused, so files
 * are cached for a year. Videos support Range requests (iPhone Safari won't
 * play a video without them) and are streamed, never loaded into memory.
 */
export async function GET(request: NextRequest, { params }: Ctx) {
  await connection();
  try {
    const { name } = await params;
    if (!NAME.test(name)) return errorResponse(404, "not_found");
    const file = mediaPath(name);
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      return errorResponse(404, "not_found");
    }
    const headers: Record<string, string> = {
      "Content-Type": FILE_TYPES[name.split(".").pop() ?? ""] ?? "application/octet-stream",
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=31536000, immutable",
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
    if (range) {
      let start = range[1] ? Number(range[1]) : NaN;
      let end = range[2] ? Number(range[2]) : size - 1;
      if (Number.isNaN(start)) {
        start = Math.max(0, size - end); // "bytes=-500": the last 500 bytes
        end = size - 1;
      }
      end = Math.min(end, size - 1);
      if (start > end || start >= size) {
        return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
      }
      const body = Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream;
      return new Response(body, {
        status: 206,
        headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
      });
    }
    const body = Readable.toWeb(fs.createReadStream(file)) as ReadableStream;
    return new Response(body, { headers: { ...headers, "Content-Length": String(size) } });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/gallery/file]", error);
    return errorResponse(503, "unavailable");
  }
}
