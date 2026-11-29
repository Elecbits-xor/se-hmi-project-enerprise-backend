import type {
  AnyClientQuoteDocument,
  ClientQuoteRow,
  ClientQuoteTable,
} from './boxbuild.clientQuote.schema.js';

/**
 * The tables of a client quote document, whichever its version — what every reader of its rows,
 * columns and NRE goes through, so none of them branches on `schemaVersion` itself. A v1 document
 * is one table built from its own fields, keyed "quote". Its title is the quote's, which the
 * document does not hold, so it is empty; its notes stay the document's, as a v2 document's own
 * notes do.
 */
export const clientQuoteTables = (doc: AnyClientQuoteDocument): ClientQuoteTable[] =>
  doc.schemaVersion === 2
    ? doc.tables
    : [
        {
          key: 'quote',
          title: '',
          unitNote: null,
          columns: doc.columns,
          rows: doc.rows,
          // Absent on a v1 document is one INR column, and an absent or empty note is none.
          nreColumns: doc.nreColumns ?? ['INR'],
          nreNote: doc.nreNote || null,
          nre: doc.nre,
          notes: [],
        },
      ];

/** Every row of every table, in order. Row keys are unique across a document. */
export const clientQuoteRows = (doc: AnyClientQuoteDocument): ClientQuoteRow[] =>
  clientQuoteTables(doc).flatMap((table) => table.rows);
