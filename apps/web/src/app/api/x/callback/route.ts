import { connection, type NextRequest } from "next/server";
import { callback } from "@/lib/oauth-routes";

/**
 * X sends people back here after consent, for linking and for claiming alike: the address registered with
 * X before other platforms came along. Everything else is the same as theirs (oauth-routes.ts).
 */
export async function GET(request: NextRequest) {
  await connection();
  return callback(request, "x");
}
