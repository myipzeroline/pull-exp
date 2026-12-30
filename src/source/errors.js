/** Base class for everything that goes wrong while reading the source site. */
export class SourceError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** The page has no SvelteKit `kit.start(..., { data })` payload (layout changed, block page, etc.). */
export class KitDataNotFoundError extends SourceError {}

/** The embedded data contains something other than plain literals; we refuse to evaluate it. */
export class UnsupportedSyntaxError extends SourceError {}

/** The payload parsed, but its shape is not what the parsers expect. */
export class SourceShapeError extends SourceError {}

/** The source site itself reports that its backend is down (`isSystemDown: true`). */
export class SourceDownError extends SourceError {}

/** Non-success HTTP status from the source. */
export class SourceHttpError extends SourceError {
  constructor(status, url) {
    super(`HTTP ${status} from ${url}`);
    this.status = status;
    this.url = url;
  }
}
