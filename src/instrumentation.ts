/**
 * Runs once when the server starts, and finishes before it takes requests: a database that starts
 * empty (Render without a persistent disk) gets the menu's and gallery's records back from
 * Cloudinary first — see src/server/media-records.ts.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  try {
    const { restoreMediaRecords } = await import("./server/media-records");
    await restoreMediaRecords();
  } catch (error) {
    console.error("[media] restoring the menu/gallery records failed:", error); // the site still starts
  }
}
