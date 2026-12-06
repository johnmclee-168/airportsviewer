/**
 * Response helpers shared by the v1 and v2 routes of the mock API.
 */

/**
 * Sends a response after `delayMs`, to simulate a slow upstream. If the client
 * disconnects first (for example the app's upstream timeout fires), the pending
 * timer is cancelled so no work is done for a request nobody is waiting for.
 */
export function sendAfterDelay(res, delayMs, send) {
  const timer = setTimeout(send, delayMs);
  res.on("close", () => clearTimeout(timer));
}

/**
 * Wraps Express's req.query for the shared v2 parsers (ParamReader): one string
 * per name. A repeated parameter (?page=1&page=2) becomes "1,2" and so fails
 * validation instead of silently picking one of the values.
 */
export function queryReader(query) {
  return (name) => {
    const value = query[name];
    return value === undefined ? undefined : String(value);
  };
}
