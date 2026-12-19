import { Users } from "lucide-react";
import { mediaUrl } from "../../lib/assetUrl";
import StillImg from "../StillImg";
import { type DmConversation, type DmMember } from "../../lib/dms";

export function MemberPfp({ m, size = 32, className = "" }: { m: DmMember; size?: number; className?: string }) {
  return m.avatarUrl ? (
    <StillImg
      src={mediaUrl(m.avatarUrl)}
      alt=""
      loading="lazy"
      decoding="async"
      style={{ width: size, height: size }}
      className={`shrink-0 rounded-full object-cover ${className}`}
    />
  ) : (
    <span
      style={{ width: size, height: size }}
      className={`shrink-0 rounded-full bg-(--bg-3) ${className}`}
    />
  );
}

/** A 1:1 shows the other person with their presence dot; a group a people icon. */
export default function DmAvatar({
  conv,
  meId,
  online,
  size = 32,
}: {
  conv: DmConversation;
  meId: string | undefined;
  online?: Set<string>;
  size?: number;
}) {
  if (conv.kind === "group") {
    return (
      <span
        style={{ width: size, height: size }}
        className="flex shrink-0 items-center justify-center rounded-full bg-(--bg-3) text-(--text-muted)"
      >
        <Users size={size > 28 ? 16 : 14} />
      </span>
    );
  }
  const other = conv.members.find((m) => m.id !== meId) ?? conv.members[0];
  return (
    <span className="relative shrink-0" style={{ width: size, height: size }}>
      {other && <MemberPfp m={other} size={size} />}
      {other && online?.has(other.id) && (
        <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-(--bg-1) bg-emerald-500" />
      )}
    </span>
  );
}
