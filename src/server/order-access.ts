import "server-only";
import { BlockList, isIP } from "node:net";
import type { NextRequest } from "next/server";
import { getDb } from "./db";

/**
 * Ordering is allowed only from the restaurant's Wi-Fi (browsing is never
 * restricted). A request may order when its public IP is in:
 *   - ORDER_ALLOWED_IPS (default: the FIRDAVS Wi-Fi, 115.139.203.135;
 *     comma-separated, CIDR allowed; "*" turns the check off for local dev), or
 *   - a network an admin saved from inside the restaurant (admin panel →
 *     "Restaurant Wi-Fi"): the IPv4 address, or the IPv6 /64 of the Wi-Fi.
 *
 * Why IPv6 matters: on a Wi-Fi with IPv6, phones reach the site over IPv6 and
 * never show the router's IPv4 — that is what caused "not on Wi-Fi" errors for
 * guests who *were* on the Wi-Fi. A phone that sends a request over mobile data
 * has the carrier's address and is refused; it may simply retry over Wi-Fi.
 *
 * The client IP comes only from a header that the hosting edge sets itself,
 * never from X-Forwarded-For (Render appends to it, so a browser can fake the
 * first entry). On Render (RENDER=true) every request passes Cloudflare, which
 * always overwrites CF-Connecting-IP with the real address. Behind another
 * reverse proxy, set ORDER_IP_HEADER to the header it sets (e.g. x-real-ip).
 * With no trusted header the IP is unknown and ordering stays closed.
 */
const DEFAULT_ALLOWED_IPS = "115.139.203.135";

function trustedHeaders(): string[] {
  const configured = process.env.ORDER_IP_HEADER?.trim().toLowerCase();
  if (configured) return [configured];
  return process.env.RENDER === "true" ? ["cf-connecting-ip"] : [];
}

/** The guest's public IP as reported by the trusted proxy, or null if it can't be known safely. */
export function trustedClientIp(request: NextRequest): string | null {
  for (const name of trustedHeaders()) {
    let ip = request.headers.get(name)?.split(",")[0]?.trim() ?? "";
    if (/^::ffff:/i.test(ip) && isIP(ip.slice(7)) === 4) ip = ip.slice(7); // IPv4-mapped IPv6
    if (isIP(ip)) return ip;
  }
  return null;
}

/** "2001:db8:a:b:1:2:3:4" → "2001:db8:a:b::/64" (the network part of an IPv6 address). */
export function ipv6Network64(ip: string): string {
  const [head, tail = ""] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  const network = groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16));
  while (network.length > 0 && network[network.length - 1] === "0") network.pop(); // "…:77:0" → "…:77"
  return `${network.join(":")}::/64`;
}

/** The entry an admin saves for their current connection: IPv4 as is, IPv6 as its /64. */
export function networkEntry(ip: string): string {
  return isIP(ip) === 6 ? ipv6Network64(ip) : ip;
}

function configuredEntries(): string[] {
  return (process.env.ORDER_ALLOWED_IPS?.trim() || DEFAULT_ALLOWED_IPS)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function savedNetworks(): string[] {
  return (getDb().prepare("SELECT cidr FROM allowed_networks ORDER BY created_at").all() as { cidr: string }[]).map((r) => r.cidr);
}

export function addSavedNetwork(cidr: string): void {
  getDb().prepare("INSERT OR IGNORE INTO allowed_networks (cidr, created_at) VALUES (?, ?)").run(cidr, Date.now());
}

export function removeSavedNetwork(cidr: string): boolean {
  return getDb().prepare("DELETE FROM allowed_networks WHERE cidr = ?").run(cidr).changes > 0;
}

function matches(ip: string, entries: string[]): boolean {
  const list = new BlockList();
  for (const entry of entries) {
    const [address, prefix] = entry.split("/");
    const family = isIP(address);
    if (!family) continue;
    const type = family === 6 ? "ipv6" : "ipv4";
    try {
      if (prefix === undefined) list.addAddress(address, type);
      else list.addSubnet(address, Number(prefix), type);
    } catch {
      // ignore a malformed entry
    }
  }
  return list.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

/** Whether this request comes from the restaurant Wi-Fi, and the address it was judged by. */
export function networkStatus(request: NextRequest): { allowed: boolean; ip: string | null } {
  const configured = configuredEntries();
  if (configured.length === 1 && configured[0] === "*") return { allowed: true, ip: trustedClientIp(request) };
  const ip = trustedClientIp(request);
  if (!ip) return { allowed: false, ip: null };
  return { allowed: matches(ip, [...configured, ...savedNetworks()]), ip };
}

export function orderIpAllowed(request: NextRequest): boolean {
  return networkStatus(request).allowed;
}

/** For the admin panel: the configured networks (read-only) and the saved ones. */
export function networkSettings() {
  return { configured: configuredEntries(), saved: savedNetworks() };
}
