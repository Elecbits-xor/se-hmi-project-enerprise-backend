-- Hand-written, not drizzle-kit output: drizzle-kit cannot emit CREATE EXTENSION,
-- and pgvector must exist before a `vector` column can be declared anywhere.
--
-- The table this enables lives in 0020, generated from src/db/schema/hsn.ts. The
-- split is deliberate: only the extension needs to be hand-written, so the table
-- stays under drizzle's diffing where a column change can't drift unnoticed.
CREATE EXTENSION IF NOT EXISTS vector;
