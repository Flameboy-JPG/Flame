import { useState } from "react";
import { Inbox, Plus, X } from "lucide-react";
import { confirmDialog } from "../../lib/dialog";
import { COUNT_BADGE } from "../../lib/ui";
import {
  closeDm,
  conversationTitle,
  dmApi,
  dropConversation,
  setActiveDm,
  useDms,
  type DmMember,
} from "../../lib/dms";
import DmAvatar from "./DmAvatar";
import DmTrustCard from "./DmTrustCard";
import NewDmModal from "./NewDmModal";

/** The Direct Messages list that replaces the channel list in the sidebar. */
export default function DmSidebar({
  meId,
  online,
  friends,
  requestsOpen,
  onOpenRequests,
  onSelect,
}: {
  meId: string | undefined;
  online: Set<string>;
  friends: DmMember[];
  requestsOpen: boolean;
  onOpenRequests: () => void;
  onSelect: (id: string) => void;
}) {
  const { conversations, requests, status, activeId } = useDms();
  const [newOpen, setNewOpen] = useState(false);
  const canStart = !!status?.enabled && status.tier === "trusted";

  const close = async (id: string, group: boolean) => {
    try {
      if (group) {
        const ok = await confirmDialog({ message: "Leave this group?", confirmText: "Leave", danger: true });
        if (!ok) return;
        await dmApi.leave(id);
        dropConversation(id);
        if (activeId === id) setActiveDm(null);
      } else {
        await closeDm(id);
      }
    } catch {
      /* the row stays; the server said no */
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between px-1">
        <p className="text-[10px] uppercase tracking-wide text-(--text-muted)">Direct messages</p>
        {canStart && (
          <button
            onClick={() => setNewOpen(true)}
            aria-label="New message"
            title="New message"
            className="flex h-6 w-6 items-center justify-center rounded-md text-(--text-muted) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text)"
          >
            <Plus size={14} />
          </button>
        )}
      </div>

      {/* Turned off, the pane says so once; saying it here too was noise. */}
      {status?.enabled && status.tier !== "trusted" && <DmTrustCard status={status} />}

      {requests.length > 0 && (
        <button
          onClick={onOpenRequests}
          className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-xs font-medium transition-colors ${
            requestsOpen && !activeId ? "bg-(--bg-3) text-(--bright-text)" : "text-(--text-muted) hover:bg-(--bg-2)"
          }`}
        >
          <Inbox size={15} className="shrink-0" />
          <span className="flex-1 text-left">Message requests</span>
          <span className={COUNT_BADGE}>{requests.length}</span>
        </button>
      )}

      {conversations.length === 0 ? (
        status?.enabled !== false && (
          <p className="px-1 py-2 text-xs text-(--text-muted)">
            {canStart ? "No conversations yet. Press + to start one." : "No conversations yet."}
          </p>
        )
      ) : (
        conversations.map((c) => {
          const selected = activeId === c.id;
          const last = c.lastMessage;
          return (
            <div key={c.id} className="group relative">
              <button
                onClick={() => onSelect(c.id)}
                className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors touch:pr-9 ${
                  selected ? "bg-(--bg-3) text-(--bright-text)" : "text-(--text) hover:bg-(--bg-2)"
                }`}
              >
                <DmAvatar conv={c} meId={meId} online={online} />
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-sm ${c.unread > 0 ? "font-semibold text-(--bright-text)" : ""}`}>
                    {conversationTitle(c, meId)}
                  </span>
                  <span className="block truncate text-[11px] text-(--text-muted)">
                    {c.request === "outgoing" && !last
                      ? "Request sent"
                      : last
                        ? `${last.fromUserId === meId ? "You: " : ""}${last.text || "Sent an image"}`
                        : "No messages yet"}
                  </span>
                </span>
                {c.unread > 0 && <span className={`${COUNT_BADGE} shrink-0 group-hover:hidden`}>{c.unread}</span>}
              </button>
              <button
                onClick={() => close(c.id, c.kind === "group")}
                aria-label={c.kind === "group" ? "Leave group" : "Close DM"}
                title={c.kind === "group" ? "Leave group" : "Close DM"}
                className="absolute right-1 top-1/2 hidden h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-(--text-muted) transition-colors hover:bg-(--bg-4) hover:text-rose-400 group-hover:flex touch:flex"
              >
                <X size={14} />
              </button>
            </div>
          );
        })
      )}

      <NewDmModal
        open={newOpen}
        friends={friends}
        canStart={canStart}
        onClose={() => setNewOpen(false)}
        onDone={(conv) => {
          setNewOpen(false);
          onSelect(conv.id);
        }}
      />
    </div>
  );
}
