import "server-only";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createHmac, randomBytes } from "node:crypto";
import { env } from "./env";

const g = globalThis as unknown as { __s3?: S3Client; __imgSecret?: string };
export const s3 = (g.__s3 ??= new S3Client({
  endpoint: env.s3.endpoint,
  region: env.s3.region,
  forcePathStyle: env.s3.forcePathStyle,
  credentials: { accessKeyId: env.s3.accessKeyId, secretAccessKey: env.s3.secretAccessKey },
}));

export const getObject = (Key: string) => s3.send(new GetObjectCommand({ Bucket: env.s3.bucket, Key }));
export const putObject = (Key: string, Body: Buffer, ContentType: string) =>
  s3.send(new PutObjectCommand({ Bucket: env.s3.bucket, Key, Body, ContentType }));

/** Public URL of a stored logo — always same-origin, served by /img. */
export const imgUrl = (key: string | null | undefined) => (key ? `/img/${key}` : null);

// Thumbnails from image search are proxied through us; URLs are signed so the proxy
// can't be used as an open relay.
const secret = () => env.imgSecret || (g.__imgSecret ??= randomBytes(32).toString("hex"));
export const sign = (u: string) => createHmac("sha256", secret()).update(u).digest("base64url").slice(0, 32);
export const proxied = (u: string) => `/api/img-proxy?u=${encodeURIComponent(u)}&s=${sign(u)}`;
