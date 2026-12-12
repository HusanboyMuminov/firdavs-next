import type { NextConfig } from "next";
import path from "node:path";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  // Development only: lets a phone on the same Wi-Fi use the dev server
  // (http://192.168.x.x:3000). Without this, Next.js blocks the page's scripts
  // for non-localhost visitors, so nothing on the page responds to taps.
  allowedDevOrigins: ["192.168.*.*", "10.*.*.*", "172.*.*.*", "*.local"],
  // A parent directory has its own package.json + lockfile, so pin the
  // project root instead of letting Next.js infer the wrong workspace.
  turbopack: {
    root: path.join(__dirname),
  },
  // Native / Node-only server libraries (better-sqlite3 is external by default).
  serverExternalPackages: ["web-push"],
  // Memory: the server was restarted for exceeding its memory limit. The image
  // optimiser was the heaviest part — encoding every photo to AVIF (the most
  // memory-hungry format) at full parallelism. Serve WebP only, optimise one
  // image at a time, refuse absurdly large sources, and keep the in-memory page
  // cache small (pages are prerendered files on disk anyway).
  cacheMaxMemorySize: 16 * 1024 * 1024,
  experimental: {
    imgOptConcurrency: 1,
    imgOptMaxInputPixels: 40_000_000,
  },
  images: {
    qualities: [75],
    formats: ["image/webp"],
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      {
        // The service worker must never be served stale.
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        ],
      },
    ];
  },
};

export default nextConfig;
