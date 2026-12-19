export interface Typer {
  id: string;
  username: string;
}

/**
 * Who a typing frame names, minus `selfId` and repeats.
 *
 * Two shapes are live: the server used to send one frame per typer
 * (`{ userId, username }`) and now sends one per room per second carrying
 * everyone (`{ users: [{ userId, username }] }`). A page loaded before a
 * deploy can meet either, so both are read.
 */
export function typersIn(frame: unknown, selfId?: string | null): Typer[] {
  const batch = (frame as { users?: unknown } | null)?.users;
  const rows: unknown[] = Array.isArray(batch) ? batch : [frame];
  const out = new Map<string, Typer>();
  for (const row of rows) {
    const { userId, username } = (row ?? {}) as { userId?: unknown; username?: unknown };
    if (typeof userId !== "string" || typeof username !== "string") continue;
    if (!userId || !username || userId === selfId) continue;
    out.set(userId, { id: userId, username });
  }
  return [...out.values()];
}
