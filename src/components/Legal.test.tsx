import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Fern's legal text is Cherri's with the name swapped at render time, so a
// sentence that slips past rebrand() would put the other site's name in front
// of Fern's visitors.
test("Fern's privacy policy and terms never name Cherri", async () => {
  (globalThis as Record<string, unknown>).__FERN_BRAND__ = true;
  const { PrivacyPolicy, Terms } = await import("./Legal");
  for (const doc of [PrivacyPolicy, Terms]) {
    const html = renderToStaticMarkup(createElement(doc));
    expect(html).not.toMatch(/cherri/i);
    expect(html).toContain("Fern");
  }
});

// The sign-up line's links have to open the document they name.
test("the legal section opens on the document asked for", async () => {
  const { default: LegalSection } = await import("./Legal");
  const html = renderToStaticMarkup(createElement(LegalSection, { initial: "terms" }));
  expect(html).toContain("class action waiver");
});
