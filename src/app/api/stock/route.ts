import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { errorResponse, json } from "@/server/http";
import { publicStock } from "@/server/stock";

/** Guests: which dishes are counted (with how many are left) or SOLD OUT. Others have no limit. */
export async function GET() {
  await connection();
  try {
    return json({ stock: publicStock() });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[api/stock]", error);
    return errorResponse(503, "unavailable");
  }
}
