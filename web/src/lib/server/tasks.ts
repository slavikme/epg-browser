import "server-only";
import { pool } from "./db";
import { Redis } from "ioredis";
import { env } from "./env";

export const TASKS_CHANNEL = "epg:tasks";
const g = globalThis as unknown as { __redisPub?: Redis };
const pub = () => (g.__redisPub ??= new Redis(env.redisUrl, { lazyConnect: false, maxRetriesPerRequest: 2 }));

/** Enqueue a task for the worker (the tasks table is the queue). Deduped per (type, source). */
export async function enqueue(type: string, sourceId: number | null, message = "Queued", force = false, payload?: unknown) {
  const { rows } = await pool.query(
    `INSERT INTO tasks(type, source_id, message, force, payload) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING *`,
    [type, sourceId, message, force, payload == null ? null : JSON.stringify(payload)],
  );
  await pool.query("NOTIFY epg_tasks");
  if (rows[0]) await pub().publish(TASKS_CHANNEL, JSON.stringify(rows[0]));
  return rows[0] ?? null;
}

export async function publish(channel: string, row: unknown) {
  await pub().publish(channel, JSON.stringify(row));
}

export function newSubscriber() {
  return new Redis(env.redisUrl, { maxRetriesPerRequest: null });
}
