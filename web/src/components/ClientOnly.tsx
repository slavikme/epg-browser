"use client";
import { useSyncExternalStore, type ReactNode } from "react";

const noop = () => () => {};
/** The guide depends on the device clock and timezone, so it renders on the client only. */
export function ClientOnly({ children }: { children: ReactNode }) {
  const mounted = useSyncExternalStore(noop, () => true, () => false);
  return mounted ? children : null;
}
