import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { db } from "../data/db";
import { users } from "../data/schema";
import { getUserFromAccessToken } from "../lib/auth";
import { bannedOnProfile, CHECK_PURPOSES, checkBind, checkFailure, checkLevel, checks, siteHead } from "../lib/check";
import { deviceContext } from "../lib/devicePayload";
import { isWatched, recordRiskEvent, WATCH_DAYS } from "../lib/intelligence";
import { peekBlockedNetwork, visitNetwork } from "../lib/ipLight";
import { realClientIp } from "../lib/request-ip";
import {
  extractWispTokenFromUri,
  mintWispToken,
  verifyWispToken,
  wispTokenEnabled,
} from "../lib/wispToken";
import { WISP_WIRE_TYPE, decodeWispReq, encodeWispRes, type WispTokenResWire } from "../../src/lib/wispWire";

// Per address, like the device hello: every browser behind a school's NAT
// makes one check a day, most of them in the same hour.
export const CHECK_PER_MINUTE = 600;
const limit = {
  config: {
    rateLimit: { max: CHECK_PER_MINUTE, timeWindow: "1 minute", keyGenerator: (req: FastifyRequest) => `ip:${realClientIp(req)}` },
  },
};
const DAY_MS = 24 * 60 * 60_000;
const OFF = { error: "The browser check is not available" };

const isWireContentType = (ct: unknown) =>
  typeof ct === "string" && (ct.includes("protobuf") || ct.includes("octet-stream"));

type Handler = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
// A check route that throws answers 503, which the page reads as "the check
// could not be made" and lets the person on. Written down, so it is noticed.
const failOpen =
  (name: string, handler: Handler): Handler =>
  async (req, reply) => {
    try {
      return await handler(req, reply);
    } catch (err) {
      checkFailure(`${name} threw, check skipped`, err);
      return isWireContentType(req.headers["content-type"])
        ? reply.status(503).send()
        : reply.status(503).send(OFF);
    }
  };
// The site the page says its frame was opened on. Its word, for the history.
const siteOf = (body: { s?: unknown }) => (typeof body.s === "string" ? body.s.slice(0, 100) : "");

// Who solves a puzzle at the gate: "risky" (default) visitors on a VPN, proxy,
// Tor or hosting network that is not a school's; "all" every visitor, like
// ahki did; "off" nobody (the silent checks still run).
const GATE_CAPTCHA = (process.env.AHKI_GATE_CAPTCHA ?? "").trim() || "risky";

/** The browser check's page, its challenge and its verdict. Every route here
 * keeps nothing in the process (the challenge and the pass are signed, the
 * results go to the package's own database), so the api workers serve them. */
export async function checkRoutes(fastify: FastifyInstance) {
  // Accept masked protobuf envelopes on /api/check/start and /api/check/finish
  // alongside legacy application/json for rolling-deploy compatibility.
  fastify.addContentTypeParser(
    ["application/x-protobuf", "application/octet-stream"],
    { parseAs: "buffer", bodyLimit: 512 * 1024 },
    (_req, body, done) => done(null, body),
  );

  const sendAsset = (reply: FastifyReply, name: string) => {
    const asset = checks()?.asset(name);
    if (!asset) return reply.status(404).send({ error: "Not found" });
    // Short: a fix to the page has to reach browsers the same day.
    return reply.header("Content-Type", asset.type).header("Cache-Control", "public, max-age=300").send(asset.body);
  };

  // Opened in a frame by src/lib/check.ts, from every origin the app is served
  // on, so it must stay frameable. Served at neutral /api/t/p and legacy /api/check/page.
  const handlePage: Handler = async (_req, reply) => sendAsset(reply, "page");
  fastify.get("/api/check/page", handlePage);
  fastify.get("/api/t/p", handlePage);

  // Asked by Caddy (forward_auth) before it serves a site's page: 204 lets the
  // request through to the site, 401 carries the gate page, which Caddy sends
  // in its place with a 200. Anything else, or no answer, and Caddy serves the
  // site: the gate fails open. Not rate limited, because a refusal here would
  // reach the visitor as the page.
  const headerText = (req: FastifyRequest, name: string, max = 200): string | undefined => {
    const v = req.headers[name];
    return typeof v === "string" && v ? v.slice(0, max) : undefined;
  };
  // Strip query string and fragment so tokens in query params are never logged.
  const cleanPath = (raw: unknown): string | undefined => {
    if (typeof raw !== "string" || !raw) return undefined;
    const end = raw.search(/[?#]/);
    const p = (end >= 0 ? raw.slice(0, end) : raw).slice(0, 200);
    return p || undefined;
  };
  const requestTelemetry = (req: FastifyRequest, opts?: { ref?: unknown; path?: unknown; useHeaderReferer?: boolean }) => ({
    referer: opts?.useHeaderReferer
      ? headerText(req, "referer", 500)
      : typeof opts?.ref === "string" && opts.ref
        ? opts.ref.slice(0, 500)
        : undefined,
    path: cleanPath(opts?.path),
    acceptLanguage: headerText(req, "accept-language", 120),
    accept: headerText(req, "accept", 160),
    secChUa: headerText(req, "sec-ch-ua", 200),
    secChUaPlatform: headerText(req, "sec-ch-ua-platform", 40),
    secChUaMobile: headerText(req, "sec-ch-ua-mobile", 8),
    secFetchSite: headerText(req, "sec-fetch-site", 32),
    secFetchMode: headerText(req, "sec-fetch-mode", 32),
    secFetchDest: headerText(req, "sec-fetch-dest", 32),
  });

  fastify.get("/api/check/gate", { config: { rateLimit: false } }, async (req, reply) => {
    const a = checks();
    if (!a) return reply.status(204).send();
    try {
      const userAgent = String(req.headers["user-agent"] ?? "").slice(0, 300);
      const ip = realClientIp(req);
      const referer = headerText(req, "referer", 500);
      const pinned = a.isDecoyPinned?.({ ip, cookie: req.headers.cookie, referer });
      if (!pinned?.pinned && (a.gateAllowed(req.headers.cookie, userAgent, ip, referer) || (await a.gateAllowedCrawler?.(userAgent, ip)))) {
        return reply.status(204).send();
      }
      const site = req.headers["x-ahki-site"] === "fern" ? "fern" : "cherri";
      const cachedBlock = peekBlockedNetwork(ip);
      const host = headerText(req, "x-forwarded-host", 100) ?? headerText(req, "host", 100) ?? site;
      const gateReq = {
        ip,
        userAgent,
        cookie: typeof req.headers.cookie === "string" ? req.headers.cookie.slice(0, 8192) : undefined,
        ...requestTelemetry(req, { path: headerText(req, "x-forwarded-uri", 500), useHeaderReferer: true }),
        blocked: !!cachedBlock,
        net: cachedBlock?.facts ?? null,
        site: host,
      };
      const res = a.gateResponse ? a.gateResponse(siteHead(site), gateReq) : { html: a.gatePage(siteHead(site), gateReq) };
      if (a.isPermanentDecoyReferer?.(referer) && a.pinDecoy) {
        // Resolve network facts off the gate hot path so Caddy's 1 s forward_auth
        // budget stays zero-I/O while non-shared IPs still get persisted in SQLite.
        void visitNetwork(ip, req.log)
          .then((net) => {
            a.pinDecoy?.({ ip, net: net.facts, reason: "ref:site.com" });
          })
          .catch(() => {});
      }
      if (res.cookie) reply.header("set-cookie", res.cookie);
      return reply
        .status(401)
        .header("content-type", "text/html; charset=utf-8")
        // A cached gate page would come back after the pass and loop.
        .header("cache-control", "private, no-store")
        .send(res.html);
    } catch (err) {
      checkFailure("gate threw, site served", err);
      return reply.status(204).send();
    }
  });

  // Asked by Caddy (forward_auth) before proxying a WebSocket upgrade to the
  // LAN wisp pool (/socket*). Accepts either a valid path ticket (/socket/s/<t>/)
  // or a valid _cv gate cookie (same-origin sites). Fails open when the check
  // or WISP_TOKEN_SECRET is not configured, and answers 403 (never HTML) on deny.
  fastify.get("/api/check/wisp-gate", { config: { rateLimit: false } }, async (req, reply) => {
    const a = checks();
    if (!a || !wispTokenEnabled()) return reply.status(204).send();
    try {
      const userAgent = String(req.headers["user-agent"] ?? "").slice(0, 300);
      const ip = realClientIp(req);
      const referer = headerText(req, "referer", 500);
      if (a.gateHeld?.(ip) || peekBlockedNetwork(ip) || a.isDecoyPinned?.({ ip, cookie: req.headers.cookie, referer }).pinned) {
        return reply.status(403).send();
      }
      const rawUri = headerText(req, "x-forwarded-uri", 500) ?? req.url;
      const tok = extractWispTokenFromUri(rawUri);
      if (tok) {
        const res = verifyWispToken(tok, { userAgent, ip });
        if (res.ok) return reply.header("x-wisp-nonce", res.nonce).status(204).send();
        return reply.status(403).send();
      }
      if (a.gateAllowed(req.headers.cookie, userAgent, ip, referer)) {
        return reply.status(204).send();
      }
      return reply.status(403).send();
    } catch (err) {
      checkFailure("wisp gate threw, upgrade allowed", err);
      return reply.status(204).send();
    }
  });

  const handleWispToken = failOpen("wisp token", async (req, reply) => {
    const wire = Buffer.isBuffer(req.body) || isWireContentType(req.headers["content-type"]);
    const sendWisp = (payload: WispTokenResWire) => {
      if (wire) {
        return reply
          .status(200)
          .header("Content-Type", WISP_WIRE_TYPE)
          .header("Cache-Control", "private, no-store")
          .send(Buffer.from(encodeWispRes(payload)));
      }
      if (payload.status === "ok") return { status: "ok", token: payload.token, exp: payload.exp };
      if (payload.status === "off") return { status: "off" };
      if (payload.status === "check") return reply.status(401).send({ error: "Verification required", check: "wisp" });
      return reply.status(403).send({ error: "Verification failed", status: "fail" });
    };
    const a = checks();
    if (!a || !wispTokenEnabled()) return sendWisp({ status: "off" });
    const rawBody = wire
      ? Buffer.isBuffer(req.body)
        ? decodeWispReq(req.body)
        : null
      : req.body && typeof req.body === "object"
        ? (req.body as { pass?: unknown; d?: unknown })
        : {};
    if (!rawBody) return sendWisp({ status: "fail" });
    const body = rawBody as { pass?: unknown; d?: unknown };
    const ip = realClientIp(req);
    const userAgent = String(req.headers["user-agent"] ?? "").slice(0, 300);
    const referer = headerText(req, "referer", 500);
    const ctx = deviceContext(req, body);
    const bind = checkBind(req, ctx);
    const pin = a.isDecoyPinned?.({ ip, bind, cookie: req.headers.cookie, referer });
    if (pin?.pinned) {
      if (a.isPermanentDecoyReferer?.(referer)) {
        const dc = a.gateDecoyCookie?.(userAgent, true);
        if (dc) reply.header("set-cookie", dc);
        a.pinDecoy?.({ bind, reason: "ref:site.com" });
        void visitNetwork(ip, req.log)
          .then((net) => {
            a.pinDecoy?.({ ip, bind, net: net.facts, reason: "ref:site.com" });
          })
          .catch(() => {});
      }
      return sendWisp({ status: "fail" });
    }
    if (a.gateHeld?.(ip) || peekBlockedNetwork(ip)) {
      return sendWisp({ status: "fail" });
    }
    let authorized = a.gateAllowed(req.headers.cookie, userAgent, ip, referer);
    if (!authorized && typeof body.pass === "string" && body.pass) {
      // Only a gate or wisp pass (both enforce GATE_FAIL_MASK + JS proof) can
      // mint a Wisp ticket — never a "sync" pass, which does not fail bots.
      const pass =
        a.verifyPass(body.pass, { purpose: "wisp", bind }) ??
        a.verifyPass(body.pass, { purpose: "gate", bind });
      if (pass) authorized = true;
    }
    if (!authorized) {
      return sendWisp({ status: "check" });
    }
    const minted = mintWispToken({ userAgent, ip });
    if (!minted) return sendWisp({ status: "off" });
    return sendWisp({ status: "ok", token: minted.token, exp: minted.exp });
  });
  fastify.post("/api/check/wisp-token", limit, handleWispToken);
  fastify.post("/api/t/w", limit, handleWispToken);

  const handleAsset: Handler = async (req, reply) => {
    const { file } = req.params as { file: string };
    return file === "page" ? reply.status(404).send({ error: "Not found" }) : sendAsset(reply, file);
  };
  fastify.get("/api/check/a/:file", handleAsset);
  fastify.get("/api/t/a/:file", handleAsset);

  const handleList: Handler = async (req, reply) => {
    const a = checks();
    if (!a) return reply.status(503).send(OFF);
    const query = req.query as { v?: string; p?: string; b?: string };
    // ?b=2 selects the active per-build key; ?b=1 keeps the legacy wire key for
    // 4h-cached clients under a distinct CDN cache key; omitted returns JSON.
    const wireFmt: "wire" | "wire-legacy" | undefined = !a.wire
      ? undefined
      : query.b === "2"
        ? "wire"
        : query.b === "1"
          ? "wire-legacy"
          : typeof req.headers.accept === "string" && req.headers.accept.includes("protobuf")
            ? "wire"
            : undefined;
    const { body, version, type } = a.list(query.p === "deep" ? "deep" : undefined, wireFmt);
    // The page asks for the version its challenge named, so that address
    // never changes what it returns.
    const pinned = query.v === version;
    return reply
      .header("Content-Type", type ?? "application/json; charset=utf-8")
      .header("Cache-Control", pinned ? "public, max-age=31536000, immutable" : "no-cache")
      .send(body);
  };
  fastify.get("/api/check/list", handleList);
  fastify.get("/api/check/m", handleList);
  fastify.get("/api/t/m", handleList);

  const unwrapWire = (
    decoded: { data: Record<string, unknown>; legacy: boolean } | Record<string, unknown> | null,
  ): { data: Record<string, unknown>; legacy: boolean } | null => {
    if (!decoded) return null;
    if ("data" in decoded && "legacy" in decoded && typeof decoded.legacy === "boolean" && decoded.data && typeof decoded.data === "object") {
      return decoded as { data: Record<string, unknown>; legacy: boolean };
    }
    return { data: decoded as Record<string, unknown>, legacy: false };
  };

  const handleStart = failOpen("check start", async (req, reply) => {
    const a = checks();
    const wire = !!a?.wire && (Buffer.isBuffer(req.body) || isWireContentType(req.headers["content-type"]));
    if (!a) return wire ? reply.status(503).send() : reply.status(503).send(OFF);
    let useLegacyKey = false;
    const sendStart = (payload: { status: "challenge" | "blocked"; decoy?: boolean; token?: string; trace?: string; task?: Record<string, unknown> }) => {
      if (!wire || !a.wire) return payload;
      return reply
        .status(200)
        .header("Content-Type", a.wire.contentType)
        .header("Cache-Control", "private, no-store")
        .send(Buffer.from(a.wire.encodeStartRes(payload, useLegacyKey)));
    };
    let rawBody: Record<string, unknown> | null = null;
    if (wire && a.wire) {
      const dec = Buffer.isBuffer(req.body) ? unwrapWire(a.wire.decodeStartReq(req.body)) : null;
      if (dec) {
        rawBody = dec.data;
        useLegacyKey = dec.legacy;
      }
    } else if (req.body && typeof req.body === "object") {
      rawBody = req.body as Record<string, unknown>;
    } else {
      rawBody = {};
    }
    if (!rawBody) return sendStart({ status: "blocked" });
    const body = rawBody as {
      purpose?: unknown;
      d?: unknown;
      s?: unknown;
      v?: unknown;
      ref?: unknown;
      path?: unknown;
      e?: unknown;
    };
    const purpose = CHECK_PURPOSES.find((p) => p === body.purpose);
    if (!purpose) return wire ? sendStart({ status: "blocked" }) : reply.status(400).send({ error: "Unknown purpose" });
    const ctx = deviceContext(req, body);
    const userAgent = String(req.headers["user-agent"] ?? "").slice(0, 300);
    const v = typeof body.v === "number" ? body.v : undefined;
    const headers = requestTelemetry(req, { ref: body.ref, path: body.path });
    const headerRef = headerText(req, "referer", 500);
    const effectiveRef = a.isFilterVendorReferer?.(headers.referer)
      ? headers.referer
      : a.isFilterVendorReferer?.(headerRef)
        ? headerRef
        : headers.referer;
    const startIp = realClientIp(req);
    const startBind = checkBind(req, ctx);
    const permRef = !!a.isPermanentDecoyReferer?.(effectiveRef);
    const existingPin = a.isDecoyPinned?.({ ip: startIp, bind: startBind, cookie: req.headers.cookie });
    if (permRef || existingPin?.pinned) {
      const net = await visitNetwork(startIp, req.log);
      if (permRef) a.pinDecoy?.({ ip: startIp, bind: startBind, net: net.facts, reason: "ref:site.com" });
      const dc = a.gateDecoyCookie?.(userAgent, permRef || !!existingPin?.permanent);
      if (dc) reply.header("set-cookie", dc);
      a.blocked({
        bind: startBind,
        userId: null,
        ip: startIp,
        userAgent,
        net: net.facts,
        site: siteOf(body),
        headers: { ...headers, referer: effectiveRef },
        env: body.e,
        purpose,
      });
      return sendStart(purpose === "gate" ? { status: "blocked", decoy: true } : { status: "blocked" });
    }

    if (purpose === "sync") {
      // A browser's daily report, signed in or not: every visitor makes one
      // on page load. A visitor on a refused host is refused here, before
      // anything runs; the page shows its failure screen for "blocked".
      const ip = realClientIp(req);
      const net = await visitNetwork(ip, req.log);
      const me = await getUserFromAccessToken(req);
      if (net.blocked && !(await a.gateAllowedCrawler?.(userAgent, ip))) {
        a.blocked({ bind: checkBind(req, ctx), userId: me?.id ?? null, ip, userAgent, net: net.facts, site: siteOf(body), headers, env: body.e });
        return sendStart({ status: "blocked" });
      }
      if (!me) {
        return sendStart(
          a.start({ purpose, userId: null, bind: checkBind(req, ctx), level: 0, captcha: false, userAgent, v, headers, env: body.e }) as {
            status: "challenge";
            token: string;
            trace: string;
            task: Record<string, unknown>;
          },
        );
      }
      // It asks for a puzzle only from a watched account that has not solved
      // one during this watch.
      const [row] = await db.select({ watchedUntil: users.watchedUntil }).from(users).where(eq(users.id, me.id)).limit(1);
      const captcha = isWatched(row?.watchedUntil) && Date.now() - (a.lastCaptchaAt(me.id) ?? 0) > WATCH_DAYS * DAY_MS;
      return sendStart(
        a.start({ purpose, userId: me.id, bind: checkBind(req, ctx), level: 2, captcha, userAgent, v, headers, env: body.e }) as {
          status: "challenge";
          token: string;
          trace: string;
          task: Record<string, unknown>;
        },
      );
    }
    if (purpose === "gate" || purpose === "wisp") {
      // The check in front of a whole site (gate) or a cross-origin Wisp ticket
      // (wisp). Refused hosts and held IPs are refused; a puzzle per AHKI_GATE_CAPTCHA.
      const ip = realClientIp(req);
      const net = await visitNetwork(ip, req.log);
      // An address whose gate checks keep failing on a driven browser (or a
      // refused cloud/AWS IP) gets refused (with decoy flag for the site gate).
      if (net.blocked || a.gateHeld?.(ip)) {
        a.blocked({ bind: checkBind(req, ctx), userId: null, ip, userAgent, net: net.facts, site: siteOf(body), headers, env: body.e, purpose });
        return sendStart(purpose === "gate" ? { status: "blocked", decoy: true } : { status: "blocked" });
      }
      const f = net.facts;
      const risky = !!f && !f.school && (f.vpn || f.proxy || f.tor || f.hosting);
      const captcha = GATE_CAPTCHA === "all" || (GATE_CAPTCHA === "risky" && risky);
      return sendStart(
        a.start({ purpose, userId: null, bind: checkBind(req, ctx), level: risky ? 1 : 0, captcha, userAgent, v, ip, net: net.facts, site: siteOf(body), headers, env: body.e }) as {
          status: "challenge";
          token: string;
          trace: string;
          task: Record<string, unknown>;
        },
      );
    }
    if (purpose === "daily") {
      // The day's puzzle for a gated feature: the mildest one, for everyone.
      const me = await getUserFromAccessToken(req);
      if (!me) return wire ? reply.status(401).send() : reply.status(401).send({ error: "Unauthorized" });
      return sendStart(
        a.start({ purpose, userId: me.id, bind: checkBind(req, ctx), level: 0, captcha: true, userAgent, v, headers, env: body.e }) as {
          status: "challenge";
          token: string;
          trace: string;
          task: Record<string, unknown>;
        },
      );
    }
    // A sign-in is only sent here once the server has flagged it, so it gets
    // the hardest puzzle; a sign-up gets one sized to what its browser shows.
    const level = purpose === "login" ? 2 : await checkLevel(req, ctx);
    return sendStart(
      a.start({ purpose, userId: null, bind: checkBind(req, ctx), level, captcha: true, userAgent, v, headers, env: body.e }) as {
        status: "challenge";
        token: string;
        trace: string;
        task: Record<string, unknown>;
      },
    );
  });
  fastify.post("/api/check/start", limit, handleStart);
  fastify.post("/api/check/s", limit, handleStart);
  fastify.post("/api/t/s", limit, handleStart);

  const handleFinish = failOpen("check finish", async (req, reply) => {
    const a = checks();
    const wire = !!a?.wire && (Buffer.isBuffer(req.body) || isWireContentType(req.headers["content-type"]));
    if (!a) return wire ? reply.status(503).send() : reply.status(503).send(OFF);
    let useLegacyKey = false;
    const sendFinish = (payload: { status: "success" | "fail"; pass?: string; decoy?: boolean }) => {
      if (wire && a.wire) {
        // Binary wire always returns HTTP 200 with a size-padded masked
        // protobuf envelope so status codes never leak fail or decoy verdicts.
        return reply
          .status(200)
          .header("Content-Type", a.wire.contentType)
          .header("Cache-Control", "private, no-store")
          .send(Buffer.from(a.wire.encodeFinishRes(payload, useLegacyKey)));
      }
      if (payload.status === "fail") {
        return reply.status(403).send({ error: "Verification failed", status: "fail", ...(payload.decoy ? { decoy: true } : {}) });
      }
      return { status: payload.status, pass: payload.pass };
    };
    let rawBody: Record<string, unknown> | null = null;
    if (wire && a.wire) {
      const dec = Buffer.isBuffer(req.body) ? unwrapWire(a.wire.decodeFinishReq(req.body)) : null;
      if (dec) {
        rawBody = dec.data;
        useLegacyKey = dec.legacy;
      }
    } else if (req.body && typeof req.body === "object") {
      rawBody = req.body as Record<string, unknown>;
    } else {
      rawBody = {};
    }
    if (!rawBody) return sendFinish({ status: "fail" });
    const body = rawBody as {
      token?: unknown;
      r?: unknown;
      s?: unknown;
      ref?: unknown;
      path?: unknown;
    };
    const me = await getUserFromAccessToken(req);
    const ip = realClientIp(req);
    const finishHeaders = requestTelemetry(req, { ref: body.ref, path: body.path });
    const finishHeaderRef = headerText(req, "referer", 500);
    if (!a.isFilterVendorReferer?.(finishHeaders.referer) && a.isFilterVendorReferer?.(finishHeaderRef)) {
      finishHeaders.referer = finishHeaderRef;
    }
    const out = await a.finish({
      token: body.token,
      results: body.r,
      userId: me?.id ?? null,
      ip,
      userAgent: String(req.headers["user-agent"] ?? "").slice(0, 300),
      headers: finishHeaders,
      // Cached by now for a page-load check, which asked at its start; for
      // the others this is the one cheap lookup, so every check carries the
      // network's provider, type and place.
      net: (await visitNetwork(ip, req.log)).facts,
      site: siteOf(body),
    });
    // A passed gate check sets the pass cookie; a flagged teacher extension
    // sets a decoy-pin cookie so subsequent loads immediately serve the
    // educational page without holding a shared school IP.
    if (out.gate) reply.header("set-cookie", out.gate);
    if (out.status === "fail") {
      return sendFinish({ status: "fail", decoy: out.decoy });
    }

    // Someone already signed in whose browser profile (fingerprint plus the
    // extensions on it) is also a banned account's. Recorded for staff; a
    // sign-up carries the same link into its risk score (routes/auth.ts).
    if (me && out.profile.x) {
      const banned = await bannedOnProfile(out.profile, me.id);
      if (banned.length)
        await recordRiskEvent({
          event: "device",
          action: "log",
          userId: me.id,
          username: me.username,
          ip,
          signals: ["linked_banned_ext"],
          detail: { links: banned.map((userId) => ({ userId, kind: "ext" })) },
        });
    }
    return sendFinish({ status: "success", pass: out.pass });
  });
  fastify.post("/api/check/finish", limit, handleFinish);
  fastify.post("/api/check/f", limit, handleFinish);
  fastify.post("/api/t/f", limit, handleFinish);
}
