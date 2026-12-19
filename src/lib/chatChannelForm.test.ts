import { expect, test } from "bun:test";
import {
  NEW_CHANNEL_OPTIONS,
  changedOptions,
  createChannel,
  type SendJson,
} from "./chatChannelForm";

const draft = { name: "Art Room", kind: "text" as const, postRoleIds: [3], viewRoleIds: [] };
const stored = { ...draft, name: "art-room", private: false, canPost: true };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Answers each request in turn and remembers what was asked. */
function server(...answers: (Response | null)[]) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const send: SendJson = async (method, path, body) => {
    calls.push({ method, path, body });
    return answers.shift() ?? null;
  };
  return { calls, send };
}

test("only the options moved off their defaults are sent", () => {
  expect(changedOptions(NEW_CHANNEL_OPTIONS)).toEqual({});
  expect(
    changedOptions({ ...NEW_CHANNEL_OPTIONS, categoryId: 4, allowMedia: false, slowmode: 30 }),
  ).toEqual({ categoryId: 4, allowMedia: false, slowmode: 30 });
});

test("a channel left on the defaults is one request", async () => {
  const { calls, send } = server(json(stored));
  const out = await createChannel(send, draft, NEW_CHANNEL_OPTIONS);
  expect(calls).toEqual([{ method: "POST", path: "/api/chat/channels", body: draft }]);
  expect(out).toEqual({ created: stored, error: null });
});

test("anything else is patched onto the name the server stored", async () => {
  const { calls, send } = server(json(stored), json({}));
  const out = await createChannel(send, draft, {
    ...NEW_CHANNEL_OPTIONS,
    categoryId: 2,
    trustedOnly: true,
  });
  expect(calls[1]).toEqual({
    method: "PATCH",
    path: "/api/chat/channels/art-room",
    body: { categoryId: 2, trustedOnly: true },
  });
  expect(out).toEqual({ created: { ...stored, categoryId: 2, trustedOnly: true }, error: null });
});

test("a refused create reports the server's reason and patches nothing", async () => {
  const { calls, send } = server(json({ error: "Channel already exists" }, 409));
  const out = await createChannel(send, draft, { ...NEW_CHANNEL_OPTIONS, slowmode: 5 });
  expect(out).toEqual({ created: null, error: "Channel already exists" });
  expect(calls).toHaveLength(1);
});

test("a create that got no answer, or not ours, is a failure", async () => {
  const dropped = await createChannel(server(null).send, draft, NEW_CHANNEL_OPTIONS);
  expect(dropped).toEqual({ created: null, error: "Couldn't create the channel." });
  const page = new Response("<html>blocked</html>", { status: 200 });
  const filtered = await createChannel(server(page).send, draft, NEW_CHANNEL_OPTIONS);
  expect(filtered).toEqual({ created: null, error: "Couldn't create the channel." });
});

test("created but not configured says both, and keeps the channel", async () => {
  const refused = server(json(stored), json({ error: "Missing Manage Channels" }, 403));
  const out = await createChannel(refused.send, draft, { ...NEW_CHANNEL_OPTIONS, slowmode: 60 });
  expect(out.created).toEqual(stored);
  expect(out.error).toBe(
    "#art-room was created, but its settings were not saved: Missing Manage Channels. Check them below and press Save.",
  );

  const dropped = server(json(stored), null);
  const lost = await createChannel(dropped.send, draft, { ...NEW_CHANNEL_OPTIONS, slowmode: 60 });
  expect(lost.created).toEqual(stored);
  expect(lost.error).toContain("was created, but its settings were not saved: the request failed.");
});
