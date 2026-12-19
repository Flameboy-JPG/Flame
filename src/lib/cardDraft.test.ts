import { expect, test } from "bun:test";
import { createCardDraftStore, withCardDraft } from "./cardDraft";

test("readers wake only when a draft actually changes", () => {
  const store = createCardDraftStore();
  let wakes = 0;
  const off = store.subscribe(() => wakes++);
  const empty = store.get();

  // A row saying "no draft" while there is none: same object, nobody woken.
  store.set({ banner: null, nameStyle: null });
  expect(wakes).toBe(0);
  expect(store.get()).toBe(empty);

  store.set({ cardGradient: ["#ff4d97", "#8be9fd"] });
  expect(wakes).toBe(1);
  expect(store.get()).toEqual({
    banner: null,
    cardGradient: ["#ff4d97", "#8be9fd"],
    nameStyle: null,
  });

  // The other drafts are kept when one is set.
  store.set({ banner: "#6272a4" });
  expect(store.get().cardGradient).toEqual(["#ff4d97", "#8be9fd"]);
  expect(wakes).toBe(2);

  off();
  store.set({ banner: null });
  expect(wakes).toBe(2);
});

test("a draft is laid over the saved profile, and no draft leaves it alone", () => {
  const saved = { username: "ann", banner: "/uploads/b.webp", cardGradient: '["#000000","#ffffff"]' };
  const none = { banner: null, cardGradient: null, nameStyle: null };
  expect(withCardDraft(saved, none)).toEqual(saved);
  expect(
    withCardDraft(saved, { ...none, banner: "#6272a4", cardGradient: ["#ff4d97", "#8be9fd"] }),
  ).toEqual({ username: "ann", banner: "#6272a4", cardGradient: '["#ff4d97","#8be9fd"]' });
});

test("an emptied banner field previews as no banner, not as the saved one", () => {
  const saved = { banner: "/uploads/b.webp", cardGradient: null };
  expect(withCardDraft(saved, { banner: "", cardGradient: null, nameStyle: null }).banner).toBe("");
});
