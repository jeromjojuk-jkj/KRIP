'use strict';

/** An error whose message is safe to show to the caller, with an HTTP status. */
class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/** A courier, payment or map service failed or refused. */
class ProviderError extends Error {
  constructor(message, { status = 502, details } = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

module.exports = { HttpError, ProviderError };
