/**
 * Upload configuration — the single source of truth for every file type.
 *
 * Add a new type by adding an entry here (and a handler in upload.registry.ts).
 * The pipeline validates each uploaded file against the matching entry.
 */
export interface UploadConfig {
  extensions: string[]; // lowercase, with dot, e.g. ['.csv', '.xlsx']
  mimeTypes: string[]; // allowed content types (empty = any)
  maxBytes: number;
  keyPrefix: string; // S3 key prefix for this type
}

export const UPLOAD_CONFIGS = {
  bom: {
    // .xls (legacy) isn't supported by the xlsx->csv converter — use .csv/.xlsx.
    extensions: ['.csv', '.xlsx'],
    mimeTypes: [
      'text/csv',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/octet-stream', // some clients send this for csv/xlsx
    ],
    // We send CSV text to the model, so Bedrock's ~4.5 MB document limit doesn't
    // apply. This caps the raw upload (held in memory during parsing).
    maxBytes: 20 * 1024 * 1024,
    keyPrefix: 'bom-files', // -> s3://<bucket>/bom-files/<orgId>/<uuid>-<filename>
  },

  gerber: {
    extensions: ['.zip'],
    mimeTypes: [
      'application/zip',
      'application/x-zip-compressed',
      'multipart/x-zip',
      // Browsers routinely send this for .rar (and for .zip on some platforms);
      // the extension check above is what actually narrows the type.
      'application/octet-stream',
    ],
    // Nothing opens the archive, so this only bounds what we hold in memory on the
    // way to S3.
    maxBytes: 100 * 1024 * 1024,
    keyPrefix: 'gerber-files',
  },

  // Pick & Place
  pnp: {
    // .xls (legacy) is excluded for the same reason as the BOM: the xlsx->csv
    // converter this repo uses can't read it.
    extensions: ['.csv', '.xlsx'],
    mimeTypes: [
      'text/csv',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/octet-stream',
    ],
    maxBytes: 20 * 1024 * 1024,
    keyPrefix: 'pnp-files',
  },
  /**
   * The general document: KYC papers at onboarding, the invoices and inward invoices a
   * project accumulates stage by stage, anything else with no parsed shape of its own.
   *
   * Store-only — deliberately NO handler in upload.registry.ts. Every upload already
   * writes a `documents` row, so for this type that record IS the persist step; adding a
   * handler would only write the same row twice. The permissive extension list is the
   * point: what arrives here is whatever a company was asked for, not a format we parse.
   */
  document: {
    extensions: [
      '.pdf',
      '.png',
      '.jpg',
      '.jpeg',
      '.webp',
      '.doc',
      '.docx',
      '.xls',
      '.xlsx',
      '.csv',
      '.zip',
    ],
    // Left open: scans and exports reach us as too many near-synonymous content types
    // (and browsers routinely send application/octet-stream for all of them) to enumerate
    // usefully. The extension list above is what actually narrows the type.
    mimeTypes: [],
    // Nothing opens the file, so this only bounds what we hold in memory on the way to S3.
    maxBytes: 25 * 1024 * 1024, // 25MB
    keyPrefix: 'documents',
  },

  /**
   * A file attached to a message in a project's customer<->vendor chat.
   *
   * Store-only, like the general document above — deliberately NO handler in
   * upload.registry.ts: the `documents` row every upload writes IS the record, and the chat
   * message points at it.
   *
   * Its own type rather than reusing `document`, for two reasons. The limits differ — this is
   * something dropped into a conversation, not the archive the general store has to allow. And
   * the key prefix is load-bearing: `resolveAttachment` (chat.service.ts) refuses any key that
   * does not sit under it, so a sender cannot quote one of their OTHER files — a KYC paper, a
   * BOM — and have chat hand it to the counterparty. Reusing `document` would erase that line.
   *
   * Only `document` reads a caller-supplied `projectId` (see upload.controller.ts), which is
   * what writes the `document_shares` row placing a file on a project. An upload of this type
   * therefore lands unattached, on purpose: at upload time there is no thread yet, so there is
   * nothing to say who the file is for. The share is written later, when the message is sent
   * and the counterparty is known — see chat.service.ts `attachmentAudience`.
   */
  'chat-attachment': {
    extensions: [
      '.pdf',
      '.png',
      '.jpg',
      '.jpeg',
      '.webp',
      '.csv',
      '.xlsx',
      '.doc',
      '.docx',
      '.zip',
    ],
    // Left open for the same reason as the general document: what people attach reaches us as
    // too many near-synonymous content types to enumerate. The extensions narrow the type.
    mimeTypes: [],
    // Nothing opens the file, so this only bounds what we hold in memory on the way to S3.
    maxBytes: 10 * 1024 * 1024, // 10MB
    keyPrefix: 'chat-attachments',
  },
} satisfies Record<string, UploadConfig>;

export type UploadType = keyof typeof UPLOAD_CONFIGS;

export const UPLOAD_TYPES = Object.keys(UPLOAD_CONFIGS) as UploadType[];

export const isUploadType = (t: string): t is UploadType => t in UPLOAD_CONFIGS;
