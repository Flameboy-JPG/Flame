import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  loadRouteHits,
  recordRequest,
  recordRouteHit,
  recordStatus,
  recordTiming,
  registerRoute,
  requestStats,
  routeHitCounts,
  saveRouteHits,
} from "./requestStats";

describe("requestStats timings", () => {
  test("reservoir wraps at 256 and reports recent percentiles", () => {
    const route = "/api/test/wrap";
    recordRequest(route);
    for (let i = 0; i < 300; i++) recordTiming(route, i);
    const t = requestStats().timing.find((x) => x.route === route);
    expect(t).toBeDefined();
    expect(t!.n).toBe(256);
    // The first 44 samples were overwritten, so nothing below 44 survives.
    expect(t!.p50Ms).toBeGreaterThanOrEqual(44);
    expect(t!.p99Ms).toBeLessThanOrEqual(299);
  });

  test("status counts accumulate by code", () => {
    recordStatus(429);
    recordStatus(429);
    recordStatus(200);
    const s = requestStats().status;
    expect(s["429"]).toBeGreaterThanOrEqual(2);
    expect(s["200"]).toBeGreaterThanOrEqual(1);
  });
});

describe("route hit counts that outlive a restart", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "route-hits-"));
  const file = path.join(dir, "hits.json");

  test("a registered route is listed at zero, and only registered routes count", () => {
    registerRoute("get", "/api/test/life/:id");
    registerRoute("DELETE", "/api/test/life/:id");
    expect(routeHitCounts().hits["GET /api/test/life/:id"]).toBe(0);
    recordRouteHit("GET", "/api/test/life/:id");
    recordRouteHit("GET", "/api/test/life/:id");
    recordRouteHit("GET", "/api/test/never-registered");
    recordRouteHit("GET", undefined);
    const { hits } = routeHitCounts();
    expect(hits["GET /api/test/life/:id"]).toBe(2);
    // The unused method on a busy URL is the case the method in the key is for.
    expect(hits["DELETE /api/test/life/:id"]).toBe(0);
    expect(hits["GET /api/test/never-registered"]).toBeUndefined();
  });

  test("a saved file is added back on load and keeps the earlier start", () => {
    saveRouteHits(file);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved.hits["GET /api/test/life/:id"]).toBe(2);
    writeFileSync(
      file,
      JSON.stringify({
        since: "2020-01-01T00:00:00.000Z",
        hits: { "GET /api/test/life/:id": 5, "GET /api/test/removed-since": 9, "DELETE /api/test/life/:id": "x" },
      }),
    );
    loadRouteHits(file);
    const after = routeHitCounts();
    expect(after.since).toBe("2020-01-01T00:00:00.000Z");
    expect(after.hits["GET /api/test/life/:id"]).toBe(7);
    expect(after.hits["DELETE /api/test/life/:id"]).toBe(0);
    expect(after.hits["GET /api/test/removed-since"]).toBeUndefined();
  });

  test("a missing or torn file changes nothing", () => {
    const before = routeHitCounts();
    loadRouteHits(path.join(dir, "absent.json"));
    writeFileSync(file, "{ not json");
    loadRouteHits(file);
    expect(routeHitCounts()).toEqual(before);
    rmSync(dir, { recursive: true, force: true });
  });
});
