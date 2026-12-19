/** Rows asked for per request: the most the messages endpoint gives. */
export const GAP_PAGE_SIZE = 100;
/**
 * Pages worth filling. Past this the reader is better served by the newest
 * page, as when the channel is opened: mounting several hundred rows in one
 * commit is what a Chromebook chokes on.
 */
export const GAP_MAX_PAGES = 2;

/**
 * Every row after `lastId`, oldest first, asked for a page at a time until a
 * short page says there is no more. One request used to be all there was, so
 * a disconnect longer than a page left a silent hole before the live edge.
 * `complete` is false when the cap was reached with rows still to come; the
 * caller must not merge those, the hole would only have moved.
 */
export async function fetchRowsAfter<T extends { id: number }>(
  fetchPage: (after: number, limit: number) => Promise<T[]>,
  lastId: number,
): Promise<{ rows: T[]; complete: boolean }> {
  const rows: T[] = [];
  let after = lastId;
  for (let page = 0; page < GAP_MAX_PAGES; page++) {
    const batch = await fetchPage(after, GAP_PAGE_SIZE);
    rows.push(...batch);
    if (batch.length < GAP_PAGE_SIZE) return { rows, complete: true };
    after = batch[batch.length - 1].id;
  }
  return { rows, complete: false };
}
