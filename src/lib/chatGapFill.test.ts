import { expect, test } from "bun:test";
import { GAP_MAX_PAGES, GAP_PAGE_SIZE, fetchRowsAfter } from "./chatGapFill";

// A room holding ids 1..total, served the way the endpoint does it.
function room(total: number) {
  const asked: number[] = [];
  const fetchPage = async (after: number, limit: number) => {
    asked.push(after);
    const rows: { id: number }[] = [];
    for (let id = after + 1; id <= total && rows.length < limit; id++) rows.push({ id });
    return rows;
  };
  return { asked, fetchPage };
}

test("one short page is the whole gap", async () => {
  const { asked, fetchPage } = room(30);
  const got = await fetchRowsAfter(fetchPage, 10);
  expect(got.complete).toBe(true);
  expect(got.rows.map((r) => r.id)).toEqual(Array.from({ length: 20 }, (_, i) => i + 11));
  expect(asked).toEqual([10]);
});

test("a full page is followed from its last id until a short one", async () => {
  const { asked, fetchPage } = room(GAP_PAGE_SIZE + 5);
  const got = await fetchRowsAfter(fetchPage, 0);
  expect(got.complete).toBe(true);
  expect(got.rows.length).toBe(GAP_PAGE_SIZE + 5);
  expect(asked).toEqual([0, GAP_PAGE_SIZE]);
});

test("stops at the cap and says the gap is not closed", async () => {
  const { asked, fetchPage } = room(GAP_PAGE_SIZE * (GAP_MAX_PAGES + 3));
  const got = await fetchRowsAfter(fetchPage, 0);
  expect(got.complete).toBe(false);
  expect(asked.length).toBe(GAP_MAX_PAGES);
});
