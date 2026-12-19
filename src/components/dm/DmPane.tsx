import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, Ban, Flag, LogOut, MessageSquare, MoreHorizontal, Pencil, Plus, UserMinus, Users, X } from "lucide-react";
import { patchSettings, readSettings } from "../../lib/settings";
import ContextMenu from "../ContextMenu";
import { confirmDialog, promptDialog } from "../../lib/dialog";
import { BTN_DANGER, BTN_PRIMARY, BTN_SECONDARY, btnDense, ERROR_BANNER } from "../../lib/ui";
import {
  applyDeleted,
  closeDm,
  applyEdited,
  conversationTitle,
  dmApi,
  dmErrorText,
  dropConversation,
  getDmState,
  loadOlder,
  loadThread,
  markDmRead,
  memberName,
  NEW_DM_BANNER,
  rememberConversation,
  setActiveDm,
  toggleReaction,
  useDms,
  isSafetyDismissed,
  pruneSafetyDismissed,
  safetyDismissKey,
  type DmConversation,
  type DmMember,
} from "../../lib/dms";
import DmAvatar, { MemberPfp } from "./DmAvatar";
import DmComposer from "./DmComposer";
import DmMessages from "./DmMessages";
import DmTrustCard from "./DmTrustCard";
import { FlaggedNotice, NonFriendNotice } from "./DmSafetyNotice";
import NewDmModal from "./NewDmModal";
import type { DmEmojiKit, DmReactor } from "./emojiKit";

const REPORTED = "Reported. Thank you.";

// Non-friend notices closed this session, by conversation.
const closedNonFriend = new Set<string>();

const isStranger = (c: DmConversation, meId: string | undefined, friends: DmMember[]) => {
  if (c.kind !== "dm") return false;
  const o = c.members.find((m) => m.id !== meId);
  return !!o && (c.request !== null || !friends.some((f) => f.id === o.id));
};

/** Report the newest message from the other side; returns the line to show. */
async function reportLatestFrom(convId: string, meId: string | undefined): Promise<string> {
  const last = [...(getDmState().threads[convId]?.messages ?? [])].reverse().find((m) => m.fromUserId !== meId);
  if (!last) return "There is no message from them to report yet.";
  const reason = await promptDialog({
    title: "Report message",
    message: "Tell staff what is wrong with it. They'll review this message.",
    placeholder: "Reason",
    confirmText: "Report",
    required: true,
  });
  if (!reason?.trim()) return "";
  try {
    await dmApi.report(convId, last.id, reason.trim());
    return REPORTED;
  } catch (err) {
    return dmErrorText(err);
  }
}

type BlockFn = (u: { userId: string; username: string; name: string }) => Promise<boolean>;

function Requests({
  meId,
  blockUser,
  friends,
  onAccepted,
}: {
  meId: string | undefined;
  friends: DmMember[];
  blockUser: BlockFn;
  onAccepted: (id: string) => void;
}) {
  const { requests, threads } = useDms();
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  useEffect(() => {
    for (const r of requests) if (!threads[r.id]) loadThread(r.id).catch(() => {});
    // Only when the set of requests changes; a thread arriving must not refetch the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requests.map((r) => r.id).join(",")]);

  const run = async (fn: () => Promise<void>) => {
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(dmErrorText(err));
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
      <div className="mx-auto flex max-w-xl flex-col gap-3">
        {error && <div className={ERROR_BANNER}>{error}</div>}
        {info && <p className="text-center text-[11px] text-(--text-muted)">{info}</p>}
        {requests.length === 0 && <p className="py-8 text-center text-sm text-(--text-muted)">No message requests.</p>}
        {requests.map((r) => {
          const sender = r.members.find((m) => m.id !== meId) ?? r.members[0];
          const msgs = (threads[r.id]?.messages ?? []).slice(0, 3);
          return (
            <div key={r.id} className="rounded-xl border border-(--border-4) bg-(--bg-2) p-3">
              <div className="flex items-center gap-2.5">
                {sender && <MemberPfp m={sender} size={36} />}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-(--bright-text)">{conversationTitle(r, meId)}</p>
                  <p className="text-[11px] text-(--text-muted)">wants to message you</p>
                </div>
              </div>
              {sender && isStranger(r, meId, friends) && (
                <NonFriendNotice
                  className="mt-2"
                  name={memberName(sender)}
                  onBlock={() =>
                    run(async () => {
                      const ok = await blockUser({ userId: sender.id, username: sender.username, name: memberName(sender) });
                      if (!ok) return;
                      await dmApi.decline(r.id).catch(() => {});
                      dropConversation(r.id);
                    })
                  }
                  onReport={() => {
                    void reportLatestFrom(r.id, meId).then((m) => {
                      if (m === REPORTED) setInfo(m);
                      else if (m) setError(m);
                    });
                  }}
                />
              )}
              <div className="mt-2 space-y-1 rounded-lg bg-(--bg-1) p-2">
                {msgs.length === 0 ? (
                  <p className="text-xs text-(--text-muted)">No messages to show.</p>
                ) : (
                  msgs.map((m) => (
                    <p key={m.id} className="line-clamp-3 whitespace-pre-wrap break-words text-xs text-(--text)">
                      {m.content || "Sent an image"}
                    </p>
                  ))
                )}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  className={btnDense(BTN_PRIMARY)}
                  onClick={() =>
                    run(async () => {
                      await dmApi.accept(r.id);
                      rememberConversation({ ...r, request: null });
                      onAccepted(r.id);
                    })
                  }
                >
                  Accept
                </button>
                <button
                  className={btnDense(BTN_SECONDARY)}
                  onClick={() =>
                    run(async () => {
                      await dmApi.decline(r.id);
                      dropConversation(r.id);
                    })
                  }
                >
                  Decline
                </button>
                {r.kind === "dm" && sender && (
                  <button
                    className={btnDense(BTN_DANGER)}
                    onClick={() =>
                      run(async () => {
                        const ok = await blockUser({ userId: sender.id, username: sender.username, name: memberName(sender) });
                        if (!ok) return;
                        await dmApi.decline(r.id).catch(() => {});
                        dropConversation(r.id);
                      })
                    }
                  >
                    Block
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function MembersPanel({
  conv,
  meId,
  friends,
  onClose,
  openProfile,
}: {
  conv: DmConversation;
  meId: string | undefined;
  friends: DmMember[];
  onClose: () => void;
  openProfile: (username: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const owner = conv.ownerId === meId;
  const guard = async (fn: () => Promise<void>) => {
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(dmErrorText(err));
    }
  };
  return (
    <div className="absolute right-2 top-full z-20 mt-1 w-72 max-w-[calc(100%-1rem)] rounded-xl border border-(--border-4) bg-(--bg-1) p-2 shadow-2xl">
      <div className="flex items-center justify-between px-1 pb-1">
        <p className="text-[10px] uppercase tracking-wide text-(--text-muted)">Members ({conv.members.length})</p>
        <button onClick={onClose} aria-label="Close" title="Close" className="text-(--text-muted) hover:text-(--bright-text)">
          <X size={14} />
        </button>
      </div>
      <div className="max-h-60 overflow-y-auto">
        {conv.members.map((m) => (
          <div key={m.id} className="group flex items-center gap-2 rounded-md px-1 py-1 hover:bg-(--bg-3)">
            <button onClick={() => openProfile(m.username)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
              <MemberPfp m={m} size={24} />
              <span className="truncate text-xs text-(--text)">{memberName(m)}</span>
              {m.id === conv.ownerId && <span className="text-[10px] text-(--text-muted)">owner</span>}
            </button>
            {owner && m.id !== meId && (
              <button
                aria-label="Remove from group"
                title="Remove from group"
                onClick={() =>
                  guard(async () => {
                    if (!(await confirmDialog({ message: `Remove ${memberName(m)} from the group?`, confirmText: "Remove", danger: true })))
                      return;
                    await dmApi.removeMember(conv.id, m.id);
                    rememberConversation({ ...conv, members: conv.members.filter((x) => x.id !== m.id) });
                  })
                }
                className="hidden h-6 w-6 items-center justify-center rounded-md text-(--text-muted) hover:text-rose-400 group-hover:flex touch:flex"
              >
                <UserMinus size={13} />
              </button>
            )}
          </div>
        ))}
      </div>
      {error && <div className={`${ERROR_BANNER} mt-2`}>{error}</div>}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {owner && (
          <>
            <button className={btnDense(BTN_SECONDARY)} onClick={() => setAdding(true)}>
              <Plus size={12} className="mr-1 inline" />
              Add
            </button>
            <button
              className={btnDense(BTN_SECONDARY)}
              onClick={() =>
                guard(async () => {
                  const name = await promptDialog({ title: "Rename group", defaultValue: conv.name ?? "", placeholder: "Group name", required: true });
                  if (!name?.trim()) return;
                  rememberConversation((await dmApi.rename(conv.id, name.trim())).conversation);
                })
              }
            >
              Rename
            </button>
          </>
        )}
        <button
          className={btnDense(BTN_DANGER)}
          onClick={() =>
            guard(async () => {
              if (!(await confirmDialog({ message: "Leave this group?", confirmText: "Leave", danger: true }))) return;
              await dmApi.leave(conv.id);
              dropConversation(conv.id);
              setActiveDm(null);
            })
          }
        >
          Leave
        </button>
      </div>
      <NewDmModal
        open={adding}
        friends={friends}
        canStart
        addTo={conv}
        onClose={() => setAdding(false)}
        onDone={() => setAdding(false)}
      />
    </div>
  );
}

/** The right-hand side of Chat while Direct Messages is selected. */
function DmPaneInner({
  meId,
  online,
  friends,
  requestsOpen,
  className,
  isMobile,
  onBack,
  onAccepted,
  renderBody,
  emoji,
  openProfile,
  blockUser,
}: {
  meId: string | undefined;
  online: Set<string>;
  friends: DmMember[];
  requestsOpen: boolean;
  className?: string;
  isMobile: boolean;
  onBack: () => void;
  onAccepted: (id: string) => void;
  renderBody: (content: string) => ReactNode;
  emoji: DmEmojiKit;
  openProfile: (username: string) => void;
  blockUser: BlockFn;
}) {
  const { activeId, conversations, requests, threads, status, pending } = useDms();
  const conv = activeId
    ? (conversations.find((c) => c.id === activeId) ?? requests.find((c) => c.id === activeId))
    : undefined;
  const thread = activeId ? threads[activeId] : undefined;
  const [loadError, setLoadError] = useState("");
  const [replyTo, setReplyTo] = useState<{ id: string; msg: import("../../lib/dms").DmMessage } | null>(null);
  const [membersOpen, setMembersOpen] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [bannerGone, setBannerGone] = useState(() => readSettings().dmNoticeDismissed);
  const [notice, setNotice] = useState("");
  const [, bump] = useState(0);
  const [openedAt] = useState(() => Date.now());
  const reactors = useMemo(() => {
    const out: Record<string, DmReactor> = {};
    for (const m of conv?.members ?? []) out[m.id] = { name: memberName(m), avatar: m.avatarUrl ?? "" };
    return out;
  }, [conv?.members]);

  useEffect(() => {
    if (!activeId || threads[activeId]) return;
    loadThread(activeId).catch((err) => setLoadError(dmErrorText(err)));
    // threads is read once to skip a cached conversation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  const unread = conv?.unread ?? 0;
  const loadedCount = thread?.messages.length ?? 0;
  useEffect(() => {
    if (!activeId || !thread) return;
    const mark = () => {
      if (document.hasFocus() && !document.hidden) markDmRead(activeId);
    };
    if (unread > 0) mark();
    window.addEventListener("focus", mark);
    return () => window.removeEventListener("focus", mark);
    // Re-run when the unread count or the thread length changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, unread, loadedCount, !!thread]);

  const doEdit = async (id: number, text: string) => {
      if (!activeId) return;
      try {
        applyEdited(activeId, (await dmApi.edit(activeId, id, text)).message);
      } catch (err) {
        setNotice(dmErrorText(err));
        throw err;
      }
    };
  const doReact = (id: number, e: string) => {
    if (!activeId || !meId) return;
    toggleReaction(activeId, id, e, meId).catch((err) => setNotice(dmErrorText(err)));
  };
  const doDelete = async (id: number) => {
      if (!activeId) return;
      if (!(await confirmDialog({ message: "Delete this message?", confirmText: "Delete", danger: true }))) return;
      try {
        await dmApi.remove(activeId, id);
        applyDeleted(activeId, id);
      } catch (err) {
        setNotice(dmErrorText(err));
      }
    };
  const doReport = async (id: number) => {
      if (!activeId) return;
      const reason = await promptDialog({
        title: "Report message",
        message: "Tell staff what is wrong with it. They'll review this message.",
        placeholder: "Reason",
        confirmText: "Report",
        required: true,
      });
      if (!reason?.trim()) return;
      try {
        await dmApi.report(activeId, id, reason.trim());
        setNotice("Reported. Thank you.");
      } catch (err) {
        setNotice(dmErrorText(err));
      }
    };
  const onLoadOlder = () => (activeId ? loadOlder(activeId) : Promise.resolve());

  const other = conv?.members.find((m) => m.id !== meId);
  const meMember = conv?.members.find((m) => m.id === meId);
  const title = conv ? conversationTitle(conv, meId) : "";

  const blockOther = () => {
    if (!conv || !other) return;
    void blockUser({ userId: other.id, username: other.username, name: memberName(other) }).then((ok) => {
      if (!ok) return;
      dropConversation(conv.id);
      setActiveDm(null);
    });
  };
  const reportOther = () => {
    if (!conv) return;
    void reportLatestFrom(conv.id, meId).then((m) => m && setNotice(m));
  };
  const flagged = conv?.kind === "dm" ? conv.safetyNotice : null;
  const flaggedKey = conv && flagged ? safetyDismissKey(conv.id, flagged.kind) : "";
  const showFlagged = !!flagged && !isSafetyDismissed(readSettings().dmSafetyDismissed, flaggedKey, openedAt);
  const showStranger = !!conv && isStranger(conv, meId, friends) && !closedNonFriend.has(conv.id);

  let body: ReactNode;
  if (!activeId && requestsOpen) {
    body = <Requests meId={meId} friends={friends} blockUser={blockUser} onAccepted={onAccepted} />;
  } else if (!conv) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <MessageSquare size={28} className="text-(--text-muted)" />
        {status?.enabled !== false && (
          <p className="text-sm text-(--text-muted)">
            {status?.tier === "trusted" ? "Pick a conversation, or start a new one with +." : "Pick a conversation."}
          </p>
        )}
        {status && (!status.enabled || status.tier !== "trusted") && (
          <div className="w-full max-w-sm text-left">
            <DmTrustCard status={status} />
          </div>
        )}
      </div>
    );
  } else {
    body = (
      <>
        {status && status.tier === "locked" && (
          <div className="shrink-0 px-3 pt-3 sm:px-4">
            <DmTrustCard status={status} />
          </div>
        )}
        {showFlagged && flagged && (
          <div className="shrink-0 px-3 pt-3 sm:px-4">
            <FlaggedNotice
              kind={flagged.kind}
              onBlock={blockOther}
              onReport={reportOther}
              onOkay={() => {
                const now = Date.now();
                patchSettings({
                  dmSafetyDismissed: { ...pruneSafetyDismissed(readSettings().dmSafetyDismissed, now), [flaggedKey]: now },
                });
                bump((n) => n + 1);
              }}
            />
          </div>
        )}
        {loadError && !thread ? (
          <div className="p-4">
            <div className={ERROR_BANNER}>{loadError}</div>
          </div>
        ) : !thread ? (
          <div className="flex-1 p-4 text-xs text-(--text-muted)">Loading…</div>
        ) : (
          <DmMessages
            messages={thread.messages}
            pending={activeId ? pending[activeId] : undefined}
            me={meMember ? { username: memberName(meMember), avatarUrl: meMember.avatarUrl ?? "" } : undefined}
            hasMore={thread.hasMore}
            meId={meId}
            onLoadOlder={onLoadOlder}
            renderBody={renderBody}
            openProfile={openProfile}
            onReply={(m) => setReplyTo({ id: conv.id, msg: m })}
            onEdit={doEdit}
            onDelete={doDelete}
            onReport={doReport}
            onReact={doReact}
            reactors={reactors}
            emoji={emoji}
            header={
              !bannerGone && !thread.hasMore ? (
                <div className="mt-3 flex items-start gap-2 rounded-lg bg-(--bg-2) px-3 py-1.5 text-[11px] text-(--text-muted)">
                  <span className="min-w-0 flex-1">{NEW_DM_BANNER}</span>
                  <button
                    onClick={() => {
                      setBannerGone(true);
                      patchSettings({ dmNoticeDismissed: true });
                    }}
                    aria-label="Dismiss"
                    title="Dismiss"
                    className="shrink-0 hover:text-(--bright-text)"
                  >
                    <X size={12} />
                  </button>
                </div>
              ) : null
            }
          />
        )}
        {notice && (
          <div className="shrink-0 px-2 sm:px-4">
            <div className={ERROR_BANNER}>{notice}</div>
          </div>
        )}
        {conv.request === "outgoing" && (
          <p className="shrink-0 px-4 pt-2 text-center text-[11px] text-(--text-muted)">
            Your message request is waiting to be accepted.
          </p>
        )}
        {showStranger && other && (
          <div className="shrink-0 px-2 pt-2 sm:px-4">
            <NonFriendNotice
              name={memberName(other)}
              onBlock={blockOther}
              onReport={reportOther}
              onDismiss={() => {
                closedNonFriend.add(conv.id);
                bump((n) => n + 1);
              }}
            />
          </div>
        )}
        <DmComposer
          conversationId={conv.id}
          placeholder={`Message ${conv.kind === "group" ? title : `@${other ? memberName(other) : title}`}`}
          canAttach={status?.tier === "trusted"}
          replyingTo={replyTo && replyTo.id === conv.id ? replyTo.msg : null}
          onClearReply={() => setReplyTo(null)}
          disabled={status?.enabled === false}
          emoji={emoji}
        />
      </>
    );
  }

  return (
    <main className={`flex min-w-0 flex-1 flex-col ${className ?? ""}`}>
      <header className="relative flex h-14 shrink-0 items-center gap-2 border-b border-(--border-4) px-2 sm:px-4">
        {isMobile && (
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            title="Back"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
          >
            <ArrowLeft size={18} />
          </button>
        )}
        {conv ? (
          <>
            <DmAvatar conv={conv} meId={meId} online={online} size={28} />
            <span className="min-w-0 flex-1 truncate text-sm font-semibold text-(--bright-text)">{title}</span>
            {conv.kind === "group" && (
              <button
                onClick={() => setMembersOpen((v) => !v)}
                aria-label="Members"
                title="Members"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text)"
              >
                <Users size={16} />
              </button>
            )}
            <button
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setMenu({ x: r.right - 200, y: r.bottom + 4 });
              }}
              aria-label="Conversation options"
              title="Conversation options"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text)"
            >
              <MoreHorizontal size={16} />
            </button>
            {membersOpen && conv.kind === "group" && (
              <MembersPanel conv={conv} meId={meId} friends={friends} onClose={() => setMembersOpen(false)} openProfile={openProfile} />
            )}
            {menu && (
              <ContextMenu
                x={menu.x}
                y={menu.y}
                onClose={() => setMenu(null)}
                items={[
                  conv.kind === "group"
                    ? {
                        label: "Leave group",
                        icon: <LogOut size={14} />,
                        danger: true,
                        onSelect: () => {
                          void (async () => {
                            if (!(await confirmDialog({ message: "Leave this group?", confirmText: "Leave", danger: true }))) return;
                            try {
                              await dmApi.leave(conv.id);
                              dropConversation(conv.id);
                              setActiveDm(null);
                            } catch (err) {
                              setNotice(dmErrorText(err));
                            }
                          })();
                        },
                      }
                    : {
                        label: "Close DM",
                        icon: <X size={14} />,
                        onSelect: () => {
                          closeDm(conv.id).catch((err) => setNotice(dmErrorText(err)));
                        },
                      },
                  conv.kind === "dm" && other ? {
                        label: "Block",
                        icon: <Ban size={14} />,
                        danger: true,
                        onSelect: () => {
                          void blockUser({ userId: other.id, username: other.username, name: memberName(other) }).then((ok) => {
                            if (!ok) return;
                            dropConversation(conv.id);
                            setActiveDm(null);
                          });
                        },
                      }
                    : false,
                  conv.kind === "group" && conv.ownerId === meId && {
                    label: "Rename group",
                    icon: <Pencil size={14} />,
                    onSelect: () => setMembersOpen(true),
                  },
                  {
                    label: "Report latest message",
                    icon: <Flag size={14} />,
                    danger: true,
                    onSelect: () => {
                      const last = [...(thread?.messages ?? [])].reverse().find((m) => m.fromUserId !== meId);
                      if (last) void doReport(last.id);
                      else setNotice("There is no message from them to report yet.");
                    },
                  },
                ]}
              />
            )}
          </>
        ) : (
          <span className="flex-1 text-sm font-semibold text-(--bright-text)">
            {requestsOpen ? "Message requests" : "Direct messages"}
          </span>
        )}
      </header>
      {body}
    </main>
  );
}

/** Keyed by conversation so each starts with its own menus and notices closed. */
export default function DmPane(props: React.ComponentProps<typeof DmPaneInner>) {
  const { activeId } = useDms();
  useEffect(() => () => setActiveDm(null), []);
  return <DmPaneInner key={activeId ?? (props.requestsOpen ? "requests" : "none")} {...props} />;
}
