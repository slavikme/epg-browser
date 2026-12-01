export const env = {
  databaseUrl: process.env.DATABASE_URL ?? "postgres://epg:epg@localhost:5432/epg",
  meiliUrl: process.env.MEILI_URL ?? "http://localhost:7700",
  meiliKey: process.env.MEILI_MASTER_KEY ?? "dev-master-key-change-me",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  dataDir: process.env.DATA_DIR ?? "./data",
  /** Programmes kept: from now-RETAIN_PAST_H to now+RETAIN_FUTURE_H. */
  retainPastH: Number(process.env.RETAIN_PAST_H ?? 24),
  retainFutureH: Number(process.env.RETAIN_FUTURE_H ?? 24 * 8),
  /** Search index window (programme docs indexed in Meilisearch). */
  indexPastH: Number(process.env.INDEX_PAST_H ?? 3),
  indexFutureH: Number(process.env.INDEX_FUTURE_H ?? 24),
  s3: {
    endpoint: process.env.S3_ENDPOINT ?? "http://localhost:9000",
    region: process.env.S3_REGION ?? "us-east-1",
    bucket: process.env.S3_BUCKET ?? "epg",
    accessKeyId: process.env.S3_ACCESS_KEY ?? "epgminio",
    secretAccessKey: process.env.S3_SECRET_KEY ?? "epgminio-secret",
    forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? "true") === "true",
  },
  userAgent: "epg-browser/0.1 (+https://github.com/slavikme/epg-browser)",
};
