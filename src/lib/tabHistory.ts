// A memory router keeps its history to itself: no index and no length. Each
// entry does carry a key, so following those is enough for the shell to know
// whether an internal tab's Back and Forward have anywhere to go.

export type EntryTrail = { keys: string[]; at: number };

/** The trail after the router lands on `key` by a PUSH, REPLACE or POP. */
export function followEntry(
  trail: EntryTrail,
  key: string,
  type: string,
): EntryTrail {
  if (trail.keys[trail.at] === key) return trail;
  if (type === "PUSH") {
    // A push from the middle drops everything that was ahead.
    return { keys: [...trail.keys.slice(0, trail.at + 1), key], at: trail.at + 1 };
  }
  if (type === "REPLACE") {
    return { keys: trail.keys.map((k, i) => (i === trail.at ? key : k)), at: trail.at };
  }
  return { keys: trail.keys, at: Math.max(0, trail.keys.indexOf(key)) };
}

export function canGo(trail: EntryTrail): { canBack: boolean; canForward: boolean } {
  return { canBack: trail.at > 0, canForward: trail.at < trail.keys.length - 1 };
}
