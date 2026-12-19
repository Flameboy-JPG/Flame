import { useCallback, useEffect, useRef, useState } from "react";
import type { Participant, RemoteAudioTrack, RemoteTrack, RemoteTrackPublication, Room } from "livekit-client";
import { sameSet } from "../sameSet";

export type VoiceKind = "channel" | "dm";

export type VoiceParticipant = {
  id: string;
  username: string;
  avatar: string;
  speaking: boolean;
  muted: boolean;
  /** A moderator revoked their publish permission (distinct from self-mute). */
  serverMuted: boolean;
  isLocal: boolean;
  volume: number;
};

export type ScreenShare = { id: string; name: string; volume: number };

export type VoiceController = {
  room: string | null;
  kind: VoiceKind | null;
  connecting: boolean;
  /** LiveKit lost the connection and is retrying; audio is paused meanwhile. */
  reconnecting: boolean;
  muted: boolean;
  /** True while a moderator has this client server-muted; unmute is refused. */
  serverMuted: boolean;
  deafened: boolean;
  sharing: boolean;
  canScreenShare: boolean;
  quality: string;
  participants: VoiceParticipant[];
  screenShares: ScreenShare[];
  error: string | null;
  clearError: () => void;
  join: (kind: VoiceKind, room: string) => Promise<void>;
  leave: () => Promise<void>;
  toggleMute: () => Promise<void>;
  toggleDeafen: () => Promise<void>;
  toggleScreenShare: () => Promise<void>;
  /** Attaches one element to a share's video track. Pair with detachScreen. */
  attachScreen: (id: string, el: HTMLVideoElement) => void;
  detachScreen: (id: string, el: HTMLVideoElement) => void;
  setVolume: (id: string, pct: number) => void;
  /** Volume of a participant's screen share audio, separate from their mic. */
  setScreenVolume: (id: string, pct: number) => void;
};

const HEARTBEAT_MS = 20_000;

function postJson(path: string, headers: Record<string, string>, body: unknown) {
  return fetch(path, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// livekit-client is imported lazily inside join(), so its Track.Source enum is
// not in scope for the volume setters; compare against the enum's value.
function isScreenAudio(pub: { source: unknown }): boolean {
  return pub.source === "screen_share_audio";
}

function sameParticipant(a: VoiceParticipant, b: VoiceParticipant): boolean {
  return (
    a.id === b.id &&
    a.username === b.username &&
    a.avatar === b.avatar &&
    a.speaking === b.speaking &&
    a.muted === b.muted &&
    a.serverMuted === b.serverMuted &&
    a.isLocal === b.isLocal &&
    a.volume === b.volume
  );
}

/** `prev` itself when nothing changed, otherwise `next` with the previous
 * object reused for everyone who did not change. Exported for the test. */
export function mergeParticipants(
  prev: VoiceParticipant[],
  next: VoiceParticipant[],
): VoiceParticipant[] {
  const byId = new Map(prev.map((p) => [p.id, p]));
  let unchanged = next.length === prev.length;
  const merged = next.map((n, i) => {
    const old = byId.get(n.id);
    const keep = old && sameParticipant(old, n) ? old : n;
    if (keep !== prev[i]) unchanged = false;
    return keep;
  });
  return unchanged ? prev : merged;
}

function participantAvatar(p: Participant): string {
  try {
    return p.metadata ? (JSON.parse(p.metadata).pfp ?? "") : "";
  } catch {
    return "";
  }
}

/**
 * Voice channels + DM calls, backed by LiveKit: mute/deafen/screen share, one
 * Room per call, against /api/voice/* with Bearer-token auth.
 */
export function useVoice(authHeaders: Record<string, string>): VoiceController {
  const roomRef = useRef<Room | null>(null);
  // Keyed by track sid, not participant: a screen share carries its own audio
  // track, and keying by participant made the second track overwrite the
  // first, so the mic element leaked in the DOM (and kept playing) after the
  // share ended or the call was left.
  const audioEls = useRef<Map<string, HTMLAudioElement>>(new Map());
  const videoTracks = useRef<Map<string, RemoteTrack>>(new Map());
  const volumes = useRef<Map<string, number>>(new Map());
  const screenVolumes = useRef<Map<string, number>>(new Map());
  const speaking = useRef<Set<string>>(new Set());
  const deafenedRef = useRef(false);
  const mutedBeforeDeafenRef = useRef(false);
  // What the user asked for, independent of what a moderator imposed, so an
  // unmute by a moderator restores the user's own choice rather than
  // force-enabling their mic.
  const selfMutedRef = useRef(false);
  const activeRoomRef = useRef<string | null>(null);
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const headersRef = useRef(authHeaders);
  useEffect(() => {
    headersRef.current = authHeaders;
  }, [authHeaders]);

  const [room, setRoom] = useState<string | null>(null);
  const [kind, setKind] = useState<VoiceKind | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [muted, setMuted] = useState(false);
  const [serverMuted, setServerMuted] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [canScreenShare, setCanScreenShare] = useState(false);
  const [quality, setQuality] = useState("unknown");
  const [error, setError] = useState<string | null>(null);
  const [participants, setParticipants] = useState<VoiceParticipant[]>([]);
  const [screenShares, setScreenShares] = useState<ScreenShare[]>([]);

  const rebuild = useCallback(() => {
    const r = roomRef.current;
    if (!r) {
      setParticipants([]);
      return;
    }
    const build = (p: Participant, isLocal: boolean): VoiceParticipant => ({
      id: p.identity,
      username: p.name || p.identity,
      avatar: participantAvatar(p),
      speaking: speaking.current.has(p.identity),
      muted: !p.isMicrophoneEnabled,
      serverMuted: p.permissions ? !p.permissions.canPublish : false,
      isLocal,
      volume: volumes.current.get(p.identity) ?? 100,
    });
    const next = [
      build(r.localParticipant, true),
      ...[...r.remoteParticipants.values()].map((p) => build(p, false)),
    ];
    // Most rebuilds change nothing anyone can see. Handing React the previous
    // array (and previous objects for whoever did not change) lets it skip the
    // render of the whole chat page, which owns this hook.
    setParticipants((prev) => mergeParticipants(prev, next));
  }, []);

  const teardown = useCallback(() => {
    for (const el of audioEls.current.values()) el.remove();
    audioEls.current.clear();
    videoTracks.current.clear();
    volumes.current.clear();
    screenVolumes.current.clear();
    speaking.current = new Set();
    deafenedRef.current = false;
    mutedBeforeDeafenRef.current = false;
    selfMutedRef.current = false;
    roomRef.current = null;
    if (heartbeatRef.current) {
      clearInterval(heartbeatRef.current);
      heartbeatRef.current = null;
    }
    activeRoomRef.current = null;
    setRoom(null);
    setKind(null);
    setParticipants([]);
    setScreenShares([]);
    setMuted(false);
    setServerMuted(false);
    setDeafened(false);
    setSharing(false);
    setCanScreenShare(false);
    setReconnecting(false);
    setQuality("unknown");
  }, []);

  const leave = useCallback(async () => {
    const activeRoom = activeRoomRef.current;
    const r = roomRef.current;
    if (r) {
      try {
        await r.disconnect();
      } catch {
        // Already gone; teardown below is what matters.
      }
    }
    teardown();
    if (activeRoom) {
      postJson("/api/voice/leave", headersRef.current, { room: activeRoom }).catch(() => {});
    }
  }, [teardown]);

  const join = useCallback(
    async (nextKind: VoiceKind, nextRoom: string) => {
      // Clicking the channel you are already in used to leave and rejoin,
      // which everyone else heard as a drop.
      if (roomRef.current && activeRoomRef.current === nextRoom) return;
      if (roomRef.current) await leave();
      setConnecting(true);
      setError(null);
      setRoom(nextRoom);
      setKind(nextKind);
      activeRoomRef.current = nextRoom;
      try {
        const [lk, tokenRes] = await Promise.all([
          import("livekit-client"),
          postJson("/api/voice/token", headersRef.current, { kind: nextKind, room: nextRoom }).then(
            async (r) => {
              if (!r.ok) {
                const body = (await r.json().catch(() => ({}))) as { error?: string };
                throw new Error(body.error || "Couldn't get a voice token.");
              }
              return r.json() as Promise<{ token: string; url: string; canScreenShare: boolean }>;
            },
          ),
        ]);
        const { Room, RoomEvent, Track, DisconnectReason } = lk;
        const rm = new Room({ adaptiveStream: true, dynacast: true });
        roomRef.current = rm;
        const syncSharing = () => {
          setSharing(rm.localParticipant.isScreenShareEnabled);
          rebuild();
        };
        rm.on(RoomEvent.ParticipantConnected, rebuild)
          .on(RoomEvent.ParticipantDisconnected, rebuild)
          .on(RoomEvent.TrackMuted, rebuild)
          .on(RoomEvent.TrackUnmuted, rebuild)
          .on(RoomEvent.LocalTrackPublished, syncSharing)
          .on(RoomEvent.LocalTrackUnpublished, syncSharing)
          .on(RoomEvent.Reconnecting, () => setReconnecting(true))
          .on(RoomEvent.Reconnected, () => {
            setReconnecting(false);
            rebuild();
          })
          .on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
            // LiveKit re-announces the same speakers as their audio levels
            // move, several times a second while anyone is talking.
            const next = new Set(speakers.map((s) => s.identity));
            if (sameSet(next, speaking.current)) return;
            speaking.current = next;
            rebuild();
          })
          .on(RoomEvent.ConnectionQualityChanged, (q, participant) => {
            if (participant === rm.localParticipant) setQuality(q);
          })
          // A moderator's server-mute arrives as a permission change: LiveKit
          // unpublishes the mic itself, so the client only has to reflect it
          // and, on restore, give the mic back unless the user had muted.
          .on(RoomEvent.ParticipantPermissionsChanged, (_prev, participant) => {
            if (participant !== rm.localParticipant) {
              rebuild();
              return;
            }
            const canPublish = rm.localParticipant.permissions?.canPublish ?? true;
            setServerMuted(!canPublish);
            if (!canPublish) {
              setMuted(true);
              setSharing(false);
            } else if (!selfMutedRef.current && !deafenedRef.current) {
              rm.localParticipant
                .setMicrophoneEnabled(true)
                .then(() => setMuted(false))
                .catch(() => {});
            }
            rebuild();
          })
          .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, pub: RemoteTrackPublication, participant: Participant) => {
            if (track.kind === Track.Kind.Video) {
              videoTracks.current.set(participant.identity, track);
              setScreenShares((cur) =>
                cur.some((s) => s.id === participant.identity)
                  ? cur
                  : [
                      ...cur,
                      {
                        id: participant.identity,
                        name: participant.name || participant.identity,
                        volume: screenVolumes.current.get(participant.identity) ?? 100,
                      },
                    ],
              );
              return;
            }
            if (track.kind !== Track.Kind.Audio) return;
            const el = track.attach();
            el.muted = deafenedRef.current;
            document.body.appendChild(el);
            audioEls.current.set(track.sid ?? `${participant.identity}:${Date.now()}`, el);
            // Share audio has its own volume so a loud game or video can be
            // turned down without also losing the person's voice.
            const vols = pub.source === Track.Source.ScreenShareAudio ? screenVolumes : volumes;
            const pct = vols.current.get(participant.identity) ?? 100;
            vols.current.set(participant.identity, pct);
            (track as RemoteAudioTrack).setVolume(pct / 100);
            rebuild();
          })
          .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack, _pub, participant: Participant) => {
            track.detach().forEach((el) => el.remove());
            if (track.kind === Track.Kind.Video) {
              if (videoTracks.current.get(participant.identity) === track)
                videoTracks.current.delete(participant.identity);
              setScreenShares((cur) => cur.filter((s) => s.id !== participant.identity));
              return;
            }
            if (track.sid) audioEls.current.delete(track.sid);
          })
          .on(RoomEvent.Disconnected, (reason) => {
            if (reason === DisconnectReason.PARTICIPANT_REMOVED)
              setError("A moderator disconnected you from voice.");
            else if (reason === DisconnectReason.DUPLICATE_IDENTITY)
              setError("You joined voice from another tab, so this one was disconnected.");
            else if (reason === DisconnectReason.ROOM_DELETED)
              setError("The voice room was closed.");
            teardown();
          });

        await rm.connect(tokenRes.url, tokenRes.token);
        setCanScreenShare(!!tokenRes.canScreenShare);
        // Still server-muted from before (the token came without publish
        // rights): join muted, and let the permission change hand the mic
        // back when a moderator lifts it.
        const canPublish = rm.localParticipant.permissions?.canPublish ?? true;
        setServerMuted(!canPublish);
        if (!canPublish) {
          setMuted(true);
        } else {
          try {
            await rm.localParticipant.setMicrophoneEnabled(true);
            setMuted(false);
          } catch {
            // No microphone, or permission refused: stay in the call muted
            // rather than failing the join. They can still hear everyone.
            setMuted(true);
            selfMutedRef.current = true;
            setError("Your microphone isn't available, so you joined muted.");
          }
        }
        rebuild();

        postJson("/api/voice/join", headersRef.current, { kind: nextKind, room: nextRoom }).catch(() => {});
        heartbeatRef.current = setInterval(() => {
          // ok:false means the server's in-memory roster lost us (restart or
          // sweep) while LiveKit kept the call up; rejoin so we show up again.
          postJson("/api/voice/heartbeat", headersRef.current, { room: nextRoom })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
              if (d && d.ok === false)
                return postJson("/api/voice/join", headersRef.current, { kind: nextKind, room: nextRoom });
            })
            .catch(() => {});
        }, HEARTBEAT_MS);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Couldn't join voice.");
        await leave();
      } finally {
        setConnecting(false);
      }
    },
    [leave, rebuild, teardown],
  );

  const toggleMute = useCallback(async () => {
    const r = roomRef.current;
    if (!r) return;
    const next = !muted;
    if (!next && serverMuted) return;
    selfMutedRef.current = next;
    try {
      await r.localParticipant.setMicrophoneEnabled(!next);
      setMuted(next);
    } catch {
      setMuted(!r.localParticipant.isMicrophoneEnabled);
    }
    rebuild();
  }, [muted, serverMuted, rebuild]);

  const toggleDeafen = useCallback(async () => {
    const r = roomRef.current;
    if (!r) return;
    const next = !deafenedRef.current;
    deafenedRef.current = next;
    setDeafened(next);
    for (const el of audioEls.current.values()) el.muted = next;
    if (next) {
      mutedBeforeDeafenRef.current = !r.localParticipant.isMicrophoneEnabled;
      if (r.localParticipant.isMicrophoneEnabled) {
        await r.localParticipant.setMicrophoneEnabled(false).catch(() => {});
        setMuted(true);
      }
    } else if (!mutedBeforeDeafenRef.current && !serverMuted) {
      await r.localParticipant.setMicrophoneEnabled(true).catch(() => {});
      setMuted(false);
    }
    rebuild();
  }, [rebuild, serverMuted]);

  const setVolume = useCallback(
    (id: string, pct: number) => {
      volumes.current.set(id, pct);
      const remote = roomRef.current?.remoteParticipants.get(id);
      remote?.audioTrackPublications.forEach((pub) => {
        if (isScreenAudio(pub)) return;
        const track = pub.track as RemoteAudioTrack | undefined;
        track?.setVolume(pct / 100);
      });
      rebuild();
    },
    [rebuild],
  );

  const setScreenVolume = useCallback((id: string, pct: number) => {
    screenVolumes.current.set(id, pct);
    const remote = roomRef.current?.remoteParticipants.get(id);
    remote?.audioTrackPublications.forEach((pub) => {
      if (!isScreenAudio(pub)) return;
      const track = pub.track as RemoteAudioTrack | undefined;
      track?.setVolume(pct / 100);
    });
    setScreenShares((cur) => cur.map((s) => (s.id === id ? { ...s, volume: pct } : s)));
  }, []);

  const toggleScreenShare = useCallback(async () => {
    const r = roomRef.current;
    if (!r) return;
    try {
      const next = !r.localParticipant.isScreenShareEnabled;
      await r.localParticipant.setScreenShareEnabled(next, { audio: true });
    } catch (e) {
      // Cancelling the picker rejects too; only a real failure is worth a line.
      const name = e instanceof Error ? e.name : "";
      if (name !== "NotAllowedError" && name !== "AbortError")
        setError("Couldn't start screen sharing.");
    }
    setSharing(roomRef.current?.localParticipant.isScreenShareEnabled ?? false);
  }, []);

  const attachScreen = useCallback((id: string, el: HTMLVideoElement) => {
    videoTracks.current.get(id)?.attach(el);
  }, []);

  // Detaching a specific element rather than track.detach(): the latter drops
  // every element on the track, so unmounting the small tile blanked the
  // zoomed view that had just attached.
  const detachScreen = useCallback((id: string, el: HTMLVideoElement) => {
    videoTracks.current.get(id)?.detach(el);
  }, []);

  const clearError = useCallback(() => setError(null), []);

  useEffect(() => {
    return () => {
      void leave();
    };
  }, [leave]);

  return {
    room,
    kind,
    connecting,
    reconnecting,
    muted,
    serverMuted,
    deafened,
    sharing,
    canScreenShare,
    quality,
    participants,
    screenShares,
    error,
    clearError,
    join,
    leave,
    toggleMute,
    toggleDeafen,
    toggleScreenShare,
    attachScreen,
    detachScreen,
    setVolume,
    setScreenVolume,
  };
}
