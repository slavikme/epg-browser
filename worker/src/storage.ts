import { CreateBucketCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { env } from "./env.js";

// Any S3-compatible store: MinIO locally, S3/R2 in production (S3_* env vars).
export const s3 = new S3Client({
  endpoint: env.s3.endpoint,
  region: env.s3.region,
  forcePathStyle: env.s3.forcePathStyle,
  credentials: { accessKeyId: env.s3.accessKeyId, secretAccessKey: env.s3.secretAccessKey },
});
const Bucket = env.s3.bucket;

export async function ensureBucket() {
  try {
    await s3.send(new HeadBucketCommand({ Bucket }));
  } catch {
    await s3.send(new CreateBucketCommand({ Bucket }));
  }
}

export async function getObject(key: string) {
  const r = await s3.send(new GetObjectCommand({ Bucket, Key: key }));
  return Buffer.from(await r.Body!.transformToByteArray());
}
export const deleteObject = (key: string) => s3.send(new DeleteObjectCommand({ Bucket, Key: key }));

export const LOGO_SIZE = 256;
/**
 * Normalise any raster/SVG input into one format: 256×256 WebP, transparent letterbox.
 * Content-addressed key, so identical logos are stored once and cache forever.
 */
export async function storeLogo(input: Buffer) {
  const out = await sharp(input, { limitInputPixels: 50_000_000, animated: false })
    .rotate()
    .resize(LOGO_SIZE, LOGO_SIZE, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .webp({ quality: 86, alphaQuality: 90 })
    .toBuffer();
  const key = `logos/${createHash("sha256").update(out).digest("hex").slice(0, 32)}.webp`;
  await s3.send(
    new PutObjectCommand({ Bucket, Key: key, Body: out, ContentType: "image/webp", CacheControl: "public, max-age=31536000, immutable" }),
  );
  return key;
}
