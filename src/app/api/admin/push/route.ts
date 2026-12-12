import { unstable_rethrow } from "next/navigation";
import { connection, type NextRequest } from "next/server";
import { isLocale } from "@/i18n/config";
import { isAdminRequest } from "@/server/admin-auth";
import { errorResponse, isSameOrigin, json, readJson } from "@/server/http";
import { isPushGroup, pushAudience, sendBroadcastPart, sendToSubscribers, vapidPublicKey } from "@/server/push";
import { isScreenPath, isText } from "@/server/validate";

/** Devices per send request: each request stays short, so the admin sees progress. */
const PART_SIZE = 20;

// A part that was already sent (or is being sent) answers a repeated request
// with the same outcome instead of sending again — e.g. a retry after the reply was lost.
const parts = new Map<string, { at: number; result: ReturnType<typeof sendBroadcastPart> }>();

/** Admin: how many devices each recipient group has, per language. */
export async function GET(request: NextRequest) {
  await connection();
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
    return json({ enabled: vapidPublicKey() !== null, audience: pushAudience() });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/admin/push GET]", error);
    return errorResponse(503, "unavailable");
  }
}

/** Sends a notification to guests who opted in. Admin only. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden");
  try {
    if (!isAdminRequest(request)) return errorResponse(401, "unauthorized");
  } catch (error) {
    console.error("[api/admin/push]", error);
    return errorResponse(503, "unavailable");
  }
  if (!vapidPublicKey()) return errorResponse(503, "push_not_configured");

  const body = await readJson(request, 2048);
  const title = body?.title;
  const text = body?.body;
  const url = body?.url ?? "/";
  const lang = body?.lang ?? "all";
  if (!isText(title, 80) || !isText(text, 240) || !isScreenPath(url) || !(lang === "all" || isLocale(lang))) {
    return errorResponse(400, "invalid_request");
  }

  // One part of a send to a recipient group: { group, sendId, after } (the admin page sends part after part).
  if (body?.after !== undefined) {
    const { group, after, sendId } = body;
    if (
      !isPushGroup(group) ||
      typeof after !== "number" ||
      !Number.isSafeInteger(after) ||
      after < 0 ||
      typeof sendId !== "string" ||
      !/^[A-Za-z0-9_-]{8,64}$/.test(sendId)
    ) {
      return errorResponse(400, "invalid_request");
    }
    const now = Date.now();
    for (const [key, entry] of parts) if (now - entry.at > 15 * 60_000) parts.delete(key);
    const key = `${sendId}:${after}`;
    let entry = parts.get(key);
    if (!entry) {
      const result = sendBroadcastPart({
        title: title.trim(),
        body: text.trim(),
        url,
        lang: lang === "all" ? null : lang,
        group,
        after,
        limit: PART_SIZE,
      });
      result.catch(() => parts.delete(key)); // nothing was sent: a retry may try again
      entry = { at: now, result };
      parts.set(key, entry);
    }
    try {
      return json(await entry.result);
    } catch (error) {
      console.error("[api/admin/push]", error);
      return errorResponse(502, "send_failed");
    }
  }

  try {
    const result = await sendToSubscribers({
      title: title.trim(),
      body: text.trim(),
      url,
      lang: lang === "all" ? null : lang,
    });
    return json(result);
  } catch (error) {
    console.error("[api/admin/push]", error);
    return errorResponse(502, "send_failed");
  }
}
