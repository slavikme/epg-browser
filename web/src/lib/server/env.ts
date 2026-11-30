export const env = {
  databaseUrl: process.env.DATABASE_URL ?? "postgres://epg:epg@localhost:5432/epg",
  meiliUrl: process.env.MEILI_URL ?? "http://localhost:7700",
  meiliKey: process.env.MEILI_MASTER_KEY ?? "dev-master-key-change-me",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  adminToken: process.env.ADMIN_TOKEN || "",
};
