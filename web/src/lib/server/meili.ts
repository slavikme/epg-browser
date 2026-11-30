import "server-only";
import { Meilisearch } from "meilisearch";
import { env } from "./env";

const g = globalThis as unknown as { __meili?: Meilisearch };
export const meili = (g.__meili ??= new Meilisearch({ host: env.meiliUrl, apiKey: env.meiliKey }));
export const INDEX = "events";
