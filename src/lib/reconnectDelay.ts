/** The server closes with this on a deploy or restart. */
const CLOSE_SERVICE_RESTART = 1012;

/**
 * Delay before reconnect attempt `attempts` after a close with `code`.
 *
 * Every client used to retry on the same 1s/2s/4s schedule, so a restart
 * (all sockets dropped at once) hit the fresh process with every reconnect in
 * the same second, and each one costs a user lookup plus a presence snapshot.
 * The multiplier spreads them over half to one-and-a-half times the base; a
 * deliberate restart starts from a longer base because the server is still
 * booting.
 *
 * `worked` is false for a socket that has never carried a frame. That is most
 * likely a network that blocks WebSockets outright (school filters), where
 * every retry is a handshake that cannot succeed, so it backs off to a minute
 * instead of 15 s. A socket that has worked keeps the short cap: when the
 * server comes back, it is back within seconds.
 *
 * Its own module, with no imports, so it can be unit-tested outside the
 * bundle: src/lib/ws.ts pulls in build-time globals.
 */
export function reconnectDelay(
  code: number,
  attempts: number,
  rand = Math.random(),
  worked = true,
): number {
  const cap = worked ? 15_000 : 60_000;
  const base = code === CLOSE_SERVICE_RESTART ? 3000 : Math.min(1000 * 2 ** attempts, cap);
  return Math.round(base * (0.5 + rand));
}
