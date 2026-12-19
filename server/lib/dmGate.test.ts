import { beforeEach, describe, expect, test } from "bun:test";
import { DM_REQUESTS_PER_DAY, DM_SEND_PER_MINUTE_LIMITED, DM_SEND_PER_MINUTE_TRUSTED } from "../config/constants";
import { DM_ERR, dmAccessDenial, dmOpenTo, decideDmAccess, resetSendLimiter, takeSendToken, type DmFacts } from "./dmGate";
import { MODERATOR_PERMISSIONS } from "./permissions";

const base: DmFacts = {
  enabled: true, senderTier: "trusted", isFriend: false, blocked: false,
  recipientAlreadyMessaged: false, declinedRecently: false, requestsToday: 0, action: "open",
};
const f = (o: Partial<DmFacts>) => decideDmAccess({ ...base, ...o });

describe("decideDmAccess", () => {
  test("disabled denies everything", () => {
    for (const action of ["open", "reply", "group", "image", "link"] as const)
      expect(f({ enabled: false, action })).toEqual({ ok: false, error: DM_ERR.off, status: 403 });
  });
  test("locked has no access", () => {
    for (const action of ["open", "reply", "group", "image", "link"] as const)
      expect(f({ senderTier: "locked", isFriend: true, action }).ok).toBe(false);
  });
  test("block is denied neutrally for every tier", () => {
    for (const senderTier of ["trusted", "limited"] as const) {
      expect(f({ senderTier, blocked: true, isFriend: true, action: "reply" })).toEqual({
        ok: false, error: "You can't message this user.", status: 403,
      });
    }
  });
  test("limited cannot open, group, or send media", () => {
    expect(f({ senderTier: "limited", isFriend: true, action: "open" }).ok).toBe(false);
    expect(f({ senderTier: "limited", isFriend: true, action: "group" }).ok).toBe(false);
    expect(f({ senderTier: "limited", isFriend: true, action: "image" }).ok).toBe(false);
    expect(f({ senderTier: "limited", isFriend: true, action: "link" }).ok).toBe(false);
  });
  test("limited may reply only if messaged or friends", () => {
    expect(f({ senderTier: "limited", action: "reply" }).ok).toBe(false);
    expect(f({ senderTier: "limited", action: "reply", recipientAlreadyMessaged: true })).toEqual({ ok: true, needsRequest: false });
    expect(f({ senderTier: "limited", action: "reply", isFriend: true })).toEqual({ ok: true, needsRequest: false });
  });
  test("trusted opening a non-friend is a request", () => {
    expect(f({})).toEqual({ ok: true, needsRequest: true });
  });
  test("trusted opening a friend is not a request and skips cooldown and cap", () => {
    expect(f({ isFriend: true, declinedRecently: true, requestsToday: 999 })).toEqual({ ok: true, needsRequest: false });
  });
  test("declined within cooldown blocks re-request", () => {
    const r = f({ declinedRecently: true });
    expect(r).toEqual({ ok: false, error: DM_ERR.cantMessage, status: 403 });
  });
  test("daily request cap returns 429", () => {
    expect(f({ requestsToday: DM_REQUESTS_PER_DAY - 1 }).ok).toBe(true);
    expect(f({ requestsToday: DM_REQUESTS_PER_DAY })).toMatchObject({ ok: false, status: 429 });
  });
  test("trusted groups need friends", () => {
    expect(f({ action: "group", isFriend: true })).toEqual({ ok: true, needsRequest: false });
    expect(f({ action: "group" })).toMatchObject({ ok: false, status: 403 });
  });
  test("trusted may send images and links, except into a pending request", () => {
    expect(f({ action: "image" }).ok).toBe(true);
    expect(f({ action: "link" }).ok).toBe(true);
    expect(f({ action: "image", pendingRequest: true }).ok).toBe(false);
    expect(f({ action: "link", pendingRequest: true, isFriend: true }).ok).toBe(true);
  });
  test("trusted reply is allowed", () => {
    expect(f({ action: "reply" })).toEqual({ ok: true, needsRequest: false });
  });
});

describe("takeSendToken", () => {
  beforeEach(resetSendLimiter);
  test("trusted allows N per minute then refuses", () => {
    for (let i = 0; i < DM_SEND_PER_MINUTE_TRUSTED; i++) expect(takeSendToken("u", "trusted", 1000 + i).ok).toBe(true);
    const r = takeSendToken("u", "trusted", 2000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(429);
  });
  test("limited has the lower limit", () => {
    for (let i = 0; i < DM_SEND_PER_MINUTE_LIMITED; i++) expect(takeSendToken("u", "limited", 1000).ok).toBe(true);
    expect(takeSendToken("u", "limited", 1000).ok).toBe(false);
  });
  test("window slides", () => {
    for (let i = 0; i < DM_SEND_PER_MINUTE_LIMITED; i++) takeSendToken("u", "limited", 0);
    expect(takeSendToken("u", "limited", 59_999).ok).toBe(false);
    expect(takeSendToken("u", "limited", 60_000).ok).toBe(true);
  });
  test("users are independent and locked gets none", () => {
    for (let i = 0; i < DM_SEND_PER_MINUTE_LIMITED; i++) takeSendToken("a", "limited", 0);
    expect(takeSendToken("b", "limited", 0).ok).toBe(true);
    expect(takeSendToken("c", "locked", 0).ok).toBe(false);
  });
});

describe("owner's dm access switch", () => {
  const STAFF = MODERATOR_PERMISSIONS;
  test("off refuses everyone, staff included", () => {
    expect(dmAccessDenial("off", STAFF)).toEqual({ ok: false, error: DM_ERR.off, status: 403 });
    expect(dmOpenTo("off", STAFF)).toBe(false);
  });
  test("staff mode lets staff through and turns members away", () => {
    expect(dmAccessDenial("staff", STAFF)).toBeNull();
    expect(dmAccessDenial("staff", 0)).toEqual({ ok: false, error: DM_ERR.staffOnly, status: 403 });
  });
  test("everyone mode refuses nobody", () => {
    expect(dmAccessDenial("everyone", 0)).toBeNull();
    expect(dmOpenTo("everyone", 0)).toBe(true);
  });
});
