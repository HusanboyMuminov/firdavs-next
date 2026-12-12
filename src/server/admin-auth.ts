import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { getDb } from "./db";

/**
 * Admin sign-in: one password (ADMIN_PASSWORD, server-side only) and at most
 * MAX_DEVICES authorised devices. Each device that signs in gets its own random
 * token in an HttpOnly cookie; only the token's hash is stored, so a database
 * leak can't be replayed. Signing out (or removing a device in the panel)
 * revokes that device's token immediately.
 */

export const ADMIN_COOKIE = "firdavs_admin";
export const MAX_DEVICES = 5;
const DEVICE_TTL_S = 30 * 24 * 60 * 60; // a device stays signed in for 30 days

const sha256 = (value: string) => createHash("sha256").update(value).digest();
const hashToken = (token: string) => sha256(token).toString("hex");

/** The admin area is only enabled when ADMIN_PASSWORD (8+ chars) is configured. */
export function adminConfigured(): boolean {
  const password = process.env.ADMIN_PASSWORD;
  return typeof password === "string" && password.length >= 8;
}

export function passwordMatches(input: string): boolean {
  const password = process.env.ADMIN_PASSWORD;
  if (!password || password.length < 8) return false;
  // Hash both sides so the comparison is constant-time regardless of length.
  return timingSafeEqual(sha256(input), sha256(password));
}

/** Short device description from the browser, e.g. "iPhone · Safari" (no personal data). */
export function deviceLabel(userAgent: string | null): string {
  const ua = userAgent ?? "";
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Device";
  const browser = /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Edg\//.test(ua) ? "Edge" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${os} · ${browser}`;
}

/**
 * Authorises a new device. Returns null when MAX_DEVICES devices are already
 * signed in (one has to sign out or be removed first).
 */
export function createSession(label: string): { token: string; maxAge: number } | null {
  const db = getDb();
  const now = Date.now();
  const add = db.transaction(() => {
    db.prepare("DELETE FROM admin_devices WHERE expires_at < ?").run(now);
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM admin_devices").get() as { n: number };
    if (n >= MAX_DEVICES) return null;
    const token = randomBytes(32).toString("base64url");
    db.prepare(
      "INSERT INTO admin_devices (token_hash, label, created_at, last_seen, expires_at) VALUES (?, ?, ?, ?, ?)",
    ).run(hashToken(token), label.slice(0, 80), now, now, now + DEVICE_TTL_S * 1000);
    return { token, maxAge: DEVICE_TTL_S };
  });
  return add.immediate();
}

/** The signed-in device for this request, or null. */
export function currentDevice(request: NextRequest): { id: number } | null {
  const token = request.cookies.get(ADMIN_COOKIE)?.value;
  if (!token || token.length > 128 || !adminConfigured()) return null;
  const db = getDb();
  const row = db
    .prepare("SELECT id, expires_at, last_seen FROM admin_devices WHERE token_hash = ?")
    .get(hashToken(token)) as { id: number; expires_at: number; last_seen: number } | undefined;
  const now = Date.now();
  if (!row || row.expires_at <= now) return null;
  if (now - row.last_seen > 60_000) db.prepare("UPDATE admin_devices SET last_seen = ? WHERE id = ?").run(now, row.id);
  return { id: row.id };
}

export function isAdminRequest(request: NextRequest): boolean {
  return currentDevice(request) !== null;
}

export function listDevices(): { id: number; label: string; createdAt: number; lastSeen: number }[] {
  return (
    getDb()
      .prepare("SELECT id, label, created_at, last_seen FROM admin_devices WHERE expires_at > ? ORDER BY created_at")
      .all(Date.now()) as { id: number; label: string; created_at: number; last_seen: number }[]
  ).map((d) => ({ id: d.id, label: d.label, createdAt: d.created_at, lastSeen: d.last_seen }));
}

export function revokeDevice(id: number): boolean {
  return getDb().prepare("DELETE FROM admin_devices WHERE id = ?").run(id).changes > 0;
}

/** Sign out: this device's token stops working at once. */
export function destroySession(request: NextRequest): void {
  const token = request.cookies.get(ADMIN_COOKIE)?.value;
  if (token && token.length <= 128) {
    getDb().prepare("DELETE FROM admin_devices WHERE token_hash = ?").run(hashToken(token));
  }
}

function isHttps(request: NextRequest): boolean {
  return request.nextUrl.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
}

export function setSessionCookie(response: NextResponse, request: NextRequest, token: string, maxAge: number) {
  response.cookies.set(ADMIN_COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    secure: isHttps(request),
    path: "/",
    maxAge,
  });
}

export function clearSessionCookie(response: NextResponse, request: NextRequest) {
  response.cookies.set(ADMIN_COOKIE, "", {
    httpOnly: true,
    sameSite: "strict",
    secure: isHttps(request),
    path: "/",
    maxAge: 0,
  });
}
