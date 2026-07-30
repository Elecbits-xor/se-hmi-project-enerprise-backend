/**
 * The pgvector wire format.
 *
 * pgvector has no binding type in `pg`: a vector travels as the text literal
 * `'[a,b,c]'` and is cast in SQL (`$n::vector`). Every caller that writes or
 * queries an embedding therefore needs the same serializer and the same width,
 * so both live here — a seed written at one dimension and a query issued at
 * another would otherwise fail deep inside Postgres rather than at the boundary.
 */

/** Width of every stored embedding. `hsn.embedding` is declared `vector(1024)`. */
export const VECTOR_DIMENSIONS = 1024;

/** Serialize an embedding for a `::vector` parameter. */
export const toVectorLiteral = (values: number[]): string => `[${values.join(',')}]`;
