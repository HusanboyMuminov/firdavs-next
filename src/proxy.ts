import { NextResponse, type NextRequest } from "next/server";
import { defaultLocale, isLocale, LOCALE_COOKIE, type Locale } from "@/i18n/config";

/**
 * Language without a URL prefix: a QR code can point to "/" (or "/menu") and
 * guests get the prerendered page in their language — the one they picked
 * before (cookie), else their phone's language, else English. No redirect.
 */
function preferredLocale(request: NextRequest): Locale {
  const saved = request.cookies.get(LOCALE_COOKIE)?.value;
  if (isLocale(saved)) return saved;

  const ranked = (request.headers.get("accept-language") ?? "")
    .split(",")
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      return { lang: tag.trim().toLowerCase().split("-")[0], q: q ? Number(q.slice(2)) : 1, index };
    })
    .filter((entry) => entry.lang && entry.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);

  for (const { lang } of ranked) {
    if (isLocale(lang)) return lang;
  }
  return defaultLocale;
}

/** Same name as ADMIN_COOKIE in server/admin-auth (that module can't be imported here). */
const ADMIN_COOKIE = "firdavs_admin";

/**
 * The admin panel is linked from nowhere, and with ADMIN_PATH set (a secret
 * word, e.g. "boshqaruv-7k2p") it opens only at /<ADMIN_PATH>; /admin then
 * answers "not found" to anyone whose browser isn't signed in. (Admin APIs are
 * protected on the server regardless — this only hides the sign-in page.)
 */
function adminAddress(request: NextRequest): NextResponse | null {
  const secret = process.env.ADMIN_PATH?.trim().replace(/^\/+|\/+$/g, "");
  if (!secret || secret === "admin") return null;
  const segments = request.nextUrl.pathname.split("/").filter(Boolean);
  const lang = isLocale(segments[0]) ? segments.shift()! : preferredLocale(request);
  if (segments.length !== 1) return null;
  const url = request.nextUrl.clone();
  if (segments[0] === secret) {
    url.pathname = `/${lang}/admin`;
    return NextResponse.rewrite(url);
  }
  if (segments[0] === "admin" && !request.cookies.has(ADMIN_COOKIE)) {
    url.pathname = `/${lang}/not-found`; // an unknown page → the normal 404
    return NextResponse.rewrite(url);
  }
  return null;
}

export function proxy(request: NextRequest) {
  const admin = adminAddress(request);
  if (admin) return admin;

  const { pathname } = request.nextUrl;
  if (isLocale(pathname.split("/")[1])) return NextResponse.next();

  const url = request.nextUrl.clone();
  url.pathname = `/${preferredLocale(request)}${pathname === "/" ? "" : pathname}`;
  return NextResponse.rewrite(url);
}

export const config = {
  // Pages only — skip Next internals, API routes and any file with an extension.
  matcher: ["/((?!_next/|api/|.*\\..*).*)"],
};
