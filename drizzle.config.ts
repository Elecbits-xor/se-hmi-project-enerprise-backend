import { readFileSync } from "node:fs";
import { defineConfig, type Config } from "drizzle-kit";
import "dotenv/config";

/**
 * drizzle-kit does not load `.env` or interpolate JSON placeholders.
 * `drizzle.config.json` used `"url": "DATABASE_URL"` as a literal connection
 * string, which pg tried to resolve as hostname `base`.
 */

function ssl(): boolean | { rejectUnauthorized: boolean; ca?: string } {
  const raw = process.env.PGSSL;
  const enabled =
    raw !== undefined && ["1", "true", "yes", "on"].includes(raw.toLowerCase());
  if (!enabled) return false;
  const caPath = process.env.PGSSL_CA;
  if (caPath) {
    return { rejectUnauthorized: true, ca: readFileSync(caPath, "utf8") };
  }
  return { rejectUnauthorized: false };
}

function dbCredentials(): Config["dbCredentials"] {
  if (process.env.DATABASE_URL) {
    return { url: process.env.DATABASE_URL, ssl: ssl() };
  }

  const host = process.env.PGHOST;
  const database = process.env.PGDATABASE;
  const user = process.env.PGUSER;
  const password = process.env.PGPASSWORD;
  if (!host || !database || !user || password === undefined) {
    throw new Error(
      "Set DATABASE_URL or PGHOST, PGPORT, PGDATABASE, PGUSER, and PGPASSWORD",
    );
  }

  return {
    host,
    port: Number(process.env.PGPORT ?? 5432),
    user,
    password,
    database,
    ssl: ssl(),
  };
}

export default defineConfig({
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: dbCredentials(),
});
