import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { errorResponse, json } from "@/server/http";
import { menuEdits } from "@/server/menu-admin";

/** Guests: the admin's changes to the menu (applied on top of the built-in menu in the browser). */
export async function GET() {
  await connection();
  try {
    return json({ edits: menuEdits() });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/menu]", error);
    return errorResponse(503, "unavailable");
  }
}
