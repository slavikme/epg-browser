"use client";
import { useEffect, useState } from "react";
import type { Task } from "../types";

/**
 * Live task list: initial GET, then Server-Sent Events from /api/tasks/stream.
 * Falls back to polling every 4s while the SSE connection is down.
 */
export function useTasks() {
  const [tasks, setTasks] = useState<Map<number, Task>>(new Map());
  const [live, setLive] = useState(false);

  useEffect(() => {
    let closed = false;
    let poll: ReturnType<typeof setInterval> | undefined;
    const load = async () => {
      try {
        const rows = (await (await fetch("/api/tasks")).json()) as Task[];
        if (!closed) setTasks(new Map(rows.map((t) => [t.id, t])));
      } catch {}
    };
    void load();
    const es = new EventSource("/api/tasks/stream");
    es.onopen = () => {
      setLive(true);
      clearInterval(poll);
      poll = undefined;
      void load(); // catch up on anything missed while disconnected
    };
    es.onmessage = (e) => {
      const t = JSON.parse(e.data) as Task;
      setTasks((prev) => new Map(prev).set(t.id, t));
    };
    es.onerror = () => {
      setLive(false);
      if (!poll) poll = setInterval(load, 4000);
    };
    return () => {
      closed = true;
      es.close();
      clearInterval(poll);
    };
  }, []);

  const list = [...tasks.values()].sort((a, b) => b.id - a.id);
  const active = list.filter((t) => t.status === "running" || t.status === "queued");
  return { list, active, live };
}
