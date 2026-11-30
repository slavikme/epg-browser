import "server-only";
import pg from "pg";
import { env } from "./env";

// Reuse one pool across hot reloads in dev.
const g = globalThis as unknown as { __pgPool?: pg.Pool };
export const pool = (g.__pgPool ??= new pg.Pool({ connectionString: env.databaseUrl, max: 10 }));
