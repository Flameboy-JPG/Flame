export interface Person {
  id: string;
  username: string;
  display: string;
}

/** One message as copied into a report when it was filed. */
export interface SnapshotLine {
  id: number;
  sentAt: string;
  fromUserId: string;
  username: string;
  content: string;
  imageUrl: string | null;
  reported?: boolean;
}

export function personLabel(p: Pick<Person, "username" | "display">): string {
  const display = p.display?.trim();
  return display && display !== p.username ? `${display} (@${p.username})` : `@${p.username}`;
}

// The snapshot is what the reporter saw, so it wins over the live row: the
// author may have edited or deleted the message since. Reports filed before
// snapshots existed only have the live row.
export function reportedLine(r: {
  snapshot?: SnapshotLine[];
  message: { content: string; username: string } | null;
}): { username: string; content: string; imageUrl: string | null; editedSince: boolean } | null {
  const snap = r.snapshot?.find((l) => l.reported);
  if (snap)
    return {
      username: snap.username,
      content: snap.content,
      imageUrl: snap.imageUrl ?? null,
      editedSince: !!r.message && r.message.content !== snap.content,
    };
  return r.message
    ? { username: r.message.username, content: r.message.content, imageUrl: null, editedSince: false }
    : null;
}
