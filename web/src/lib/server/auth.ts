import "server-only";
import { env } from "./env";

/** Source/task management is protected by ADMIN_TOKEN when it is set. */
export function requireAdmin(req: Request): Response | null {
  if (!env.adminToken) return null;
  if (req.headers.get("x-admin-token") === env.adminToken) return null;
  return Response.json({ error: "Admin token required" }, { status: 401 });
}
