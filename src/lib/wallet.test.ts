import { expect, test } from "bun:test";
import { toToast } from "./wallet";

test("casino bets and payouts stay quiet", () => {
  expect(toToast({ type: "wallet_delta", delta: 182, reason: "casino:pay:blackjack" })).toBeNull();
  expect(toToast({ type: "wallet_delta", delta: 50, reason: "casino:refund:c4" })).toBeNull();
});

test("a chat earning still toasts", () => {
  expect(toToast({ type: "wallet_delta", delta: 1, reason: "message" })?.title).toBe("+1 credit");
});
