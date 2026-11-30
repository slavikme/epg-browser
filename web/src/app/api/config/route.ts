import { env } from "@/lib/server/env";
import { connection } from "next/server";

export async function GET() {
  await connection();
  return Response.json({ authRequired: Boolean(env.adminToken) });
}
