// How a match's thread is named and which channel it answers to. Its own file with no
// imports, because the chat routes and the mention code need it and must not load the
// games to get it.

/** Every match thread sits under this one public channel. */
export const PLAYABLES_CHANNEL = "playables";

// `_` can't be in a channel name staff make (CHANNEL_NAME_RE in routes/chat.ts), so a
// real channel can never be taken for a thread.
const PREFIX = "m_";

export const threadName = (matchId: string) => `${PREFIX}${matchId}`;
export const isMatchRoom = (room: string) => room.startsWith(PREFIX);
