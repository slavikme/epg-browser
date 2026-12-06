"use client";
import { useEffect } from "react";

/** iOS Safari ignores user-scalable=no; block its pinch gestures directly (double-tap zoom is off via CSS touch-action). */
export function NoZoom() {
  useEffect(() => {
    const stop = (e: Event) => e.preventDefault();
    const pinch = (e: TouchEvent) => e.touches.length > 1 && e.preventDefault();
    document.addEventListener("gesturestart", stop, { passive: false });
    document.addEventListener("touchmove", pinch, { passive: false });
    return () => {
      document.removeEventListener("gesturestart", stop);
      document.removeEventListener("touchmove", pinch);
    };
  }, []);
  return null;
}
