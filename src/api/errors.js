/** An error with an HTTP status and a stable machine-readable code for the `{ ok:false, error }` envelope. */
export class ApiError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const notFound = (what) => new ApiError(404, 'NOT_FOUND', `${what} not found`);

export const errorBody = (code, message) => ({ ok: false, error: { code, message } });
