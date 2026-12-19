import { createRequire } from "node:module";
import { describe, expect, test } from "bun:test";
import Fastify, { type FastifyRequest } from "fastify";
import { checkBind, checkPass, checks, dailyCheckDue, wantsPass } from "../lib/check";
import { checkRoutes } from "./check";

// The package is a clone under vendor/ (scripts/ahki-sync.sh), not part of
// this repository. Without it the server runs with the check off, and so do
// these.
const on = !!checks();
const CHROME = "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const req = { headers: {}, ip: "203.0.113.9", socket: { remoteAddress: "203.0.113.9" } } as unknown as FastifyRequest;

async function app() {
  const fastify = Fastify();
  await fastify.register(checkRoutes);
  return fastify;
}
const post = (fastify: Awaited<ReturnType<typeof app>>, url: string, payload: object) =>
  fastify.inject({ method: "POST", url, payload, headers: { "user-agent": CHROME } });

test("the server's entry can be loaded by require, the way pm2 starts it", () => {
  // pm2's Bun wrapper require()s server/index.ts. A top-level await anywhere
  // in what that imports makes the require throw, and prod crash-loops. The
  // entry itself listens on a port, so this loads the module that once had
  // one; a fresh process, because this one has already imported it.
  const file = new URL("../lib/check.ts", import.meta.url).pathname;
  const run = Bun.spawnSync([process.execPath, "-e", `require(${JSON.stringify(file)})`], { env: { ...process.env, NODE_ENV: "test" } });
  expect(run.stderr.toString()).not.toContain("async module");
  expect(run.exitCode).toBe(0);
});

test("a pass is tied to the device id, or to the address without one", () => {
  expect(checkBind(req, { did: "abc" })).toBe("did:abc");
  expect(checkBind(req, { did: null })).toStartWith("ip:");
});

test("no daily puzzle is due while puzzles are not configured", () => {
  // The test environment sets no GEETEST_ID: a gated feature must stay open.
  expect(dailyCheckDue("someone", { chk: "" })).toBe(false);
});

describe.skipIf(!on)("with the package", () => {
  test("only a build that sends chk is asked for a pass", () => {
    expect(wantsPass({ username: "a", chk: "" })).toBe(true);
    expect(wantsPass({ username: "a" })).toBe(false);
    expect(wantsPass(null)).toBe(false);
  });

  test("the page, its scripts and the list are served, and nothing else", async () => {
    const fastify = await app();
    const page = await fastify.inject({ url: "/api/check/page" });
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-type"]).toContain("text/html");
    expect((await fastify.inject({ url: "/api/check/a/check.js" })).headers["content-type"]).toContain("javascript");
    expect((await fastify.inject({ url: "/api/check/a/tmark.js" })).statusCode).toBe(200);
    expect((await fastify.inject({ url: "/api/check/a/page" })).statusCode).toBe(404);
    expect((await fastify.inject({ url: "/api/check/a/..%2Fserver%2Findex.ts" })).statusCode).toBe(404);
    const { version } = checks()!.list();
    expect((await fastify.inject({ url: `/api/check/list?v=${version}` })).headers["cache-control"]).toContain("immutable");
    expect((await fastify.inject({ url: "/api/check/list?v=old" })).headers["cache-control"]).toBe("no-cache");
  });

  test("a sign-up check runs signed out and its pass opens only a sign-up from the same browser", async () => {
    const fastify = await app();
    const start = await post(fastify, "/api/check/start", { purpose: "signup" });
    expect(start.statusCode).toBe(200);
    const ch = start.json() as { status: string; token: string; task: { ext?: string } };
    expect(ch.status).toBe("challenge");
    expect(ch.task.ext).toBe(checks()!.list().version);

    const done = await post(fastify, "/api/check/finish", { token: ch.token, r: { tm: "ab".repeat(16), bot: 0 } });
    expect(done.statusCode).toBe(200);
    const { pass } = done.json() as { pass: string };
    // inject() comes from 127.0.0.1, which is what the pass was tied to.
    const local = { headers: {}, ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" } } as unknown as FastifyRequest;
    expect(checkPass(local, pass, "signup", { did: null })?.p).toBe("signup");
    expect(checkPass(local, pass, "login", { did: null })).toBeNull();
    expect(checkPass(local, pass, "signup", { did: "another-browser" })).toBeNull();
    expect(checkPass(local, "", "signup", { did: null })).toBeNull();
  });

  test("an automated browser, a forged answer and a signed-out daily report are refused", async () => {
    const fastify = await app();
    const ch = (await post(fastify, "/api/check/start", { purpose: "signup" })).json() as { token: string };
    const bot = await post(fastify, "/api/check/finish", { token: ch.token, r: { bot: 1 } });
    expect(bot.statusCode).toBe(403);
    expect(bot.json<Record<string, unknown>>()).toEqual({ error: "Verification failed", status: "fail" });
    expect((await post(fastify, "/api/check/finish", { token: "x.y", r: {} })).statusCode).toBe(403);
    // A signed-out visitor's page-load report is taken; loopback is no cloud.
    expect((await post(fastify, "/api/check/start", { purpose: "sync" })).json<{ status: string }>().status).toBe("challenge");
    expect((await post(fastify, "/api/check/start", { purpose: "daily" })).statusCode).toBe(401);
    expect((await post(fastify, "/api/check/start", { purpose: "other" })).statusCode).toBe(400);
  });

  test("the gate: no cookie gets the gate page, a passed gate check sets the cookie that lets the site through", async () => {
    const fastify = await app();
    const blocked = await fastify.inject({
      url: "/api/check/gate",
      headers: { "x-ahki-site": "cherri", "user-agent": CHROME, "x-real-ip": "198.51.100.20" },
    });
    expect(blocked.statusCode).toBe(401);
    expect(blocked.headers["content-type"]).toContain("text/html");
    expect(blocked.headers["cache-control"]).toBe("private, no-store");
    const entry = `${process.cwd()}/vendor/ahki/server/index.ts`;
    const ahkiMeta = createRequire(import.meta.url)(entry) as { ACTIVE_GATE_ATTR: string; ACTIVE_SCRIPT_NAME: string };
    expect(blocked.body).toContain(`${ahkiMeta.ACTIVE_GATE_ATTR}="1"`);
    expect(blocked.body).toContain('<base href="/api/t/">');
    expect(blocked.body).toContain(`a/${ahkiMeta.ACTIVE_SCRIPT_NAME}?v=`);
    expect(blocked.body).not.toContain('data-gate="1"');
    expect(blocked.body).not.toContain("a/check.js");
    expect(blocked.body).not.toContain("/api/check/");
    expect(blocked.body).toContain("<noscript>");

    // Sticky cover for the same IP on the same day, and immediate static decoy for obvious scrapers.
    const repeat = await fastify.inject({
      url: "/api/check/gate",
      headers: { "x-ahki-site": "cherri", "user-agent": CHROME, "x-real-ip": "198.51.100.20" },
    });
    const titleOf = (html: string) => html.match(/<title>([^<]+)<\/title>/)?.[1] ?? "";
    expect(titleOf(repeat.body)).toBe(titleOf(blocked.body));

    const scraper = await fastify.inject({
      url: "/api/check/gate",
      headers: {
        "x-ahki-site": "cherri",
        "user-agent": "curl/8.7.1",
        "x-real-ip": "198.51.100.20",
        referer: "https://example.com/search",
        "x-forwarded-uri": "/chat?token=secret",
        "accept-language": "en-US",
      },
    });
    expect(scraper.statusCode).toBe(401);
    expect(titleOf(scraper.body)).toBe(titleOf(blocked.body));
    expect(scraper.body).not.toContain('data-gate="1"');
    expect(scraper.body).not.toContain("a/check.js");
    expect(scraper.body).toContain(`<h1>${titleOf(blocked.body)}</h1>`);

    // Filter-company referer gets the full concrete curriculum decoy immediately even on a normal Chrome UA.
    const filterRef = await fastify.inject({
      url: "/api/check/gate",
      headers: {
        "x-ahki-site": "cherri",
        "user-agent": CHROME,
        "x-real-ip": "198.51.100.20",
        referer: "https://app.securly.com/review",
      },
    });
    expect(filterRef.statusCode).toBe(401);
    expect(filterRef.body).toContain("Unit Learning Objectives");
    expect(filterRef.body).not.toContain("a/check.js");

    // Spoofed Mediapartners-Google from a non-Google IP still gets the static decoy (no UA-only bypass).
    const spoofedMp = await fastify.inject({
      url: "/api/check/gate",
      headers: {
        "x-ahki-site": "cherri",
        "user-agent": "Mediapartners-Google",
        "x-real-ip": "198.51.100.20",
      },
    });
    expect(spoofedMp.statusCode).toBe(401);
    expect(spoofedMp.body).not.toContain('data-gate="1"');
    expect(spoofedMp.body).not.toContain("a/check.js");

    // Missing JS execution proof fails the gate with decoy: true.
    const chBad = (await post(fastify, "/api/check/start", { purpose: "gate", ref: "https://blocked.goguardian.com/", path: "/?k=1", e: { sw: 1920, sh: 1080, tz: "UTC" } })).json<{ status: string; token: string }>();
    expect(chBad.status).toBe("challenge");
    const badDone = await post(fastify, "/api/check/finish", { token: chBad.token, r: { tm: "ab".repeat(16), env: { sw: 1920, sh: 1080 } }, ref: "https://blocked.goguardian.com/", path: "/" });
    expect(badDone.statusCode).toBe(403);
    expect(badDone.json<Record<string, unknown>>()).toMatchObject({ status: "fail", decoy: true });

    // Valid JS execution proof passes and sets a UA-family-bound gate cookie.
    const ch = (await post(fastify, "/api/check/start", { purpose: "gate" })).json<{
      status: string;
      token: string;
      task: { p?: { n: string; s: string; r: number } };
    }>();
    expect(ch.status).toBe("challenge");
    const tm = "ab".repeat(16);
    const pr = (() => {
      if (!ch.task.p) return undefined;
      // Load computeProof dynamically only when the optional package is present.
      const entry = `${process.cwd()}/vendor/ahki/server/index.ts`;
      const mod = createRequire(import.meta.url)(entry) as { computeProof(n: string, s: string, r: number, tm: string, bot: number): string };
      return mod.computeProof(ch.task.p.n, ch.task.p.s, ch.task.p.r, tm, 0);
    })();
    const done = await post(fastify, "/api/check/finish", { token: ch.token, r: { tm, pr } });
    expect(done.statusCode).toBe(200);
    const setCookie = String(done.headers["set-cookie"] ?? "");
    expect(setCookie).toMatch(/^_cv=.+; HttpOnly; Secure; SameSite=None; Partitioned$/);

    const cookie = setCookie.split(";")[0];
    expect((await fastify.inject({ url: "/api/check/gate", headers: { cookie, "user-agent": CHROME } })).statusCode).toBe(204);
    expect((await fastify.inject({ url: "/api/check/gate", headers: { cookie, "user-agent": "curl/8.7.1" } })).statusCode).toBe(401);
    expect((await fastify.inject({ url: "/api/check/gate", headers: { cookie: "_cv=made.up", "user-agent": CHROME } })).statusCode).toBe(401);

    // A browser reporting a teacher-side Lightspeed extension (AccessScan) fails with decoy:true and receives a decoy-pin cookie.
    const tCh = (await post(fastify, "/api/check/start", { purpose: "gate" })).json<{
      token: string;
      task: { p?: { n: string; s: string; r: number } };
    }>();
    const tPr = (() => {
      if (!tCh.task.p) return undefined;
      const entry = `${process.cwd()}/vendor/ahki/server/index.ts`;
      const mod = createRequire(import.meta.url)(entry) as { computeProof(n: string, s: string, r: number, tm: string, bot: number): string };
      return mod.computeProof(tCh.task.p.n, tCh.task.p.s, tCh.task.p.r, tm, 0);
    })();
    const tDone = await post(fastify, "/api/check/finish", {
      token: tCh.token,
      r: { tm, pr: tPr, ext: [], timed: ["molgbfminhipdelmipmknlibjddljlne"] },
    });
    expect(tDone.statusCode).toBe(403);
    expect(tDone.json<Record<string, unknown>>()).toMatchObject({ status: "fail", decoy: true });
    const decoyCookie = String(tDone.headers["set-cookie"] ?? "").split(";")[0];
    expect(decoyCookie).toStartWith("_cv=");
    const tRevisit = await fastify.inject({ url: "/api/check/gate", headers: { cookie: decoyCookie, "user-agent": CHROME } });
    expect(tRevisit.statusCode).toBe(401);
    expect(tRevisit.body).not.toContain('data-gate="1"');
    expect(tRevisit.body).not.toContain("a/check.js");
    expect(tRevisit.body).toContain("Unit Learning Objectives");
  });

  test("an address whose gate checks keep failing on a driven browser gets no gate challenge for a while", async () => {
    const a = checks()!;
    const fastify = await app();
    // Its own address (through Caddy's header), so no other test is held.
    const ip = "10.77.0.9";
    const from = (purpose: string) =>
      fastify.inject({ method: "POST", url: "/api/check/start", payload: { purpose }, headers: { "user-agent": CHROME, "x-real-ip": ip } });
    expect((await from("gate")).json<{ status: string }>().status).toBe("challenge");
    // The facts a home line comes with; inject's own private address has none.
    for (let i = 0; i < 5; i++) {
      const ch = a.start({ purpose: "gate", userId: null, bind: `ip:${ip}`, level: 0, captcha: false, userAgent: CHROME }) as { token: string };
      await a.finish({ token: ch.token, results: { bot: 1 }, userId: null, ip, userAgent: CHROME, net: { type: "isp", school: false } });
    }
    expect((await from("gate")).json<{ status: string; decoy?: boolean }>()).toEqual({ status: "blocked", decoy: true });
    // And GET /api/check/gate serves the static decoy immediately for the held address.
    const heldGate = await fastify.inject({ url: "/api/check/gate", headers: { "user-agent": CHROME, "x-real-ip": ip } });
    expect(heldGate.statusCode).toBe(401);
    expect(heldGate.body).not.toContain('data-gate="1"');
    // Only the gate: the same address can still start a sign-up's check.
    expect((await from("signup")).json<{ status: string }>().status).toBe("challenge");
  });

  test("wisp-token and wisp-gate mint and verify tickets from _cv cookie or wisp pass", async () => {
    const prevSecret = process.env.WISP_TOKEN_SECRET;
    process.env.WISP_TOKEN_SECRET = "test-route-wisp-secret-9876543210";
    try {
      const fastify = await app();
      const ip = "198.51.100.77";
      const postFrom = (url: string, payload: object, extraHeaders: Record<string, string> = {}) =>
        fastify.inject({
          method: "POST",
          url,
          payload,
          headers: { "user-agent": CHROME, "x-real-ip": ip, ...extraHeaders },
        });

      // Without cookie or pass, wisp-token asks for a wisp check and wisp-gate refuses.
      const unauth = await postFrom("/api/check/wisp-token", {});
      expect(unauth.statusCode).toBe(401);
      expect(unauth.json<Record<string, unknown>>()).toMatchObject({ check: "wisp" });
      const gateDenied = await fastify.inject({
        url: "/api/check/wisp-gate",
        headers: { "user-agent": CHROME, "x-real-ip": ip, "x-forwarded-uri": "/socket/" },
      });
      expect(gateDenied.statusCode).toBe(403);

      // Complete a "wisp" check (cross-origin SVG mirror path) -> exchange pass for ticket.
      const ch = (await postFrom("/api/check/start", { purpose: "wisp" })).json<{
        status: string;
        token: string;
        task: { p?: { n: string; s: string; r: number } };
      }>();
      expect(ch.status).toBe("challenge");
      const tm = "cd".repeat(16);
      const entry = `${process.cwd()}/vendor/ahki/server/index.ts`;
      const mod = createRequire(import.meta.url)(entry) as {
        computeProof(n: string, s: string, r: number, tm: string, bot: number): string;
      };
      const pr = mod.computeProof(ch.task.p!.n, ch.task.p!.s, ch.task.p!.r, tm, 0);
      const done = await postFrom("/api/check/finish", { token: ch.token, r: { tm, pr } });
      expect(done.statusCode).toBe(200);
      const { pass } = done.json<{ pass: string }>();

      const minted = await postFrom("/api/check/wisp-token", { pass });
      expect(minted.statusCode).toBe(200);
      const { status, token, exp } = minted.json<{ status: string; token: string; exp: number }>();
      expect(status).toBe("ok");
      expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
      expect(exp).toBeGreaterThan(Date.now());

      // Ticket opens /api/check/wisp-gate for matching UA, refuses curl/tampered.
      const gateOk = await fastify.inject({
        url: "/api/check/wisp-gate",
        headers: { "user-agent": CHROME, "x-real-ip": ip, "x-forwarded-uri": `/socket/s/${token}/` },
      });
      expect(gateOk.statusCode).toBe(204);
      expect(gateOk.headers["x-wisp-nonce"]).toMatch(/^[0-9a-f]{8}$/);

      const gateBadUa = await fastify.inject({
        url: "/api/check/wisp-gate",
        headers: { "user-agent": "curl/8.7.1", "x-real-ip": ip, "x-forwarded-uri": `/socket/s/${token}/` },
      });
      expect(gateBadUa.statusCode).toBe(403);

      // A "sync" pass must NOT be accepted to mint a wisp ticket (sync never fails bots).
      const syncCh = (await postFrom("/api/check/start", { purpose: "sync" })).json<{ token: string }>();
      const syncDone = await postFrom("/api/check/finish", { token: syncCh.token, r: { tm, bot: 1 } });
      expect(syncDone.statusCode).toBe(200);
      const syncPass = syncDone.json<{ pass: string }>().pass;
      const syncAttempt = await postFrom("/api/check/wisp-token", { pass: syncPass });
      expect(syncAttempt.statusCode).toBe(401);

      // Same-origin _cv gate cookie also mints a ticket and passes wisp-gate directly.
      const gCh = (await postFrom("/api/check/start", { purpose: "gate" })).json<{
        token: string;
        task: { p: { n: string; s: string; r: number } };
      }>();
      const gPr = mod.computeProof(gCh.task.p.n, gCh.task.p.s, gCh.task.p.r, tm, 0);
      const gDone = await postFrom("/api/check/finish", { token: gCh.token, r: { tm, pr: gPr } });
      const cookie = String(gDone.headers["set-cookie"] ?? "").split(";")[0];
      expect((await postFrom("/api/check/wisp-token", {}, { cookie })).json<{ status: string }>().status).toBe("ok");
      expect(
        (
          await fastify.inject({
            url: "/api/check/wisp-gate",
            headers: { "user-agent": CHROME, "x-real-ip": ip, cookie, "x-forwarded-uri": "/socket/" },
          })
        ).statusCode,
      ).toBe(204);
    } finally {
      if (prevSecret === undefined) delete process.env.WISP_TOKEN_SECRET;
      else process.env.WISP_TOKEN_SECRET = prevSecret;
    }
  });

  test("binary masked protobuf wire flow serves HTTP 200 opaque frames over neutral /api/t/* and legacy /api/check/*", async () => {
    const fastify = await app();
    const entry = `${process.cwd()}/vendor/ahki/server/index.ts`;
    const mod = createRequire(import.meta.url)(entry) as {
      ACTIVE_WIRE_KEY: readonly number[];
      LEGACY_WIRE_KEY: readonly number[];
      LEGACY_PROOF_SALT: string;
      ACTIVE_SCRIPT_NAME: string;
      WIRE_CONTENT_TYPE: string;
      computeProof(n: string, s: string, r: number, tm: string, bot: number, salt?: string): string;
      encodeStartReq(req: object, key?: readonly number[]): Uint8Array;
      decodeStartRes(raw: Uint8Array, key?: readonly number[]): { status: string; decoy?: boolean; token?: string; trace?: string; task?: { p?: { n: string; s: string; r: number }; ext?: string } } | null;
      encodeFinishReq(req: object, key?: readonly number[]): Uint8Array;
      decodeFinishRes(raw: Uint8Array, key?: readonly number[]): { status: string; pass?: string; decoy?: boolean } | null;
      decodeExtList(raw: Uint8Array, part: "core" | "deep", key?: readonly number[]): { primary: [string, string][]; timed: [string, string][] } | null;
    };
    const ip = "198.51.100.88";
    const postWire = (url: string, body: Uint8Array) =>
      fastify.inject({
        method: "POST",
        url,
        payload: Buffer.from(body),
        headers: {
          "content-type": mod.WIRE_CONTENT_TYPE,
          accept: mod.WIRE_CONTENT_TYPE,
          "user-agent": CHROME,
          "x-real-ip": ip,
        },
      });

    // 0. Neutral asset route serves randomized single-bundle check script.
    const neutralScript = await fastify.inject({ url: `/api/t/a/${mod.ACTIVE_SCRIPT_NAME}` });
    expect(neutralScript.statusCode).toBe(200);
    expect(neutralScript.headers["content-type"]).toContain("javascript");

    // 1. Start over neutral /api/t/s (active per-build rotated key) -> HTTP 200 application/x-protobuf.
    const startRes = await postWire(
      "/api/t/s",
      mod.encodeStartReq({ purpose: "gate", s: "cherrion.top", v: 2, e: { sw: 1366, sh: 768, tzo: 480 } }, mod.ACTIVE_WIRE_KEY),
    );
    expect(startRes.statusCode).toBe(200);
    expect(startRes.headers["content-type"]).toContain("application/x-protobuf");
    expect(startRes.rawPayload.toString("latin1")).not.toContain("challenge");
    expect(startRes.rawPayload.toString("latin1")).not.toContain("cherrion.top");
    const ch = mod.decodeStartRes(startRes.rawPayload, mod.ACTIVE_WIRE_KEY);
    expect(ch?.status).toBe("challenge");
    expect(ch?.token).not.toContain(".");
    expect(ch?.task?.ext).toBe(checks()!.list().version);

    // 2. Binary extension lists: /api/t/m?b=2 (active key) AND /api/check/list?b=1 (legacy key for 4h-cached clients).
    const listRes = await fastify.inject({
      url: `/api/t/m?v=${ch!.task!.ext}&b=2`,
      headers: { accept: mod.WIRE_CONTENT_TYPE },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.headers["content-type"]).toContain("application/x-protobuf");
    expect(listRes.headers["cache-control"]).toContain("immutable");
    expect(listRes.rawPayload.toString("latin1")).not.toContain("haldlgldplgnggkjaafhelgiaglafanh");
    const decodedList = mod.decodeExtList(listRes.rawPayload, "core", mod.ACTIVE_WIRE_KEY);
    expect(decodedList!.primary.length).toBeGreaterThan(1000);

    const legacyListRes = await fastify.inject({
      url: `/api/check/list?v=${ch!.task!.ext}&b=1`,
      headers: { accept: mod.WIRE_CONTENT_TYPE },
    });
    expect(legacyListRes.statusCode).toBe(200);
    expect(mod.decodeExtList(legacyListRes.rawPayload, "core", mod.LEGACY_WIRE_KEY)!.primary.length).toBe(decodedList!.primary.length);

    // 3. Finish pass over neutral /api/t/f (active key) -> HTTP 200 + compact 0x03 AEAD _cv cookie.
    const tm = "ef".repeat(16);
    const pr = mod.computeProof(ch!.task!.p!.n, ch!.task!.p!.s, ch!.task!.p!.r, tm, 0);
    const passRes = await postWire(
      "/api/t/f",
      mod.encodeFinishReq({ token: ch!.token, s: "cherrion.top", r: { tm, pr, ext: [], timed: [], bot: 0, ms: 250 } }, mod.ACTIVE_WIRE_KEY),
    );
    expect(passRes.statusCode).toBe(200);
    expect(passRes.headers["content-type"]).toContain("application/x-protobuf");
    expect(passRes.rawPayload.toString("latin1")).not.toContain("success");
    const passOut = mod.decodeFinishRes(passRes.rawPayload, mod.ACTIVE_WIRE_KEY);
    expect(passOut?.status).toBe("success");
    expect(passOut?.pass).toBeTruthy();
    const passCookie = String(passRes.headers["set-cookie"] ?? "").split(";")[0];
    expect((await fastify.inject({ url: "/api/check/gate", headers: { cookie: passCookie, "user-agent": CHROME } })).statusCode).toBe(204);

    // 3b. 4h-cached legacy-key client (/api/check/start + LEGACY_WIRE_KEY + LEGACY_PROOF_SALT) still passes seamlessly.
    const legStart = await postWire(
      "/api/check/start",
      mod.encodeStartReq({ purpose: "gate", s: "cherrion.top", v: 2 }, mod.LEGACY_WIRE_KEY),
    );
    const legCh = mod.decodeStartRes(legStart.rawPayload, mod.LEGACY_WIRE_KEY)!;
    expect(legCh.status).toBe("challenge");
    const legPr = mod.computeProof(legCh.task!.p!.n, legCh.task!.p!.s, legCh.task!.p!.r, tm, 0, mod.LEGACY_PROOF_SALT);
    const legFin = await postWire(
      "/api/check/finish",
      mod.encodeFinishReq({ token: legCh.token, s: "cherrion.top", r: { tm, pr: legPr, ext: [], timed: [], bot: 0 } }, mod.LEGACY_WIRE_KEY),
    );
    expect(legFin.statusCode).toBe(200);
    expect(mod.decodeFinishRes(legFin.rawPayload, mod.LEGACY_WIRE_KEY)?.status).toBe("success");

    // 4. Finish decoy fail (teacher extension) -> STILL HTTP 200 (never 403!), zero "decoy"/"Verification failed" text, opaque decoy-pin cookie.
    const tStart = mod.decodeStartRes(
      (await postWire("/api/t/s", mod.encodeStartReq({ purpose: "gate", s: "cherrion.top", v: 2 }, mod.ACTIVE_WIRE_KEY))).rawPayload,
      mod.ACTIVE_WIRE_KEY,
    )!;
    const tPr = mod.computeProof(tStart.task!.p!.n, tStart.task!.p!.s, tStart.task!.p!.r, tm, 0);
    const decoyRes = await postWire(
      "/api/t/f",
      mod.encodeFinishReq(
        { token: tStart.token, s: "cherrion.top", r: { tm, pr: tPr, ext: [], timed: ["molgbfminhipdelmipmknlibjddljlne"], bot: 0 } },
        mod.ACTIVE_WIRE_KEY,
      ),
    );
    expect(decoyRes.statusCode).toBe(200);
    expect(decoyRes.headers["content-type"]).toContain("application/x-protobuf");
    const decoyStr = decoyRes.rawPayload.toString("latin1");
    for (const leak of ["Verification failed", "fail", "decoy"]) expect(decoyStr).not.toContain(leak);
    expect(mod.decodeFinishRes(decoyRes.rawPayload, mod.ACTIVE_WIRE_KEY)).toEqual({ status: "fail", decoy: true });
    const decoyCookie = String(decoyRes.headers["set-cookie"] ?? "").split(";")[0];
    expect(decoyCookie.length).toBe(passCookie.length);
    const revisit = await fastify.inject({ url: "/api/check/gate", headers: { cookie: decoyCookie, "user-agent": CHROME } });
    expect(revisit.statusCode).toBe(401);
    expect(revisit.body).toContain("Unit Learning Objectives");

    // 5. Tampered/corrupt binary payload answers HTTP 200 opaque failure (never leaks schema error).
    const junk = await postWire("/api/t/f", new Uint8Array([1, 2, 3, 4, 5]));
    expect(junk.statusCode).toBe(200);
    expect(mod.decodeFinishRes(junk.rawPayload, mod.ACTIVE_WIRE_KEY)).toEqual({ status: "fail" });

    // 6. Binary POST /api/t/w (and /api/check/wisp-token) -> HTTP 200 masked protobuf for check, ok, and tampered payloads.
    const { decodeWispRes, encodeWispReq, WISP_WIRE_TYPE } = await import("../../src/lib/wispWire");
    const prevSecret = process.env.WISP_TOKEN_SECRET;
    process.env.WISP_TOKEN_SECRET = "test-wire-wisp-secret-1234567890";
    try {
      const wNeed = await fastify.inject({
        method: "POST",
        url: "/api/t/w",
        payload: Buffer.from(encodeWispReq({})),
        headers: { "content-type": WISP_WIRE_TYPE, accept: WISP_WIRE_TYPE, "user-agent": CHROME, "x-real-ip": ip },
      });
      expect(wNeed.statusCode).toBe(200);
      expect(wNeed.headers["content-type"]).toContain("application/x-protobuf");
      expect(wNeed.rawPayload.toString("latin1")).not.toContain("Verification required");
      expect(decodeWispRes(wNeed.rawPayload)).toEqual({ status: "check" });

      const wOk = await fastify.inject({
        method: "POST",
        url: "/api/t/w",
        payload: Buffer.from(encodeWispReq({})),
        headers: { "content-type": WISP_WIRE_TYPE, accept: WISP_WIRE_TYPE, cookie: passCookie, "user-agent": CHROME, "x-real-ip": ip },
      });
      expect(wOk.statusCode).toBe(200);
      expect(wOk.headers["content-type"]).toContain("application/x-protobuf");
      const decodedWisp = decodeWispRes(wOk.rawPayload);
      expect(decodedWisp?.status).toBe("ok");
      if (decodedWisp?.status === "ok") {
        expect(wOk.rawPayload.toString("latin1")).not.toContain(decodedWisp.token);
        expect(decodedWisp.exp).toBeGreaterThan(Date.now());
      }
    } finally {
      if (prevSecret === undefined) delete process.env.WISP_TOKEN_SECRET;
      else process.env.WISP_TOKEN_SECRET = prevSecret;
    }
  });

  test("*.site.com referrers override existing gate passes and permanently pin the visitor to edu", async () => {
    const fastify = await app();
    const ip = "198.51.100.91";
    const entry = `${process.cwd()}/vendor/ahki/server/index.ts`;
    const mod = createRequire(import.meta.url)(entry) as {
      computeProof(n: string, s: string, r: number, tm: string, bot: number): string;
    };

    // 1. Visitor earns a normal valid _cv pass cookie.
    const ch = (
      await fastify.inject({ method: "POST", url: "/api/check/start", payload: { purpose: "gate" }, headers: { "user-agent": CHROME, "x-real-ip": ip } })
    ).json<{ token: string; task: { p: { n: string; s: string; r: number } } }>();
    const tm = "ef".repeat(16);
    const pr = mod.computeProof(ch.task.p.n, ch.task.p.s, ch.task.p.r, tm, 0);
    const done = await fastify.inject({
      method: "POST",
      url: "/api/check/finish",
      payload: { token: ch.token, r: { tm, pr } },
      headers: { "user-agent": CHROME, "x-real-ip": ip },
    });
    expect(done.statusCode).toBe(200);
    const passCookie = String(done.headers["set-cookie"] ?? "").split(";")[0]!;
    expect((await fastify.inject({ url: "/api/check/gate", headers: { cookie: passCookie, "user-agent": CHROME, "x-real-ip": ip } })).statusCode).toBe(204);

    // 2. Arriving with a *.site.com referer overrides the pass cookie, returns concrete edu, and sets a 400-day decoy pin.
    const hit = await fastify.inject({
      url: "/api/check/gate",
      headers: {
        "x-ahki-site": "cherri",
        "user-agent": CHROME,
        "x-real-ip": ip,
        cookie: passCookie,
        referer: "https://district.my.site.com/case/42",
      },
    });
    expect(hit.statusCode).toBe(401);
    expect(hit.body).toContain("Unit Learning Objectives");
    expect(hit.body).not.toContain("a/check.js");
    const permSetCookie = String(hit.headers["set-cookie"] ?? "");
    expect(permSetCookie).toContain("Max-Age=34560000");
    const permCookie = permSetCookie.split(";")[0]!;
    expect(permCookie.length).toBe(passCookie.length);

    // 3. Revisit with NO referer and the pinned cookie still gets concrete edu + refreshed 400-day Set-Cookie.
    const revisit = await fastify.inject({
      url: "/api/check/gate",
      headers: { "x-ahki-site": "cherri", "user-agent": CHROME, "x-real-ip": "198.51.100.92", cookie: permCookie },
    });
    expect(revisit.statusCode).toBe(401);
    expect(revisit.body).toContain("Unit Learning Objectives");
    expect(String(revisit.headers["set-cookie"] ?? "")).toContain("Max-Age=34560000");

    // 4. POST /api/check/start with a *.site.com ref (or with the decoy cookie) blocks immediately with decoy:true + 400-day cookie.
    const startHit = await fastify.inject({
      method: "POST",
      url: "/api/check/start",
      payload: { purpose: "gate", ref: "https://portal.site.com/review" },
      headers: { "user-agent": CHROME, "x-real-ip": "198.51.100.93" },
    });
    expect(startHit.statusCode).toBe(200);
    expect(startHit.json<Record<string, unknown>>()).toEqual({ status: "blocked", decoy: true });
    expect(String(startHit.headers["set-cookie"] ?? "")).toContain("Max-Age=34560000");

    const startPinned = await fastify.inject({
      method: "POST",
      url: "/api/check/start",
      payload: { purpose: "gate" },
      headers: { "user-agent": CHROME, "x-real-ip": "198.51.100.92", cookie: permCookie },
    });
    expect(startPinned.json<Record<string, unknown>>()).toEqual({ status: "blocked", decoy: true });
  });
});
