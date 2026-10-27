import { createHash } from 'node:crypto';

/**
 * The fingerprint of what a generated document was rendered from: the PO and PI keep it on their
 * agreement, every other generated PDF on its `documents` row. A stored file whose fingerprint
 * still matches is current, so the request presigns it instead of rendering again.
 *
 * `JSON.stringify` with the keys SORTED, because V8's key order follows insertion order and a
 * harmless refactor that builds the model's fields in a different sequence would otherwise
 * regenerate every stored PDF on the platform at once.
 */
export const hashDocumentModel = (value: unknown): string => {
  const stable = JSON.stringify(value, (_key, val: unknown) => {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const row = val as Record<string, unknown>;
      return Object.keys(row)
        .sort()
        .reduce<Record<string, unknown>>((acc, key) => {
          acc[key] = row[key];
          return acc;
        }, {});
    }
    return val;
  });
  return createHash('sha256').update(stable).digest('hex');
};
