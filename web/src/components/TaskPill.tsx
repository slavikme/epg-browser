"use client";
import Link from "next/link";
import { useTasks } from "@/lib/client/useTasks";

/** Global activity indicator: visible whenever the worker has queued/running tasks. */
export function TaskPill() {
  const { active } = useTasks();
  if (!active.length) return null;
  const running = active.find((t) => t.status === "running");
  return (
    <Link href="/settings#tasks" className="taskpill" title={running?.message ?? "Queued"}>
      <span className="spinner" />
      {running ? `${Math.round(running.progress * 100)}%` : "…"}
      {active.length > 1 && <span className="muted"> +{active.length - 1}</span>}
    </Link>
  );
}
