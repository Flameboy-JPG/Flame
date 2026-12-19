import { expect, test } from "bun:test";
import { SharpBusyError, withSharpTransform } from "./sharpLimiter";

test("Sharp transform work is limited process-wide and slots are released", async () => {
  let active = 0;
  let peak = 0;
  const work = () =>
    withSharpTransform(async () => {
      active++;
      peak = Math.max(peak, active);
      await Bun.sleep(10);
      active--;
    });

  await Promise.all(Array.from({ length: 6 }, work));
  expect(peak).toBe(2);

  await expect(
    withSharpTransform(async () => {
      throw new Error("transform failed");
    }),
  ).rejects.toThrow("transform failed");
  await expect(withSharpTransform(async () => "ok")).resolves.toBe("ok");
});

test("a caller behind a full queue is refused instead of waiting forever", async () => {
  const release: Array<() => void> = [];
  const hold = () =>
    withSharpTransform(() => new Promise<void>((resolve) => release.push(resolve)));
  // 2 running + 16 queued fill the gate; the 19th must be refused at once.
  const held = Array.from({ length: 18 }, hold);
  await Bun.sleep(1);
  await expect(withSharpTransform(async () => "late")).rejects.toThrow(SharpBusyError);
  // Each release lets a waiter start and push its own resolver, so drain
  // until every held call has settled.
  let settled = 0;
  for (const p of held) void p.then(() => settled++);
  while (settled < held.length) {
    while (release.length) release.shift()!();
    await Bun.sleep(1);
  }
});
