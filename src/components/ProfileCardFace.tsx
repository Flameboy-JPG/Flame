import Badges, { TrustedMark, type BadgeEntry } from "./Badges";
import DecoratedAvatar from "./DecoratedAvatar";
import NameTag from "./NameTag";
import { PopoverDisplayName, ProfileCardShell } from "./ProfileCard";
import { cardBannerStyle, cardSurface, parseCardGradient } from "../lib/cardSurface";
import { usernameStyleCss, type UsernameStylePayload } from "../lib/equipped";

export interface CardFaceProfile {
  username: string;
  display?: string | null;
  pfp?: string | null;
  banner?: string | null;
  bio?: string | null;
  pronouns?: string | null;
  badges?: BadgeEntry[] | null;
  cardGradient?: string | null;
}

// The chat profile card for pages outside chat: the same shell (gradient,
// profile effect), decorated avatar, styled name, tags and badges, without the
// rows only chat can fill (roles, friend and staff actions). The Profile page
// had no picture of the finished card at all, and the public profile drew a
// plain image and name where chat showed everything the person was wearing.
export default function ProfileCardFace({
  profile,
  nameStyle,
}: {
  profile: CardFaceProfile;
  /** A username style that is not saved yet. The saved one is read from the
   * equipped store, which every open chat row also reads, so a draft cannot
   * be put there. */
  nameStyle?: UsernameStylePayload | null;
}) {
  const grad = !!parseCardGradient(profile.cardGradient);
  const display = profile.display || profile.username;
  return (
    // The chat popover's width and lift, plus the max-width it leaves unset:
    // that is what lets the card give on a narrow screen instead of pushing
    // the page sideways.
    <ProfileCardShell profile={profile} className="w-96 max-w-full shrink-0 shadow-2xl">
      <div
        className={`h-28 w-full ${grad ? "" : "bg-(--bg-3)"}`}
        style={cardBannerStyle(profile)}
      />
      <div className="px-5 pb-5">
        <div className="-mt-10">
          <DecoratedAvatar
            src={profile.pfp ?? ""}
            size={80}
            username={profile.username}
            className={`ring-4 shadow-lg ${grad ? "ring-white/15" : "ring-(--bg-1)"}`}
          />
        </div>
        <div className="mt-3 flex items-center gap-2 flex-wrap">
          <PopoverDisplayName
            username={profile.username}
            display={display}
            style={nameStyle ? usernameStyleCss(nameStyle) : undefined}
          />
          <TrustedMark roles={profile.badges} size={20} className="-ml-1" />
          <NameTag username={profile.username} />
          <Badges roles={profile.badges ?? []} showLabel />
        </div>
        <div className="text-xs text-(--text-muted) mt-0.5 font-mono">
          @{profile.username}
          {profile.pronouns && <span className="font-sans"> · {profile.pronouns}</span>}
        </div>
        {profile.bio && (
          <p
            className={`mt-4 max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-xl ${cardSurface(grad)} p-3 text-sm leading-relaxed text-(--text)`}
          >
            {profile.bio}
          </p>
        )}
      </div>
    </ProfileCardShell>
  );
}
