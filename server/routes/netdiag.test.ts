import { beforeEach, expect, test } from "bun:test";
import Fastify from "fastify";
import { _resetNetDiag, netDiagSummary } from "../lib/netDiag";
import { netDiagRoutes } from "./netdiag";

async function app() {
  const fastify = Fastify();
  await fastify.register(netDiagRoutes);
  return fastify;
}

beforeEach(_resetNetDiag);

test("a report is accepted and counted", async () => {
  const fastify = await app();
  const res = await fastify.inject({
    method: "POST",
    url: "/api/diag/net",
    payload: { code: "NT04", ref: "0a1b2c", transport: "openssl", ticket: "none" },
  });
  expect(res.statusCode).toBe(202);
  expect(res.json()).toEqual({ ok: true });
  expect(netDiagSummary().counts).toEqual({ "CH-NT04": 1 });
});

test("anything else is a 400 with the usual error body", async () => {
  const fastify = await app();
  for (const payload of [{}, { code: "NT04" }, { code: "nope", ref: "0a1b2c", transport: "", ticket: "" }]) {
    const res = await fastify.inject({ method: "POST", url: "/api/diag/net", payload });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "Invalid report" });
  }
  expect(netDiagSummary().total).toBe(0);
});

test("the summary is for owners", async () => {
  const fastify = await app();
  const res = await fastify.inject({ method: "GET", url: "/api/diag/net" });
  expect(res.statusCode).toBe(401);
  expect(res.json()).toEqual({ error: "Unauthorized" });
});
