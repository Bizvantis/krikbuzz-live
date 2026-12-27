import { ZodError } from 'zod';
import { log } from './log.js';

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/** Parse a request body with a zod schema, turning failures into 400s. */
export function parse(schema, data) {
  const result = schema.safeParse(data ?? {});
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`);
    throw new HttpError(400, 'Invalid request', { issues });
  }
  return result.data;
}

export function errorHandler(err, req, res, _next) {
  if (res.headersSent) {
    // A streamed reply failed half way. Cut the connection so the client sees an
    // error, instead of a truncated body that looks like a complete one.
    log.error('stream failed', { path: req.path, err: err.message });
    return res.destroy();
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, ...err.extra });
  }
  if (err instanceof ZodError) return res.status(400).json({ error: 'Invalid request' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON body' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Body too large' });
  log.error('unhandled error', { path: req.path, err: err.message, stack: err.stack });
  res.status(500).json({ error: 'Something went wrong' });
}
