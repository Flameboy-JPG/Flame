import { Dock, SiteFrame } from "cherri-v3";
import { Check, Gamepad2, MessageCircle, Music, Pencil, Plus, Sparkles, X } from "lucide-react";

const noop = () => {};
const center = { display: "flex", alignItems: "center", justifyContent: "center", height: 160 };

const shortcuts = [
  { key: "games", label: "Games", icon: <Gamepad2 size={20} />, onClick: noop },
  { key: "ai", label: "AI", icon: <Sparkles size={20} />, onClick: noop },
  { key: "music", label: "Music", icon: <Music size={20} />, onClick: noop },
  { key: "chat", label: "Chat", icon: <MessageCircle size={20} />, onClick: noop },
];

export const Shortcuts = () => (
  <SiteFrame site="fern" style={center}>
    <Dock
      items={[
        ...shortcuts,
        { key: "end", separator: true },
        { key: "edit", label: "Edit shortcuts", icon: <Pencil size={18} />, onClick: noop },
      ]}
    />
  </SiteFrame>
);

// What the new tab draws while its shortcuts are being edited: a remove badge
// on each one through `extra`, then Add and Done.
export const Editing = () => (
  <SiteFrame site="fern" style={center}>
    <Dock
      items={[
        ...shortcuts.map((s) => ({
          ...s,
          extra: (
            <button
              type="button"
              aria-label={`Remove ${s.label}`}
              title={`Remove ${s.label}`}
              className="absolute -right-1 -top-1 flex size-5 items-center justify-center rounded-full bg-(--bg-4) text-(--text) transition-colors hover:bg-rose-500 hover:text-white"
            >
              <X size={12} />
            </button>
          ),
        })),
        { key: "end", separator: true },
        { key: "add", label: "Add shortcut", icon: <Plus size={20} />, onClick: noop },
        { key: "done", label: "Done", icon: <Check size={20} />, onClick: noop },
      ]}
    />
  </SiteFrame>
);

export const OnCherri = () => (
  <SiteFrame site="cherri" style={center}>
    <Dock
      items={[
        ...shortcuts,
        { key: "end", separator: true },
        { key: "edit", label: "Edit shortcuts", icon: <Pencil size={18} />, onClick: noop },
      ]}
    />
  </SiteFrame>
);
