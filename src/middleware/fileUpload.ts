import type { RequestHandler } from 'express';
import createError from 'http-errors';
import multer, { MulterError } from 'multer';

/**
 * File-upload middleware.
 *
 * Parses a multipart body (field "files", one or many) into memory and hands the
 * files to the route via `req.files`. Multer's own errors are translated into
 * http-errors so the central errorHandler returns the standard envelope.
 *
 * These global caps are a safety net; each upload type narrows them further in
 * its own config (see features/uploads/upload.config.ts).
 */
const MAX_FILES = 5;
const MAX_BYTES = 100 * 1024 * 1024; // 100MB

// Browsers send the filename as raw UTF-8 in Content-Disposition, but busboy decodes it as
// latin1 unless told otherwise — so "操作指导书.pdf" was stored and shown as "æä½æå¯¼ä¹¦.pdf".
const multerUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: MAX_FILES },
  defParamCharset: 'utf8',
});

/** Multer's errors as the http-errors the errorHandler answers with; anything else unchanged. */
const toHttpError = (err: unknown, maxFiles: number): unknown => {
  if (!(err instanceof MulterError)) return err;
  if (err.code === 'LIMIT_FILE_SIZE') {
    return createError(413, 'A file exceeds the maximum size');
  }
  if (err.code === 'LIMIT_FILE_COUNT') {
    return createError(400, `Too many files (max ${maxFiles})`);
  }
  return createError(400, err.message);
};

export const receiveFiles: RequestHandler = (req, res, next) => {
  multerUpload.array('files', MAX_FILES)(req, res, (err: unknown) => {
    if (err) return next(toHttpError(err, MAX_FILES));
    next();
  });
};

/**
 * One file from the multipart field `field`, into memory as `req.file`, for a route that reads a
 * file rather than storing it (a workbook to import). The route sets its own size cap, far below
 * the shared one, and the body may hold nothing else: any text field or second file is a 400, so
 * no part of the request is buffered beyond the one file. A request with no file passes through
 * with `req.file` unset, for the route to refuse.
 */
export const receiveFile = (field: string, maxBytes: number): RequestHandler => {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes, files: 1, fields: 0 },
    defParamCharset: 'utf8',
  }).single(field);
  return (req, res, next) => {
    upload(req, res, (err: unknown) => {
      if (err) return next(toHttpError(err, 1));
      next();
    });
  };
};
