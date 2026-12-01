"use client";
import { useState } from "react";

/** Logo from our own /img store (never a third-party host), with a monogram fallback. */
export function ChannelIcon({ src, name, size = 36 }: { src: string | null; name: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  const letters = name
    .replace(/^[A-Z]{2}\s*[-:|]\s*/, "")
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] ?? "")
    .join("")
    .toUpperCase();
  if (!src || !src.startsWith("/") || failed)
    return (
      <span className="icon icon-fallback" style={{ width: size, height: size, fontSize: size * 0.36 }}>
        {letters}
      </span>
    );
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className="icon"
      src={src}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}
