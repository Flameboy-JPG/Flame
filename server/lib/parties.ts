


export interface PartyTrack {
  id: number;
  [key: string]: unknown;
}

export type PartyCommandType =
  | "cherri:music:play"
  | "cherri:music:toggle"
  | "cherri:music:pause"
  | "cherri:music:resume"
  | "cherri:music:next"
  | "cherri:music:prev"
  | "cherri:music:seek"
  | "cherri:music:set-volume"
  | "cherri:music:toggle-mute"
  | "cherri:music:toggle-shuffle"
  | "cherri:music:toggle-repeat"
  | "cherri:music:select-index"
  | "cherri:music:queue-add"
  | "cherri:music:queue-next"
  | "cherri:music:queue-remove"
  | "cherri:music:queue-clear"
  | "cherri:music:queue-reorder"
  | "cherri:music:request-state";

export interface PartyMember {
  userId: string;
  username: string;
  avatarUrl: string;
  joinedAt: number;
}


export interface PartyMusicSnapshot {
  current: PartyTrack | null;
  queue: PartyTrack[];
  index: number;
  playing: boolean;
  progress: number;
  duration: number;
}

export interface Party {
  id: string;
  hostId: string;
  openControl: boolean;
  members: Map<string, PartyMember>;
  music: PartyMusicSnapshot;
  lastActiveAt: number;
}

const parties = new Map<string, Party>();
export const MAX_PARTY_QUEUE = 500;
export const PARTY_IDLE_TTL_MS = 6 * 60 * 60_000;

export function boundPartyQueue(queue: unknown): PartyTrack[] {
  if (!Array.isArray(queue)) return [];
  return queue.slice(0, MAX_PARTY_QUEUE) as PartyTrack[];
}

export function createParty(
  id: string,
  host: PartyMember,
  music: PartyMusicSnapshot,
): Party {
  const party: Party = {
    id,
    hostId: host.userId,
    openControl: false,
    members: new Map([[host.userId, host]]),
    music: { ...music, queue: boundPartyQueue(music.queue) },
    lastActiveAt: Date.now(),
  };
  parties.set(id, party);
  return party;
}

export function getParty(id: string): Party | undefined {
  const party = parties.get(id);
  if (party) party.lastActiveAt = Date.now();
  return party;
}

export function endParty(id: string) {
  parties.delete(id);
}

export function joinParty(party: Party, member: PartyMember) {
  party.members.set(member.userId, member);
  party.lastActiveAt = Date.now();
}


export function leaveParty(
  party: Party,
  userId: string,
): "ended" | "promoted" | "left" {
  party.members.delete(userId);
  if (party.members.size === 0) {
    endParty(party.id);
    return "ended";
  }
  if (party.hostId !== userId) return "left";
  const next = [...party.members.values()].sort(
    (a, b) => a.joinedAt - b.joinedAt,
  )[0];
  party.hostId = next.userId;
  return "promoted";
}

export function canControl(party: Party, userId: string): boolean {
  return party.hostId === userId || party.openControl;
}

export function partyRoster(party: Party) {
  return {
    id: party.id,
    hostId: party.hostId,
    openControl: party.openControl,
    members: [...party.members.values()],
  };
}


const SYNCED_COMMANDS = new Set<PartyCommandType>([
  "cherri:music:play",
  "cherri:music:toggle",
  "cherri:music:pause",
  "cherri:music:resume",
  "cherri:music:next",
  "cherri:music:prev",
  "cherri:music:seek",
  "cherri:music:select-index",
  "cherri:music:queue-add",
  "cherri:music:queue-next",
  "cherri:music:queue-remove",
  "cherri:music:queue-clear",
  "cherri:music:queue-reorder",
]);

export function isSyncedCommand(type: string): boolean {
  return SYNCED_COMMANDS.has(type as PartyCommandType);
}

/** Diagnostic size for /api/system/memory. */
export function partyStats() {
  let members = 0;
  for (const p of parties.values()) members += p.members.size;
  return { parties: parties.size, members };
}

export function sweepExpiredParties(now = Date.now()): number {
  let expired = 0;
  for (const [id, party] of parties) {
    if (now - party.lastActiveAt <= PARTY_IDLE_TTL_MS) continue;
    parties.delete(id);
    expired++;
  }
  return expired;
}

const partySweep = setInterval(sweepExpiredParties, 60_000);
partySweep.unref?.();
