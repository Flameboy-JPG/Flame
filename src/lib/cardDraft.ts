import type { UsernameStylePayload } from "./equipped";

// What the Profile editor holds that is not saved yet, kept outside React
// state. A colour picker fires on every pointer move; in the page's state each
// move re-rendered the whole Profile page, so only the card that draws the
// draft subscribes (via useSyncExternalStore), as with music's progress store.
// One store per mounted page rather than a module global: every shell tab
// shares this realm, and two Profile tabs would otherwise share a draft.
export interface CardDraft {
  /** "" is a draft too: the banner being cleared. Null is "not editing". */
  banner: string | null;
  cardGradient: [string, string] | null;
  nameStyle: UsernameStylePayload | null;
}

export interface CardDraftStore {
  get: () => CardDraft;
  set: (patch: Partial<CardDraft>) => void;
  subscribe: (fn: () => void) => () => void;
}

export function createCardDraftStore(): CardDraftStore {
  let value: CardDraft = { banner: null, cardGradient: null, nameStyle: null };
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set: (patch) => {
      const keys = Object.keys(patch) as (keyof CardDraft)[];
      // A row reports "no draft" every time it settles. That must not hand
      // readers a new object, or the card would re-render for nothing.
      if (keys.every((k) => Object.is(value[k], patch[k]))) return;
      value = { ...value, ...patch };
      subs.forEach((fn) => fn());
    },
    subscribe: (fn) => {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
  };
}

/** The profile the card should draw: the saved one with the drafts over it. */
export function withCardDraft<
  T extends { banner?: string | null; cardGradient?: string | null },
>(saved: T, draft: CardDraft): T {
  return {
    ...saved,
    banner: draft.banner ?? saved.banner,
    cardGradient: draft.cardGradient ? JSON.stringify(draft.cardGradient) : saved.cardGradient,
  };
}
