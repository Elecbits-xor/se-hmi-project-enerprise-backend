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
} satisfies Record<string, UploadConfig>;

export type UploadType = keyof typeof UPLOAD_CONFIGS;

export const UPLOAD_TYPES = Object.keys(UPLOAD_CONFIGS) as UploadType[];

export const isUploadType = (t: string): t is UploadType => t in UPLOAD_CONFIGS;
