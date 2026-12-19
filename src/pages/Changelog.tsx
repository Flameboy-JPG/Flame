import { Plus, Wrench, Minus } from "lucide-react";

// Fern's history starts at its own second version. Cherri's entries are not
// Fern's to show, and behind the build-time global each site's bundle carries
// only its own list.
const FERN_LOG: Entry[] = [
  {
    version: "v2.1",
    date: "November 2026",
    description: "Playables: games to play with friends in the room, or anyone in chat.",
    added: [
      "Playables, a new page with 11 games: Rent Day, Last Card, Liar's Dice, Word Spy, Chess, Connect 4, Reversi, Checkers, Sea Battle, Minesweeper and Daily Word",
      "Share a code so friends in the room can join from any device, no account needed",
      "Send your game to a chat channel from its lobby: it shows up as a Join button that opens the game in a new tab",
      "Rent Day: buy cities around the world, grab the Vacation pot, and pick a 10, 20 or 30 minute game",
      "Hosts choose the time per turn when they create a game",
      "Public matches anyone in chat can join or watch, with a thread in #playables to talk in",
      "Play Rent Day, Last Card or Liar's Dice for coins if you like: everyone puts in the same amount and the winner takes the pot, less 10%",
      "Ratings for duels, weekly leaderboards for Minesweeper and Daily Word, and coin prizes on Minesweeper's",
      "25 coins for your first solo finish each day",
    ],
    removed: [],
    fixed: [],
  },
  {
    version: "v2.0",
    date: "October 2026",
    description:
      "Fern, rebuilt from the ground up. Real tabs, a music player, chat, games and a marketplace in one place, with one account for all of it.",
    added: [
      "Tabs in a sidebar you can resize or fold away, with split view and a right-click menu",
      "Music: search, albums, playlists, a queue, lyrics and listening parties",
      "A now-playing pill in the top bar that follows the player or any tab's audio, with lyrics a click away",
      "Chat with channels, voice rooms, direct messages and friends",
      "Games with emulators, your own ROMs, favourites and recents",
      "The Marketplace: coins, name styles, decorations and Fern+",
      "Chrome extensions, from the store or a file",
      "Twelve accents that tint the whole theme, plus wallpapers and glass",
      "Settings as a page of its own, with search",
      "Cloud saves, so your settings and game data follow your account",
    ],
    removed: ["The mode picker, quick-app tiles and the old theme presets"],
    fixed: ["Nothing"],
  },
];

const CHERRI_LOG = [
  {
    version: "v3.15.0",
    date: "December 16, 2026",
    description: "Performance mode and calmer chats, for slower devices.",
    added: [
      "Performance mode in Settings under Appearance. It turns off blurs, glass, snow and most movement, and checks for updates less often, so Cherri runs smoother on a Chromebook or an older laptop. Auto switches it on by itself when your device looks slow, and you can set it to On or Off yourself",
      "GIFs, animated emoji and animated profile pictures in chats and lists now hold still until you hover over them, so a busy chat stays smooth",
      "A second browsing engine, STomp, in Settings under Proxy. If a site won't work, switch the Engine to STomp and open it again. Nothing changes unless you pick it, and if it can't start, your tab opens on the normal engine instead",
    ],
    removed: [],
    fixed: [
      "When a site or the browser itself can't load, you now get a plain reason and a short code (like CH-RL02) instead of a blank page, with a button to copy the details",
      "The browser now asks for a fresh pass when the connection to the site refuses an old one, instead of staying stuck until you reload",
    ],
  },
  {
    version: "v3.14.2",
    date: "November 4, 2026",
    description: "Profile effects that keep playing.",
    added: [],
    removed: [],
    fixed: [
      "The winter profile effects (Northern Lights, Starwaves, Sliding Penguins, Blue Moon, Snow Angel and Snowman) and Fall Foliage no longer stop after one play: they loop like the rest",
    ],
  },
  {
    version: "v3.14.1",
    date: "November 2, 2026",
    description: "Bigger casino wins.",
    added: [
      "Casino wins are no longer stuck at 50,000 coins. Wins over 10x keep 85% of the part above 10x and 70% of the part above 100x, and every multiplier on a game card shows what it really pays",
    ],
    removed: [],
    fixed: ["The cash-out button in crash now shows the coins you will actually get"],
  },
  {
    version: "v3.14.0",
    date: "November 1, 2026",
    description: "Playables: games to play with friends in the room, or anyone in chat.",
    added: [
      "Playables, a new page with 11 games: Rent Day, Last Card, Liar's Dice, Word Spy, Chess, Connect 4, Reversi, Checkers, Sea Battle, Minesweeper and Daily Word",
      "Share a code so friends in the room can join from any device, no account needed",
      "Send your game to a chat channel from its lobby: it shows up as a Join button that opens the game in a new tab",
      "Rent Day: buy cities around the world, grab the Vacation pot, and pick a 10, 20 or 30 minute game",
      "Hosts choose the time per turn when they create a game",
      "Public matches anyone in chat can join or watch, with a thread in #playables to talk in",
      "Play Rent Day, Last Card or Liar's Dice for coins if you like: everyone puts in the same amount and the winner takes the pot, less 10%",
      "Ratings for duels, weekly leaderboards for Minesweeper and Daily Word, and coin prizes on Minesweeper's",
      "25 coins for your first solo finish each day",
    ],
    removed: [],
    fixed: [],
  },
  {
    version: "v3.13.0",
    date: "November 1, 2026",
    description: "Winter is here: snow, festive themes and decorations, a minesweeper race and leaderboards.",
    added: [
      "Minesweeper race in #casino: type /ms and race someone on the same board, first to clear it wins the coins",
      "Two new casino games: hi-lo (/hilo) and keno (/keno)",
      "Type /stats in #casino to see your games, wins and biggest win",
      "Leaderboards: see who has the most coins, wins and achievements, all time or this week",
      "Two winter emoji packs: the dominum cat in a Santa hat, a scarf, earmuffs and more (:w_), and a snow pack with snowflakes, spinning foxes and more (:s_)",
      "Christmas, Mistletoe, Candy Cane, Winter and Frost themes",
      "Falling snow you can turn on in Settings, Appearance, and choose how much falls, how big and fast it is, and which way the wind blows",
      "Save your look as a preset and switch between presets in one click",
      "Share a look with a code, or paste someone else's code to try it",
      "The Winter 2026 collection in the shop, until February 28: avatar decorations, profile effects and new tags like JOLLY, NAUGHTY, NICE and GRINCH",
    ],
    removed: [],
    fixed: [],
  },
  {
    version: "v3.12.0",
    date: "October 31, 2026",
    description: "A casino channel where you can play games for coins.",
    added: [
      "A new #casino channel: type a command and CherriBot deals you a game right in the chat",
      "Solo games: blackjack, mines, crash, dice, limbo, plinko and roulette (type / in #casino to see them)",
      "Play someone else for coins at Connect 4, tic-tac-toe, rock paper scissors or a coin flip, or leave the challenge open for anyone",
      "Type /bal in #casino to see how many coins you have",
      "Type /casino, or press the ? at the top of #casino, to see every game and how to play it",
    ],
    removed: [],
    fixed: [],
  },
  {
    version: "v3.11.0",
    date: "October 17, 2026",
    description: "Arrange the new tab widgets the way you like.",
    added: [
      "Drag the new tab widgets by their grip to put them in any order",
      "Drag a widget's corner to make it wider or taller",
    ],
    removed: [],
    fixed: [],
  },
  {
    version: "v3.10.0",
    date: "October 17, 2026",
    description: "Press Ctrl+K to get anywhere fast, and music keeps going when your queue ends.",
    added: [
      "Press Ctrl+K to jump to any tab, page, bookmark or action, or to open an address",
      "Save your open tabs as a workspace and open them all again later from Ctrl+K",
      "A clock on the new tab page, plus a to-do list and notes you can turn on in Settings, New tab",
      "Radio: when your music queue runs out, similar songs keep playing (Settings, Music)",
    ],
    removed: [],
    fixed: [
      "Closing a tab no longer makes the other tabs wait and then jump; they slide over straight away",
    ],
  },
  {
    version: "v3.9.0",
    date: "October 17, 2026",
    description: "Seasonal items now come and go from the shop on their own.",
    added: [
      "Seasonal items have their own spot in the shop, with a timer showing when they leave",
    ],
    removed: [],
    fixed: [
      "Items you own stay in your Wearing list after they leave the shop, so you can keep wearing them",
    ],
  },
  {
    version: "v3.8.1",
    date: "October 15, 2026",
    description: "The proxy gets back on its feet by itself after a connection drop.",
    added: [],
    removed: [],
    fixed: [
      "Going to a new website or opening a new tab no longer stops the proxy until you reload",
    ],
  },
  {
    version: "v3.8.0",
    date: "October 14, 2026",
    description:
      "Games has a new library that we look after ourselves, and the 6,000 old legacy games are gone from it.",
    added: [
      "A new games library is the first thing you see on the Games page",
      "Display legacy games in Settings brings the old game lists back if you miss them",
    ],
    removed: [
      "The 6,000 old legacy games are no longer shown on the Games page",
      "Cloud games",
    ],
    fixed: [],
  },
  {
    version: "v3.7.0",
    date: "October 12, 2026",
    description:
      "Cherri works on phones now, and your profile is much easier to edit.",
    added: [
      "Phone layout: a bottom bar for pages and a browser bar that fits a small screen",
      "Chat, music, games, the shop and settings all fit on a phone and work by touch",
      "Edit how you look right beside a live preview of your profile card",
      "An Edit profile button on your own public page and profile card",
      "Add a friend or block someone straight from their public profile",
      "An Owned filter in the shop, and an item is equipped as soon as you buy it",
      "Your profile shows how close you are to becoming a trusted member",
      "Trusted members get a checkmark beside their name in chat",
      "Settings now has Chat and Music sections for muted channels and your music source",
      "Settings tells you whether your cloud save went through, and when",
      "The loading screen shows a spinner and what it is loading",
      "Warnings now stop counting against you after 15 days instead of 30",
      "A temporary ban now shows in your account standing, and counts for 30 days",
    ],
    removed: [],
    fixed: [
      "Hovering an avatar decoration no longer shows it twice",
      "The new tab button no longer has a dark box behind it in glass mode",
      "Escape now closes dialogs, the profile card and the image viewer",
      "Clicking a suggestion under the address bar now opens it",
      "Chat catches up on everything you missed after a long disconnect",
      "Typing indicators show up reliably again",
      "A cherri:// link offered anywhere in the app now opens the right page",
      "Renaming yourself asks you to confirm, and a password change tells you it worked",
      "A changed username is saved in lowercase, the same as a new one",
    ],
  },
  {
    version: "v3.6.0",
    date: "October 7, 2026",
    description:
      "A bigger games library, trusted members, and safer account deletion.",
    added: [
      "A new, much bigger games library is now the default",
      "Trusted members can post images in more channels",
      "A pronouns field on your profile",
      "Day dividers between messages, so you can tell when a conversation happened",
      "Replies to your messages are highlighted",
      "Cancel a friend request you sent",
      "When a channel does not allow images, chat points you to one that does",
      "Deleting your account now waits 7 days, so you can change your mind",
      "Fall and Witching Hour decorations and Halloween name tags in the shop",
      "/check answers privately when the channel does not allow that link",
    ],
    removed: ["The Movies page"],
    fixed: [
      "A cherri:// page keeps working in a tab after that tab has visited a website",
      "Text on profile cards with a gradient is readable on any colour",
      "Music picks the right version of a song much more often",
      "Opening Cherri in a blank tab now lands on the app",
    ],
  },
  {
    version: "v3.5.0",
    date: "September 29, 2026",
    description:
      "A big chat update, album and artist pages in music, and a Fall theme.",
    added: [
      "Right-click a message, a channel or a category for quick actions",
      "Message search has filters, like who sent it and which channel it is in",
      "Hover a reaction to see who reacted",
      "Favorite GIFs: save the ones you use most",
      "Chat reopens the last channel you were in",
      "Start typing anywhere in chat and it goes into the message box",
      "Members who are away show an amber dot",
      "Screen shares can be collapsed and have their own volume slider",
      "Right-click someone in voice to change how loud they are for you",
      "Album and artist pages in music, opened from any track",
      "Browse new albums and editor-picked playlists in music",
      "Try a shop item on your own avatar and name before you buy it",
      "An account standing page that shows your warnings and any limits on your account",
      "You can appeal a warning that CherriBot gave you",
      "CherriBot warns you before it times you out for spam",
      "Fall theme",
    ],
    removed: [],
    fixed: [
      "Display names show on every message, not just the newest ones",
      "Voice chat and screen sharing are much more reliable",
      "Your settings carry over when the site updates",
      "Buttons are readable on the Mono theme",
      "Pasting an image attaches it to your message without sending it right away",
      "Music search stays fast and shows each song once",
    ],
  },
  {
    version: "v3.4.0",
    date: "September 23, 2026",
    description:
      "Paste images into chat, free AI models, and more ways to style your name.",
    added: [
      "Paste an image from your clipboard to upload it in chat",
      "Every AI model is free to use",
      "More fonts to pick from in Settings",
      "Wear two name tags at once",
      "Get a browser notification when someone mentions you",
      "A Proxy Games setting, for when games are blocked on your network",
      "Custom name styles show up in the member list and update right away",
    ],
    removed: [],
    fixed: [
      "Custom name fonts are the same size as everyone else's",
      "Cherri keeps working after an update without needing a second reload",
      "After a ban, chat shows how long it lasts and why",
    ],
  },
  {
    version: "v3.3.0",
    date: "September 9, 2026",
    description:
      "Every Cherri+ perk is now free, and chat got pickers, mentions and search.",
    added: [
      "Every Cherri+ perk is free for everyone",
      "Emoji and GIF pickers in chat",
      "Mention someone with @, search messages, and jump to the first unread one",
      "A fullscreen music player, and repeat for a single song",
      "The font picker is back in Settings",
    ],
    removed: [],
    fixed: [
      "The avatar in chat no longer covers the message beside it",
      "The AI assistant shows formatted answers properly",
      "Music keyboard shortcuts no longer fire while you are typing",
      "Glass mode now blurs what is behind it",
    ],
  },
  {
    version: "v3.2.3",
    date: "August 18, 2026",
    description: "A stability update.",
    added: [],
    removed: [],
    fixed: [
      "Cherri no longer gets slower the longer it has been running",
      "Capital letters in your username no longer matter when you sign in",
      "Searching the members list works again",
      "Creating an account no longer hangs while it waits for verification",
    ],
  },
  {
    version: "v3.2.2",
    date: "August 9, 2026",
    description:
      "A safety update. Message requests actually hold strangers back now, reports keep their evidence, and there's a Legal section in Settings.",
    added: [
      "Message requests are now enforced: someone you haven't accepted can send a few text messages and nothing else — no images, GIFs, party invites, or bot commands until you accept",
      "Declining a request blocks that person from messaging you again for 3 days",
      "Reporting now asks what's wrong, and child safety reports go to the top of the moderator queue",
      "Safety notices in DMs: if a conversation starts matching known manipulation tactics, you get a heads-up with block and report right there",
      "Legal section in Settings with our Privacy Policy and Terms of Service",
      "New name tag in the shop: NAME",
      "The build version now shows on the home screen and in Settings, so bug reports can point at an exact build",
      "Gift coins to another user from the shop — direct transfer, no fee",
      "Gift shop items to another user (including items you already own). Gifter pays a 10% surcharge on cosmetics and 20% on Cherri+ passes",
      "Adwaita Sans is now the default UI font",
      "Chatrooms now default to Lucide + Fern + Cherri — the shared room across all three — for new visitors",
      "/check switched to a new link-checking backend with an expanded vendor list (aristotle, blocksi_ai, deledao, lanschool, linewize, paloalto, qustodio, senso, sophos, and more)",
      "Hard block on sexual roleplay and hookup solicitation in chatrooms and DMs — messages that read as ERP/e-sex are refused at send. Two-tier: a regex catches the obvious cases, and an AI classifier reviews borderline messages before they land",
    ],
    removed: [],
    fixed: [
      "Reports now keep a copy of the reported message and its surrounding conversation, so deleting messages after the fact no longer wipes the evidence",
      "Banned IPs and devices can no longer just make a new account",
      "Display names are capped at 32 characters and can't contain hidden characters that broke chat layout",
      "Password reset emails pointed at the wrong domain if the site URL wasn't configured",
      "Chatroom network selection (Cherri / Lucide+Fern+Cherri / Vortex) is validated against the current option list, so a stale saved value can't strand you on a broken tab",
      "Fixed a server memory leak in music playback: failed upstream requests and abandoned streams (skipping or seeking) no longer hold onto memory",
      "Avatar and banner uploads are now checked against a decode-size limit before processing. Very large or very long animations are refused instead of taking the server down with them",
      "Fixed the big one: every activity badge was making its own request, so a busy channel fired hundreds per second and the server spent all its time answering itself. They're batched now — hundreds of badges cost one request",
    ],
  },
  {
    version: "v3.2.1",
    date: "August 8, 2026",
    description:
      "Say hello to Cherribot, plus a few new name tags in the shop.",
    added: [
      "Cherribot: /flip, /roll, and /8ball are now answered by the bot instead of posting under your name",
      "New name tags in the shop: FEMBOY, AURA, MOMMY, LARP, and JEW",
    ],
    removed: [],
    fixed: [],
  },
  {
    version: "v3.2.0",
    date: "August 8, 2026",
    description:
      "A proper Friends tab, user blocking, free screen sharing, and a batch of chat fixes.",
    added: [
      "Friends tab in chat: your friends, incoming and outgoing requests, and blocked users all in one place",
      "Block users from their profile or your friends list — blocked people can't DM you, and you'll stop seeing their messages",
      "Blocked messages collapse into a \"N messages hidden — click to reveal\" notice instead of vanishing",
      "Screen sharing is now free for everyone",
      "Open in about:blank from Settings → Cloaking: reopens Cherri in a blank tab and sends the old one to your panic URL",
    ],
    removed: [],
    fixed: [
      "Chat commands like /8ball, /flip, and /roll now post their result instead of leaving the raw command as text",
      "\"Go back\" buttons no longer do nothing when you open a profile or a missing page directly",
      "Long bios now scroll instead of stretching the page",
    ],
  },
  {
    version: "v3.1.0",
    date: "August 6, 2026",
    description:
      "Achievement tracking, link checking on site, and some bug fixes related to coins!",
    added: [
      "Achievements page: everything you've unlocked, plus hints for what's left",
      "/check in chat and DMs: test whether a link is blocked by school and workplace filters, posted back as a report card",
      "A daily earnings meter showing what you've earned today and when it resets",
      "Achievements are one click from your profile",
    ],
    removed: [],
    fixed: [
      "Fixed coins and earnings",
      "The daily limit now resets at midnight",
    ],
  },
  {
    version: "v3.0.0",
    date: "August 3, 2026",
    description:
      "Welcome to Cherri v3! This is the newest generation of Cherri, built to last.",
    added: [
      "Games",
      "Movies",
      "Music",
      "Chatrooms",
      "Voice Chat",
      "AI Assistant",
      "Unblocked YouTube",
      "Cloud Gaming (Beta)",
      "Game Emulator",
      "Extensions: install Chrome-style extensions right in Cherri",
      "Public profiles you can share and view",
      "Members directory",
      "Direct Messages",
      "Friends system with requests and online presence",
      "Music Parties: listen together with your friends in sync",
      "Playlists you can build, save, and share",
      "Cherri Plus: premium tier with extra perks",
      "Custom badges you can earn and display on your profile",
      "Roles and per-channel permissions",
      "Bookmarks for the sites you visit most",
      "Split tabs: view two pages side by side",
      "Middle-click a tab to close it, or drag tabs to reorder them",
      "Right-click any tab for quick actions (duplicate, split, close others)",
      "Bio, banner, and display name on your profile",
      "Cloud save syncing across devices",
      "Tools page with password generator, hashers, encoders, and more",
      "Music keeps playing as you switch between pages",
      "Settings panel with theming and preferences",
      "A friendlier error screen when something in the app crashes",
      "Rebuilt from the ground up in React",
    ],
    removed: ["Nothing"],
    fixed: ["Nothing"],
  },
];

interface Entry {
  version: string;
  date: string;
  description: string;
  added: string[];
  removed: string[];
  fixed: string[];
}

const changelogData: Entry[] = __FERN_BRAND__ ? FERN_LOG : CHERRI_LOG;

const FILTER = (items: string[]) =>
  items.filter((s) => s.toLowerCase() !== "nothing");

function ChangeRow({
  kind,
  text,
}: {
  kind: "added" | "fixed" | "removed";
  text: string;
}) {
  const meta = {
    added: {
      icon: <Plus size={11} strokeWidth={2.5} />,
      color: "text-emerald-400",
      bg: "bg-emerald-500/10",
      label: "Added",
    },
    fixed: {
      icon: <Wrench size={11} strokeWidth={2.5} />,
      color: "text-amber-400",
      bg: "bg-amber-500/10",
      label: "Fixed",
    },
    removed: {
      icon: <Minus size={11} strokeWidth={2.5} />,
      color: "text-rose-400",
      bg: "bg-rose-500/10",
      label: "Removed",
    },
  }[kind];

  return (
    <li className="flex items-start gap-3 text-sm">
      <span
        className={`shrink-0 w-5 h-5 rounded-xl flex items-center justify-center mt-0.5 ${meta.bg} ${meta.color}`}
      >
        {meta.icon}
      </span>
      <span className="text-(--text) leading-relaxed">{text}</span>
    </li>
  );
}

function ChangelogEntry({
  entry,
  isLatest,
  isLast,
}: {
  entry: Entry;
  isLatest: boolean;
  isLast: boolean;
}) {
  const items: { kind: "added" | "fixed" | "removed"; text: string }[] = [
    ...FILTER(entry.added).map((text) => ({ kind: "added" as const, text })),
    ...FILTER(entry.fixed).map((text) => ({ kind: "fixed" as const, text })),
    ...FILTER(entry.removed).map((text) => ({
      kind: "removed" as const,
      text,
    })),
  ];

  return (
    <article className="relative grid grid-cols-[20px_1fr] gap-x-5">
      <div className="relative flex flex-col items-center">
        <div
          className={`w-2.5 h-2.5 rounded-xl mt-2 z-10 ${
            isLatest
              ? "bg-(--accent) ring-4 ring-(--accent)/15"
              : "bg-(--bg-3) border border-(--border-2)"
          }`}
        />
        {!isLast && <div className="w-px flex-1 bg-(--border-4) mt-1" />}
      </div>

      <div className={`pb-12 ${isLast ? "pb-0" : ""}`}>
        <div className="flex items-center gap-2 mb-1 flex-wrap">
          <h2 className="text-base font-semibold text-(--bright-text) font-mono tracking-tight">
            {entry.version}
          </h2>
          <span className="text-(--border-2)">·</span>
          <span className="text-xs text-(--text-muted)">{entry.date}</span>
        </div>

        <p className="text-sm text-(--text) leading-relaxed mb-5 max-w-prose">
          {entry.description}
        </p>

        <ul className="flex flex-col gap-2.5">
          {items.map((item, i) => (
            <ChangeRow key={i} kind={item.kind} text={item.text} />
          ))}
        </ul>
      </div>
    </article>
  );
}

export default function Changelog() {
  return (
    <div className="min-h-full bg-(--bg) text-(--bright-text)">
      <div className="max-w-2xl mx-auto px-6 pt-12 pb-20">
        <h1 className="text-4xl font-bold tracking-tight mb-10">Changelog</h1>
        <div>
          {changelogData.map((entry, i) => (
            <ChangelogEntry
              key={entry.version + i}
              entry={entry}
              isLatest={i === 0}
              isLast={i === changelogData.length - 1}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
