import { expect, test } from "bun:test";
import { resetMailFor } from "./mail";

test("Cherri's reset mail is what it always was", () => {
  expect(resetMailFor(false, {})).toEqual({ name: "Cherri", appUrl: "https://cherrion.top", from: undefined });
  expect(resetMailFor(false, { APP_URL: "https://example.test", FERN_APP_URL: "https://fern.test" }).appUrl).toBe(
    "https://example.test",
  );
});

test("Fern's reset mail links to Fern and goes out from the shared mailbox under Fern's name", () => {
  expect(resetMailFor(true, {})).toEqual({
    name: "Fern",
    appUrl: "https://fern.best",
    from: "Fern <noreply@cherrion.top>",
  });
  // Cherri's address is never the fallback for the link: that sent Fern's users to the other site.
  expect(resetMailFor(true, { APP_URL: "https://cherrion.top" }).appUrl).toBe("https://fern.best");
  expect(resetMailFor(true, { MAIL_FROM: "Cherri Mail <hi@mail.test>" }).from).toBe("Fern <hi@mail.test>");
  // A bare address has no display name to change.
  expect(resetMailFor(true, { MAIL_FROM: "hi@mail.test" }).from).toBe("hi@mail.test");
});

test("Fern's own settings win when they are set", () => {
  const site = resetMailFor(true, { FERN_APP_URL: "https://v2b.fern.test", FERN_MAIL_FROM: "Fern <no@fern.test>" });
  expect(site.appUrl).toBe("https://v2b.fern.test");
  expect(site.from).toBe("Fern <no@fern.test>");
});
