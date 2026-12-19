// Which wisp servers work from this device. A server that answers on one
// school network is black-holed on the next, so the order in the profile is
// only a guess: each one is asked to carry a real HTTP request, in that order,
// and the first that does is used while the rest are still being asked.
import { parseHead, requestBytes } from "./http.mjs";
import { httpTarget, timed } from "./sources.mjs";
import { wispConnect } from "./wisp.mjs";

/** The response head's status, once enough of it has arrived. */
async function statusOf(read) {
  let bytes = new Uint8Array(0);
  for (;;) {
    const chunk = await read();
    if (!chunk) throw new Error("http: no response");
    const joined = new Uint8Array(bytes.length + chunk.length);
    joined.set(bytes);
    joined.set(chunk, bytes.length);
    bytes = joined;
    const head = parseHead(bytes);
    if (head) return head.status;
  }
}

/**
 * Resolves with the status when `wisp` carries a GET for the plain-HTTP
 * `testUrl` and an HTTP answer comes back. A socket that opens is not enough:
 * some networks let the upgrade through and then drop every stream. Any status
 * will do, since it is the host's answer and the tunnel is what is tested (a
 * mirror that has no m.json yet answers 404). Only the head is read; the body
 * is not worth the tunnel's time.
 */
export async function probeOne(wisp, testUrl, { timeout = 6000, connect = wispConnect } = {}) {
  const target = httpTarget(testUrl);
  let conn;
  try {
    conn = await connect(wisp, { timeout });
    const stream = conn.open(target.host, target.port);
    try {
      stream.write(requestBytes(target.hostHeader, target.path));
      return await timed(statusOf(stream.read), timeout);
    } finally {
      stream.close();
    }
  } finally {
    conn?.close();
  }
}

/**
 * Asks each of `wisps` in turn and calls `report({ ok, bad, done })` after
 * every answer, so the first working one can be used before the list is
 * through. One at a time on purpose: all at once would open a socket to every
 * server from every tab of every visitor.
 */
export async function probeList(wisps, testUrl, report, opts) {
  const ok = [];
  const bad = [];
  if (!wisps.length) report({ ok, bad, done: true });
  for (const wisp of wisps) {
    try {
      await probeOne(wisp, testUrl, opts);
      ok.push(wisp);
    } catch {
      bad.push(wisp);
    }
    report({ ok: [...ok], bad: [...bad], done: ok.length + bad.length === wisps.length });
  }
  return ok;
}
