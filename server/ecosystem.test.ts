import { describe, expect, test } from "bun:test";
// @ts-expect-error pm2's config is plain CommonJS with no types
import ecosystem from "../ecosystem.config.cjs";

const { apps } = ecosystem as {
  apps: { name: string; pmx?: boolean; env?: { BACKEND_PORT?: number; ROLE?: string } }[];
};
const app = (name: string) => apps.find((a) => a.name === name);

describe("pm2 apps", () => {
  // pm2's agent calls v8.getHeapStatistics() every 800 ms, and Bun answers by
  // walking every live object on the main thread: 46% of v3-media on 2026-11-02.
  // A new app copied from v3 has to keep this.
  test("no server process runs with pm2's agent", () => {
    for (const name of ["v3", "v3-media", "v3-api", "v3-api-2"]) expect(app(name)?.pmx).toBe(false);
  });

  test("each role has its own port, the ones Caddy sends it", () => {
    expect(app("v3")?.env).toMatchObject({ BACKEND_PORT: 7001, ROLE: "chat" });
    expect(app("v3-media")?.env).toMatchObject({ BACKEND_PORT: 7002, ROLE: "media" });
    expect(app("v3-api")?.env).toMatchObject({ BACKEND_PORT: 7003, ROLE: "api" });
    expect(app("v3-api-2")?.env).toMatchObject({ BACKEND_PORT: 7004, ROLE: "api" });
  });
});
