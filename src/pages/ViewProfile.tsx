import { useState, useEffect } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useSafeBack } from "../hooks/useSafeBack";
import {
  Calendar,
  ArrowLeft,
  Copy,
  Frown,
} from "lucide-react";
import type { BadgeEntry } from "../components/Badges";
import ActivityBadge from "../components/ActivityBadge";
import ProfileCardFace from "../components/ProfileCardFace";
import PlayStats from "../components/play/PlayStats";
import { ActivityButton } from "../components/UserActivityLog";
import { authHeaders, getSessionToken, sessionUserId } from "../lib/session";
import { getModAccess } from "../lib/me";
import { confirmDialog } from "../lib/dialog";
import { blockUser, sendFriendRequest, type FriendActionResult } from "../lib/friends";
import { navigateShell } from "../lib/shellNavigate";
import { copyText } from "../lib/clipboard";
import { AchievementsSection } from "../components/Achievements";

interface PublicProfile {
  id: string;
  username: string;
  display: string;
  pfp: string;
  banner?: string;
  bio?: string;
  pronouns?: string | null;
  badges: BadgeEntry[];
  cardGradient?: string | null;
  createdAt: string;
}

// Add friend and Block for someone else's profile. The directory led here and
// stopped: friending a person you had just found meant retyping their name in
// chat. Rendered with key={profile.id}, so moving to another profile starts
// from a clean row instead of the last person's "Request sent".
function FriendActions({ profile }: { profile: PublicProfile }) {
  const [busy, setBusy] = useState(false);
  const [requested, setRequested] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState("");

  const run = async (call: Promise<FriendActionResult>, done: () => void) => {
    setBusy(true);
    setError("");
    const result = await call;
    setBusy(false);
    if (result.ok) done();
    else setError(result.error);
  };

  const block = async () => {
    const ok = await confirmDialog({
      title: `Block ${profile.display || profile.username}?`,
      message:
        "They won't be able to message you, you'll stop seeing their messages, and you'll be removed as friends.",
      confirmText: "Block",
      danger: true,
    });
    if (ok) await run(blockUser({ userId: profile.id }), () => setBlocked(true));
  };

  return (
    <section className="mb-6">
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => void run(sendFriendRequest(profile.username), () => setRequested(true))}
          disabled={busy || requested || blocked}
          className="h-9 px-3 rounded-xl bg-(--accent) text-xs font-semibold text-black hover:brightness-110 transition disabled:opacity-50 disabled:pointer-events-none"
        >
          {requested ? "Request sent" : "Add friend"}
        </button>
        <button
          onClick={() => void block()}
          disabled={busy || blocked}
          className="h-9 px-3 rounded-xl bg-rose-500/15 text-xs font-medium text-rose-400 hover:bg-rose-500/25 transition-colors disabled:opacity-50"
        >
          {blocked ? "Blocked" : "Block"}
        </button>
        {blocked && (
          <span role="status" className="text-xs text-(--text-muted)">
            Unblock them from the Friends tab in chat.
          </span>
        )}
      </div>
      {error && (
        <div
          role="alert"
          className="mt-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
        >
          {error}
        </div>
      )}
    </section>
  );
}

export default function ViewProfile() {
  const { handle } = useParams<{ handle: string }>();
  const goBack = useSafeBack("/members");
  const navigate = useNavigate();

  const [profile, setProfile] = useState<PublicProfile | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [copyStatus, setCopyStatus] = useState("");
  // Managers and up get a way into this account's activity console.
  const [canTrace, setCanTrace] = useState(false);

  useEffect(() => {
    let stale = false;
    getModAccess()
      .then((access) => {
        if (!stale) setCanTrace(!!access?.activity);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, []);

  useEffect(() => {
    async function loadProfile() {
      if (!handle) return;

      const cleanUsername = handle.startsWith("@") ? handle.slice(1) : handle;

      try {
        const res = await fetch(`/api/users/profile/${cleanUsername}`);
        const data = await res.json();

        if (!res.ok) throw new Error(data.error || "Profile load failed");
        setProfile(data);
        // Fire-and-forget view bump. Server dedupes per viewer over 24h and
        // skips self-views, so this stays cheap even on repeated navigations.
        if (getSessionToken()) {
          fetch(`/api/users/${cleanUsername}/view`, {
            method: "POST",
            headers: authHeaders(),
          }).catch(() => {});
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    }

    loadProfile();
  }, [handle]);

  if (loading) {
    return (
      <div className="min-h-screen bg-(--bg) flex items-center justify-center text-xs font-mono text-(--text-muted)">
        Loading profile matrix...
      </div>
    );
  }

  if (error || !profile) {
    return (
      <div className="min-h-screen bg-(--bg) text-(--bright-text) flex flex-col items-center justify-center p-6">
        <Frown size={24} className="text-(--text-muted) mb-3" />
        <p className="text-xs font-medium mb-4 text-(--text-muted)">
          {error || "User not found"}
        </p>
        <button
          onClick={goBack}
          className="h-8 px-4 rounded-xl bg-(--bg-1) border border-(--border-4) text-xs text-(--text) hover:text-(--bright-text) transition-colors flex items-center gap-1.5"
        >
          <ArrowLeft size={12} /> Go Back
        </button>
      </div>
    );
  }

  const myId = sessionUserId();
  const isOwn = myId === profile.id;

  return (
    <div className="min-h-screen bg-(--bg) text-(--bright-text)">
      <div className="max-w-4xl mx-auto px-5 sm:px-8 pt-10 pb-16">
        <button
          onClick={goBack}
          className="group mb-8 text-xs text-(--text-muted) hover:text-(--bright-text) flex items-center gap-1.5 transition-colors"
        >
          <ArrowLeft
            size={12}
            className="group-hover:-translate-x-0.5 transition-transform"
          />
          Back
        </button>

        {/* A container query, not a viewport one: in a split tab the page is
            half as wide as the window says. */}
        <div className="@container mb-10">
          <div className="flex flex-col items-center gap-8 @3xl:flex-row @3xl:items-start">
            {/* The bio stays in About, which has the room the card does not. */}
            <ProfileCardFace profile={{ ...profile, bio: null }} />
            {profile.username && <PlayStats username={profile.username} />}
            <div className="w-full min-w-0 flex-1">
              <div className="mb-6 flex flex-wrap items-center gap-2">
                {isOwn && (
                  <button
                    onClick={() => {
                      // Through the shell when there is one, so the tab's address
                      // bar follows; the bare router is the standalone fallback.
                      navigateShell("flame://profile", () => navigate("/profile"));
                    }}
                    className="shrink-0 h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none"
                  >
                    Edit profile
                  </button>
                )}
                {canTrace && (
                  <ActivityButton
                    username={profile.username}
                    className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-(--border-4) bg-(--bg-2) px-3 text-xs font-medium text-(--bright-text) transition-colors hover:bg-(--bg-3)"
                  />
                )}
                <button
                  type="button"
                  onClick={async () => {
                    setCopyStatus((await copyText(profile.id)) ? "Copied" : "Failed");
                    window.setTimeout(() => setCopyStatus(""), 1200);
                  }}
                  aria-label="Copy UID"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors"
                  title={copyStatus || "Copy UID"}
                >
                  <Copy size={16} />
                </button>
              </div>

              {myId && !isOwn && <FriendActions key={profile.id} profile={profile} />}

              <section className="mb-6">
                <ActivityBadge
                  userId={profile.id}
                  sessionToken={getSessionToken()}
                />
              </section>

              {profile.bio && (
                <section>
                  <h2 className="text-sm font-semibold text-(--bright-text) mb-3 px-0.5">
                    About
                  </h2>
                  <div className="p-4 rounded-xl bg-(--bg-1) border border-(--border-4) text-xs text-(--text) leading-relaxed whitespace-pre-wrap break-words max-h-60 overflow-y-auto">
                    {profile.bio}
                  </div>
                </section>
              )}
            </div>
          </div>
        </div>

        <AchievementsSection username={profile.username} />
        <section className="mt-6 pt-4 border-t border-(--border-4) flex items-center gap-1.5 text-[10px] font-mono text-(--text-muted)">
          <Calendar size={12} />
          <span>
            Joined{" "}
            {new Date(profile.createdAt).toLocaleDateString(undefined, {
              year: "numeric",
              month: "short",
            })}
          </span>
        </section>
      </div>
    </div>
  );
}
