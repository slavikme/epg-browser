"use client";
import { useLayoutEffect, useRef, useState } from "react";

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

/**
 * Square channel tile: the logo (letterboxed to the same square for every channel) or, without
 * one, the full name fitted into the square — words wrap and the font shrinks until it all fits.
 */
export function ChanTile({ src, name, size }: { src: string | null; name: string; size: number }) {
  const [failed, setFailed] = useState(false);
  if (src && src.startsWith("/") && !failed)
    return (
      <span className="tile" style={{ width: size, height: size }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={name} title={name} loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} />
      </span>
    );
  return <FitTitle text={name} size={size} />;
}

function FitTitle({ text, size }: { text: string; size: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Binary search the largest font size at which the text fits the square (no overflow).
    let lo = 6, hi = Math.max(8, size * 0.42);
    for (let i = 0; i < 9; i++) {
      const mid = (lo + hi) / 2;
      el.style.fontSize = `${mid}px`;
      if (el.scrollHeight <= el.clientHeight + 0.5 && el.scrollWidth <= el.clientWidth + 0.5) lo = mid;
      else hi = mid;
    }
    el.style.fontSize = `${lo}px`;
  }, [text, size]);
  return (
    <span ref={ref} className="tile tile-text" style={{ width: size, height: size }} dir="auto" title={text}>
      {text}
    </span>
  );
}
