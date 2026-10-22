import type {
  DocumentKindSnapshot,
  GlobalDocumentKindRow,
} from '../../db/schema/index.js';
import type { DocumentKind } from './document-kind.types.js';

/**
 * Row -> response mappers for the document kinds. Pure, no I/O, so the service stays rules +
 * orchestration. The return type is the Zod-inferred DTO, which is what makes a schema change fail
 * to compile here until the mapper follows it.
 */
export const toDocumentKind = (row: GlobalDocumentKindRow): DocumentKind => ({
  id: row.id,
  code: row.code,
  name: row.name,
  description: row.description,
  status: row.status,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/** What a `documents` row freezes: enough to read as the kind did, with no join. */
export const toDocumentKindSnapshot = (kind: DocumentKind): DocumentKindSnapshot => ({
  id: kind.id,
  code: kind.code,
  name: kind.name,
});
