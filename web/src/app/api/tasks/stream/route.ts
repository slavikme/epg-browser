import { newSubscriber, TASKS_CHANNEL } from "@/lib/server/tasks";

/** Server-Sent Events: live task progress fanned out from the worker via Redis pub/sub. */
export async function GET(req: Request) {
  const sub = newSubscriber();
  const enc = new TextEncoder();
  let ping: ReturnType<typeof setInterval> | undefined;
  const cleanup = () => {
    clearInterval(ping);
    sub.disconnect();
  };
  const stream = new ReadableStream({
    async start(controller) {
      const send = (s: string) => {
        try {
          controller.enqueue(enc.encode(s));
        } catch {
          cleanup();
        }
      };
      send("retry: 3000\n: connected\n\n");
      sub.on("message", (_ch, msg) => send(`data: ${msg}\n\n`));
      await sub.subscribe(TASKS_CHANNEL);
      ping = setInterval(() => send(": ping\n\n"), 15000);
      req.signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {}
      });
    },
    cancel: cleanup,
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
