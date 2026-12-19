import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import Fastify, { type FastifyInstance } from "fastify";
import { gmshelfRoutes } from "./gmshelf";

let upstream: ReturnType<typeof Bun.serve>;
let app: FastifyInstance;
let origin = "";

beforeAll(async () => {
  upstream = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/gmshelf/gmshelf.json")
        return Response.json({
          games: [
            { id: "a", title: "A", cover: "ckv/covers/a.png", path: "ckv/ckv/a.html", alts: [{}] },
            { id: "bad", title: "Bad", cover: null, path: "../x" },
          ],
        });
      if (pathname === "/ckv/ckv/a.html")
        return new Response("<h1>hi</h1>", { headers: { "content-type": "text/html; charset=utf-8" } });
      if (pathname === "/ugs/ugs/with%20space.html")
        return new Response("spaced", { headers: { "content-type": "text/html" } });
      return new Response("nope", { status: 404 });
    },
  });
  origin = `http://127.0.0.1:${upstream.port}`;
  process.env.GMSHELF_ORIGIN = origin;
  app = Fastify({ logger: false });
  await app.register(gmshelfRoutes);
  await app.ready();
});

afterAll(async () => {
  delete process.env.GMSHELF_ORIGIN;
  await app.close();
  upstream.stop(true);
});

describe("gmshelf routes", () => {
  test("catalog is trimmed to usable games", async () => {
    const res = await app.inject({ method: "GET", url: "/api/gmshelf/catalog" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      games: [{ id: "a", title: "A", cover: "ckv/covers/a.png", path: "ckv/ckv/a.html" }],
    });
  });

  test("proxies a game file with its content type and a cache header", async () => {
    const res = await app.inject({ method: "GET", url: "/api/gmshelf/files/ckv/ckv/a.html" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(res.headers["cache-control"]).toBe("public, max-age=86400");
    expect(res.body).toBe("<h1>hi</h1>");
  });

  test("encoded names reach the origin encoded", async () => {
    const res = await app.inject({ method: "GET", url: "/api/gmshelf/files/ugs/ugs/with%20space.html" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("spaced");
  });

  test("a missing file is a real 404, not a 502", async () => {
    const res = await app.inject({ method: "GET", url: "/api/gmshelf/files/ckv/ckv/missing.js" });
    expect(res.statusCode).toBe(404);
  });

  test("HEAD is not proxied", async () => {
    const res = await app.inject({ method: "HEAD", url: "/api/gmshelf/files/ckv/ckv/a.html" });
    expect(res.statusCode).toBe(404);
  });

  test("paths outside the allowed repos never reach the origin", async () => {
    for (const url of [
      "/api/gmshelf/files/etc/passwd",
      "/api/gmshelf/files/ckv",
      "/api/gmshelf/files/ckv/%2e%2e/etc/passwd",
    ]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(404);
    }
  });
});
