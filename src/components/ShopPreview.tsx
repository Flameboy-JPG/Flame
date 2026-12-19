import { useEffect, useRef, useState } from "react";
import { Crown } from "lucide-react";
import { usernameStyleCss, type UsernameStylePayload } from "../lib/equipped";
import type { ShopItem } from "../lib/shop";
import { effectSources, type ImageSource, type ShopImagePayload } from "../lib/shopAsset";
import { safeAvatarUrl } from "../lib/artwork";
import { NameTagPill, loadFont, useUsernameStyle } from "./NameTag";
import DecoratedAvatar from "./DecoratedAvatar";

// Out of the Shop page, so the Profile page's Wearing section shows what you
// own with the very same drawings instead of a second set that could drift.

/** Who the previews are drawn on; null when signed out. */
export type ShopMe = { username: string; display: string; pfp: string } | null;

// A tag reads best where it's worn: after your own name, the way a chat
// message header shows it.
function TagPreview({ me, text, color }: { me: ShopMe; text: string; color?: string }) {
  const nameStyle = useUsernameStyle(me?.username);
  return (
    <span className="flex max-w-full items-center gap-2 px-3">
      <DecoratedAvatar
        src={me?.pfp ?? ""}
        size={28}
        username={me?.username}
        animateOnHover
      />
      <span className="truncate text-sm font-semibold text-(--bright-text)" style={nameStyle}>
        {me ? me.display || me.username : "You"}
      </span>
      <NameTagPill text={text} color={color} />
    </span>
  );
}

// Each item drawn the way it will look on you, with the same components chat
// and the profile card use. A stand-in pfp here is how the previews drifted
// from the real thing before.
export default function ShopPreview({ item, me }: { item: ShopItem; me: ShopMe }) {
  if (item.kind === "avatar_decoration") {
    return (
      <DecoratedAvatar
        src={me?.pfp ?? ""}
        size={60}
        // Stills until hovered: the shop lists every decoration at once, and
        // animated they are ~26 MB of APNG.
        animateOnHover
        previewDecoration={item.payload as ShopImagePayload}
      />
    );
  }
  if (item.kind === "username_color") {
    const p = item.payload as UsernameStylePayload;
    if (p.font) loadFont(p.font);
    return (
      // Accent is the stand-in for an item that sets no colour of its own.
      <span
        className="text-lg font-semibold"
        style={{ color: "var(--accent)", ...usernameStyleCss(p) }}
      >
        display
      </span>
    );
  }
  if (item.kind === "name_tag") {
    const { text, color } = item.payload as { text?: string; color?: string };
    return <TagPreview me={me} text={text || "TAG"} color={color} />;
  }
  if (item.kind === "profile_effect") {
    const payload = item.payload as ShopImagePayload;
    // Mini profile card mockup with the effect layered on top, mirroring
    // how it renders on the real popover.
    const source = effectSources(payload)[0];
    if (source) {
      return (
        <ProfileEffectThumb
          key={source.anim}
          source={source}
          label={item.name}
          me={me}
        />
      );
    }
    const style = payload.style ?? "aurora";
    return (
      <div
        className="h-16 w-24 rounded-lg"
        style={{
          background:
            style === "aurora"
              ? "linear-gradient(120deg, #ff79c6, #8be9fd, #50fa7b)"
              : "repeating-linear-gradient(90deg, #444 0 1px, transparent 1px 12px), repeating-linear-gradient(0deg, #444 0 1px, transparent 1px 12px)",
        }}
      />
    );
  }
  if (item.kind === "plus_pass") {
    return <Crown size={30} className="text-(--accent)" />;
  }
  return null;
}

// Each effect is 1-6 MB of APNG, so the grid draws a still and only requests
// the animation once the thumbnail is hovered or focused. The stills are cut to
// exactly what this 144x80 box shows of the art (scripts/build-deco-posters.ts),
// so resizing the box means rebuilding them.
const HOVER_INTENT_MS = 150;

function ProfileEffectThumb({
  source,
  label,
  me,
}: {
  source: ImageSource;
  label: string;
  me: ShopMe;
}) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [stillMissing, setStillMissing] = useState(!source.still);
  const [animMissing, setAnimMissing] = useState(false);
  const intent = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(intent.current), []);

  // No still on disk (an effect added without `bun run posters`): animate from
  // the start, which is how the shop behaved before stills existed.
  const playing = (hover || focus || stillMissing) && !animMissing;
  // The animation unmounts when it stops, so the next hover has to show the
  // still again until it has reloaded.
  if (!playing && loaded) setLoaded(false);

  return (
    <div
      role="img"
      aria-label={`${label} preview`}
      tabIndex={stillMissing ? undefined : 0}
      // A mouse sweeping across the grid would otherwise start a multi-megabyte
      // download for every tile it crosses.
      onMouseEnter={() => {
        intent.current = window.setTimeout(() => setHover(true), HOVER_INTENT_MS);
      }}
      onMouseLeave={() => {
        window.clearTimeout(intent.current);
        setHover(false);
      }}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      className="relative h-20 w-36 max-w-full overflow-hidden rounded-lg border border-(--border-4) bg-(--bg-3)"
    >
      <div className="absolute inset-x-0 top-0 h-7 bg-(--bg-2)" />
      <img
        src={safeAvatarUrl(me?.pfp)}
        alt=""
        draggable={false}
        className="absolute left-2 top-3 h-8 w-8 rounded-full border-2 border-(--bg-3) object-cover"
      />
      <span className="absolute left-2 top-12 max-w-[7.5rem] truncate text-[10px] font-semibold text-(--bright-text)">
        {me ? me.display || me.username : "You"}
      </span>
      {/* Effects are transparent overlays, so a still left under the playing
          animation would show through as a second, frozen copy of it. */}
      {!stillMissing && !(playing && loaded) && (
        <img
          src={source.still ?? ""}
          alt=""
          draggable={false}
          loading="lazy"
          decoding="async"
          className="absolute inset-0 h-full w-full object-cover object-top"
          onError={() => setStillMissing(true)}
        />
      )}
      {playing && (
        <img
          src={source.anim}
          alt=""
          draggable={false}
          loading="lazy"
          decoding="async"
          className="absolute inset-0 h-full w-full object-cover object-top"
          onLoad={() => setLoaded(true)}
          onError={() => setAnimMissing(true)}
        />
      )}
    </div>
  );
}
