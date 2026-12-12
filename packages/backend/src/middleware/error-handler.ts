import type { ErrorRequestHandler } from 'express';
import multer from 'multer';
import { ValidateError } from 'tsoa';
import { env } from '../config/env.js';
import { AppError, ValidationError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  // tsoa request validation. Only paths and messages are returned: never echo submitted
  // values, which can be passwords or document text.
  if (err instanceof ValidateError) {
    return new ValidationError(
      'Request validation failed',
      Object.entries(err.fields).map(([path, field]) => ({ path, message: field.message })),
    );
  }
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return new AppError('FILE_TOO_LARGE', 413, `Files can be at most ${env.MAX_UPLOAD_MB} MB.`);
    }
    return new AppError('INVALID_UPLOAD', 400, 'Upload one file in the "file" field.');
  }
  // Errors raised by Express' body parser carry a `type`.
  const type =
    typeof err === 'object' && err !== null ? (err as { type?: unknown }).type : undefined;
  if (type === 'entity.parse.failed') {
    return new AppError('INVALID_JSON', 400, 'Request body is not valid JSON');
  }
  if (type === 'entity.too.large') {
    return new AppError('PAYLOAD_TOO_LARGE', 413, 'Request body is too large');
  }
  // Other client errors from Express, body-parser or busboy (aborted request, unsupported
  // charset, malformed path encoding) keep their 4xx status with a generic message.
  const status =
    typeof err === 'object' && err !== null ? (err as { status?: unknown }).status : undefined;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return new AppError('BAD_REQUEST', status, 'The request could not be processed');
  }
  return new AppError('INTERNAL_ERROR', 500, 'Something went wrong');
}

/** Single place errors are formatted. Never leaks stack traces or internal messages. */
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const appError = toAppError(err);
  const log = req.log ?? logger;
  if (appError.status >= 500) {
    log.error({ err }, 'request failed');
  }
  res.status(appError.status).json({
    error: {
      code: appError.code,
      message: appError.message,
      ...(appError.details !== undefined ? { details: appError.details } : {}),
    },
  });
};
