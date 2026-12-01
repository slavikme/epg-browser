import { randomBytes } from "node:crypto";

export const env = {
  databaseUrl: process.env.DATABASE_URL ?? "postgres://epg:epg@localhost:5432/epg",
  meiliUrl: process.env.MEILI_URL ?? "http://localhost:7700",
  meiliKey: process.env.MEILI_MASTER_KEY ?? "dev-master-key-change-me",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  adminToken: process.env.ADMIN_TOKEN || "",
  imgSecret: process.env.IMG_PROXY_SECRET || process.env.ADMIN_TOKEN || randomBytes(32).toString("hex"),
  s3: {
    endpoint: process.env.S3_ENDPOINT ?? "http://localhost:9000",
    region: process.env.S3_REGION ?? "us-east-1",
    bucket: process.env.S3_BUCKET ?? "epg",
    accessKeyId: process.env.S3_ACCESS_KEY ?? "epgminio",
    secretAccessKey: process.env.S3_SECRET_KEY ?? "epgminio-secret",
    forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? "true") === "true",
  },
};
