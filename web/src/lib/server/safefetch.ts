import "server-only";
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import net from "node:net";

// Fetch an image from an untrusted URL without letting it reach internal services (SSRF):
// every DNS answer is checked at connect time (no rebinding window), redirects re-checked,
// size, time and content type capped.
const MAX = 8 * 1024 * 1024;

// Blocked ranges, matched as parsed addresses (not strings), so every textual form of an IP
// (e.g. ::ffff:7f00:1 for 127.0.0.1) is caught. For IPv6 only global unicast (2000::/3) is allowed,
// minus tunnelling prefixes that can embed an IPv4 address.
const BLOCK = new net.BlockList();
for (const [a, p] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const)
  BLOCK.addSubnet(a, p, "ipv4");
for (const [a, p] of [["2001::", 32], ["2001:db8::", 32], ["2002::", 16], ["64:ff9b::", 96]] as const) BLOCK.addSubnet(a, p, "ipv6");
const GLOBAL6 = new net.BlockList();
GLOBAL6.addSubnet("2000::", 3, "ipv6");

export function isPrivateIp(ip: string) {
  if (net.isIPv4(ip)) return BLOCK.check(ip, "ipv4");
  if (!net.isIPv6(ip)) return true;
  return !GLOBAL6.check(ip, "ipv6") || BLOCK.check(ip, "ipv6");
}

const lookup: net.LookupFunction = (host, opts, cb) => {
  dns.lookup(host, { ...opts, all: true }, (err, addrs) => {
    if (err) return cb(err, "", 0);
    const list = addrs as dns.LookupAddress[];
    const bad = list.find((a) => isPrivateIp(a.address));
    if (bad || !list.length) return cb(new Error(`Blocked address for ${host}`), "", 0);
    if ((opts as { all?: boolean }).all) return (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    cb(null, list[0].address, list[0].family);
  });
};

export async function safeFetch(url: string, opts: { accept?: RegExp; ua?: string } = {}, hops = 0): Promise<{ body: Buffer; type: string }> {
  const u = new URL(url);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("Only http(s) URLs");
  if (net.isIP(u.hostname.replace(/^\[|\]$/g, "")) && isPrivateIp(u.hostname.replace(/^\[|\]$/g, ""))) throw new Error("Blocked address");
  const mod = u.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.get(
      u,
      { lookup, timeout: 12_000, headers: { "user-agent": opts.ua ?? "Mozilla/5.0 (epg-browser logo fetcher)", accept: "image/*,*/*;q=0.5" } },
      (res) => {
        const code = res.statusCode ?? 0;
        if (code >= 300 && code < 400 && res.headers.location) {
          res.resume();
          if (hops >= 4) return reject(new Error("Too many redirects"));
          return resolve(safeFetch(new URL(res.headers.location, u).toString(), opts, hops + 1));
        }
        if (code !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${code}`));
        }
        const type = String(res.headers["content-type"] ?? "");
        if (opts.accept && !opts.accept.test(type)) {
          res.resume();
          return reject(new Error(`Not an image (${type || "unknown type"})`));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX) {
            req.destroy(new Error("Too large"));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => resolve({ body: Buffer.concat(chunks), type }));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("Timeout")));
    req.on("error", reject);
  });
}
