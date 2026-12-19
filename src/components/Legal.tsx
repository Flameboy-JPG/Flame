/**
 * Privacy Policy and Terms of Service, rendered in Settings → Legal and opened
 * from the agreement line on the sign-up form.
 *
 * These are drafts written against what the code actually does — the data in
 * the privacy policy was taken from the schema and the outbound calls in
 * server/, not from a template. They still need review by an actual lawyer
 * before you rely on them — that caveat lives here, in a comment, and NOT in
 * the rendered page: a contract that tells its readers it wasn't reviewed by a
 * lawyer invites them to challenge it.
 *
 * When you change what Cherri collects or who it sends data to, change this
 * file in the same commit and bump PRIVACY_UPDATED. TERMS_UPDATED moves only
 * when the text of the Terms changes: it dates the arbitration agreement and
 * waivers people accept, so a privacy edit must not move it. Moving it also asks
 * every account to agree again: TERMS_VERSION in server/lib/auth.ts has to match,
 * and a test holds the two together. Neither date comes from the build. Some
 * lines depend on prod's .env rather than the code (which AI keys are set,
 * PROXYCHECK_KEY); the constants below say which.
 */
import { Children, cloneElement, isValidElement, useState } from "react";
import { FERN_BRAND, NAME } from "../lib/brand";
import ElasticSlider from "./ElasticSlider";

// Both documents are written once, naming Cherri, and Fern swaps the name in
// the finished tree. Writing {NAME} into the copy split every sentence into
// several text nodes, and a browser shapes text one node at a time, so
// Cherri's own rendering moved by a few pixels.
function rebrand(node: React.ReactNode): React.ReactNode {
  if (typeof node === "string") return node.replace(/\bCherri\b/g, NAME);
  if (!isValidElement<{ children?: React.ReactNode }>(node)) return node;
  const children = Children.toArray(node.props.children).map(rebrand);
  return children.length ? cloneElement(node, undefined, ...children) : node;
}

const branded = (doc: React.ReactElement): React.ReactNode =>
  FERN_BRAND ? rebrand(doc) : doc;

export const PRIVACY_UPDATED = "27 November 2026";
export const TERMS_UPDATED = "2 November 2026";

// The bare global, so each site's bundle carries only its own text.
const FERN_SITE = typeof __FERN_BRAND__ !== "undefined" && __FERN_BRAND__;
const CONTACT_EMAIL = FERN_SITE ? "admin@fern.best" : "support@cherrion.top";
/**
 * The servers are the operators' own hardware, so no hosting company holds the
 * data. If that ever changes, the new host has access to everything Cherri
 * stores and goes in the processor list, not a footnote. Deliberately says "the
 * United States" rather than naming a city — the machines can move, and only
 * the country matters legally.
 *
 * IF A SERVER HOLDING USER DATA EVER SITS OUTSIDE THE US, change this and add a
 * transfer mechanism to the EU/UK section — "we rely on Standard Contractual
 * Clauses" means nothing unless they're actually signed.
 */
const HOSTING_LOCATION = "the United States";
/** The provider chain in server/types/ai.ts, as prod's .env sets it: the
 * Cloudflare AI Gateway first, Freeway when it fails. api.navy sits between
 * them only when NAVY_API_KEY is set, which prod does not do; set it and Navy
 * goes in this line and the sharing list. Named, because "a third-party AI
 * provider" is not a meaningful disclosure to someone deciding whether to type
 * something. */
const AI_PROVIDERS = "Cloudflare's AI services and, when they fail, Freeway (usefreeway.cfd)";
/** Receives IP addresses only, and only while PROXYCHECK_KEY is set. */
const IP_REPUTATION_PROVIDER = "proxycheck.io";
/** Its moderation endpoint receives chat images, profile pictures, banners and
 * the text of messages from screened accounts (server/lib/imageModeration.ts,
 * server/lib/screening.ts). */
const MODERATION_PROVIDER = "OpenAI";
/**
 * The company is based in Delaware, so its law and courts govern. It doesn't
 * override consumer-protection law in a user's own state — that generally
 * can't be contracted away. The company's legal name isn't in the text yet;
 * when it is decided, it goes into the opening line of both documents.
 *
 * Alabama's age of majority is 19, not 18, which is why the Terms below talk
 * about "the age of majority where you live" rather than naming a number.
 */
const GOVERNING_STATE = "Delaware";

type Doc = "privacy" | "terms";

const DOCS: { id: Doc; label: string }[] = [
  { id: "privacy", label: "Privacy Policy" },
  { id: "terms", label: "Terms of Service" },
];

function H({ children }: { children: React.ReactNode }) {
  return (
    <h4 className="mt-5 mb-1.5 text-xs font-semibold text-(--bright-text)">
      {children}
    </h4>
  );
}

function P({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <p className={`mb-2 text-xs leading-relaxed text-(--text-muted) ${className}`}>
      {children}
    </p>
  );
}

function L({ children }: { children: React.ReactNode }) {
  return (
    <ul className="mb-2 flex list-disc flex-col gap-1 pl-4 text-xs leading-relaxed text-(--text-muted)">
      {children}
    </ul>
  );
}

export function PrivacyPolicy() {
  return branded(
    <div>
      <P>
        This policy explains what Cherri collects, why, and who it goes to. Cherri
        is run by a company based in Delaware, in the United States. Cherri runs
        on servers we operate ourselves, located in {HOSTING_LOCATION} — your
        information is stored and processed there wherever you use Cherri from.
        Last updated {PRIVACY_UPDATED}.
      </P>

      <H>Who can use Cherri</H>
      <P>
        Cherri is for people aged 13 and over, and we ask when you sign up. We
        don't knowingly collect information from anyone under 13. If we find out an account belongs to
        someone under 13, we delete it. If you believe a child under 13 has an
        account, email {CONTACT_EMAIL} and we'll remove it. You can play Playables with a code
        without an account, and we don't ask your age for that, but the same age limit applies.
      </P>

      <H>What we collect</H>
      <P>Account information you give us:</P>
      <L>
        <li>Username, display name, and password (stored only as a scrypt hash — we never see or store the password itself)</li>
        <li>Email address, if you choose to add one. It's used for password resets, and it's attached to any ban appeal you send</li>
        <li>Profile details you fill in: bio, profile picture, banner</li>
      </L>
      <P>Things you create while using Cherri:</P>
      <L>
        <li>Messages in channels and direct messages, including images you upload</li>
        <li>Reactions, polls, playlists, and friend and block lists</li>
        <li>Coins, achievements, purchases, and equipped cosmetics</li>
        <li>Game files you upload to the emulator</li>
        <li>While you're signed in, the songs you play, skip, like and hide, used to pick music recommendations for you. You can clear them from Music → Library → Your taste</li>
        <li>Playables games: who played, the moves, and the result, kept for 7 days after a game ends. Solo scores, ratings and win records stay until your account is deleted. Typing in a match's thread works like any other message: it is public to everyone who can read that channel, and it is deleted with the match 7 days later</li>
        <li>When a Playables game with other players starts, we compare the IP addresses of everyone seated, with or without an account, to count how many are on the same network. We save only that number, with the game, and it is deleted with the game 7 days later. We don't save the addresses for this, and other players don't see the number</li>
      </L>
      <P>Cloud saves:</P>
      <L>
        <li>While you're signed in, Cherri copies the data its pages keep in your browser to our server every few minutes, so it follows you to other devices. That includes your settings, game saves, your AI assistant conversations, and data kept by sites you open through the browsing feature. Up to 4 MB is kept per site. You can manage cloud saves on your profile</li>
      </L>
      <P>If you play Playables without an account:</P>
      <L>
        <li>We give you a generated name such as "Swift Otter", and you can't type anything. Your games and solo scores are tied to the identifier saved in your browser, the same one described below, and not to you by name. If you sign up in that browser, your last 24 hours of scores and wins move to your account</li>
        <li>If a host makes a room findable nearby, your IP address is compared with others' to decide who is on the same network. Which network the room is on is held in memory for as long as the room is open and is not saved. The list shows the game and open seats, never who is in the room</li>
      </L>
      <P>Technical information collected automatically:</P>
      <L>
        <li>Your IP address, recorded when you sign up, when you sign in, when you send a ban appeal, and when you open Cherri while signed in (at most once an hour for each network you use)</li>
        <li>Network details worked out from your IP address: the provider, the kind of network (school, business, home, hosting or VPN), and an approximate city, region, country and time zone</li>
        {/* Categories, not mechanics: where the ID is kept and which signals
            the signature reads is a guide to getting around a device ban. The
            law asks for the kinds of data collected, and that is all these name. */}
        <li>Identifiers saved in your browser, which let us recognise it when you come back, including after you sign out or switch accounts</li>
        <li>A device signature, also called a fingerprint: technical details of your browser and device, such as its type and version, screen, language, time zone and hardware. Some of these we only receive as hashes, not the raw values. It is collected when you sign up, sign in or appeal a ban, and from time to time while you're signed in</li>
        <li>A browser check, run when you open Cherri (signed in or not, about once a day), when you sign up, and before some features: your IP address and its network details, whether the browser looks automated, and which browser extensions from a list we keep are installed in it. If it asks you to solve a puzzle, the puzzle is provided by GeeTest through our own servers: GeeTest receives your browser's details to show and check it, but not your IP address</li>
        <li>How the sign-up and sign-in form is filled in: how long it takes, counts of keystrokes, pastes, focus changes and pointer moves, and whether you or a script sent it. We never record what you type</li>
        <li>A cookie and a sign-in token stored in your browser that keep you signed in. If you're signed out, an anonymous cookie counts you as a visitor</li>
        <li>Which version of the Terms of Service you agreed to, and when</li>
        <li>Your current activity — the song, game or video you're on, or the name of a site you've opened through Cherri. Your activity visibility setting decides which other users see it</li>
        <li>Error logs, which can include your IP address when a request fails</li>
      </L>
      <P>
        We use the device and network information for security and abuse
        prevention only. It keeps banned people from coming back and stops spam
        and raids. We never use it for advertising, and we never sell it. We
        also check whether a network belongs to a school, so one person's ban
        doesn't land on everyone else at that school.
      </P>
      <P>Activity records kept for staff:</P>
      <L>
        <li>A log of what each account does: when you're online and for how long, the actions you take (such as posting, editing, reacting, viewing a profile or sending a gift — the action and what it was done to, not the text of your messages), and your current activity as described above. This log is kept whatever your activity visibility setting is; that setting only controls what other users see. Senior staff can see it, and use it to investigate abuse</li>
        <li>Whose profiles you view, and when you were last online</li>
      </L>
      <P>Safety information:</P>
      <L>
        <li>A reputation check on IP addresses used on your account, to block VPNs, proxies and datacenter addresses</li>
        <li>Copies of messages attached to reports, kept so evidence survives if the sender deletes them</li>
        <li>The full text of messages the word filter blocks, censors or flags</li>
        <li>Images that fail our image check, kept out of view for moderators, and a fingerprint of each one so it can't be uploaded again</li>
        <li>When staff turn on chat logging: a copy of every message posted in channels, and of messages as they were before being edited or deleted. These copies are kept for moderators even after the message is deleted</li>
        <li>A copy of each direct message that is deleted, as it read when it was deleted. Moderators can't see these copies; they are kept in our database so a deleted conversation can still be looked into</li>
      </L>

      <H>Automated checks on messages</H>
      <P>
        Everyone's messages are checked for sexual roleplay and sexual
        solicitation. Most of this runs on our own server. When a message looks
        borderline, its text — without your username — is sent to {AI_PROVIDERS}
        to decide. A message that fails is refused. Repeated filtered words or
        spam can lead to an automatic timeout or ban.
      </P>
      <P>
        Messages from new accounts, and from accounts we're watching, get
        closer checks before anyone sees them. We watch an account when it's
        linked to a banned one, signs in from a banned device, or recently had
        a message refused. Their text may be sent to {MODERATION_PROVIDER}'s
        moderation service and to {AI_PROVIDERS}. Your username is not sent
        with it. A message that fails the check can be blocked.
      </P>
      <P>
        A disguised slur or sexual content can lead to an automatic ban. An
        automatic ban, like any ban, can cover the browser you used, and puts
        accounts linked to yours under watch. Staff can review and lift
        automatic bans, and you can appeal one in the app.
      </P>
      <P>
        When someone reports a message, the report, about 15 messages around
        it (with the usernames of the people who wrote them) and the reported
        account's moderation history are sent to Cloudflare's AI services to
        suggest an action to staff. Staff make the decision.
      </P>
      <P>
        Messages and images you send to the AI assistant are sent to{" "}
        {AI_PROVIDERS} in order to answer them.
      </P>

      <H>Direct messages</H>
      <P>
        Direct messages are only open to accounts that meet our trust
        requirements. Until an account meets them, it can't send or receive
        direct messages. A person who isn't your friend has to send a message
        request first, and you choose whether to accept it.
      </P>
      <P>
        Every direct message is checked before it is delivered, whether it is
        text or an image. Our own filters run first, and the text and images are
        also checked by {MODERATION_PROVIDER}'s moderation service. A message that
        fails a check is not sent.
      </P>
      <P>
        A message that is flagged automatically, or reported, is shown to
        moderators together with a few surrounding messages from the same
        conversation. Managers and senior staff can read private conversations
        and group chats when that is needed for safety, and every such view is
        logged.
      </P>

      <H>Who we share information with</H>
      <P>
        We don't sell your information. We share it only with services needed to
        run Cherri:
      </P>
      <L>
        <li><strong>Cloudflare</strong> — serves and protects the site, and runs the AI requests described above</li>
        <li><strong>Freeway</strong> — answers AI requests when Cloudflare's AI services fail</li>
        <li><strong>{MODERATION_PROVIDER}</strong> — checks images you upload (in chat, in direct messages, and as a profile picture or banner) and the text of messages from new and watched accounts and of direct messages for harmful content</li>
        <li><strong>{IP_REPUTATION_PROVIDER}</strong> and <strong>ip-api.com</strong> — receive only IP addresses that visit Cherri or are used on your account, and tell us the network type and whether it is a VPN or proxy</li>
        <li><strong>Stripe</strong> — processes payments for Cherri Plus and receives your email address at checkout; we never receive your card details</li>
        <li><strong>Resend</strong> — sends account emails</li>
        <li><strong>Google Analytics</strong> — measures how the site is used, as described below</li>
        <li><strong>Adcash, AnyClip, Google (Ad Manager and AdSense) and Amazon Publisher Services</strong> — serve and bid on the ads shown on our pages, as described below</li>
        <li><strong>Google Fonts, cdnjs, unpkg and jsDelivr</strong> — deliver fonts, code libraries and emoji data to your browser</li>
        <li><strong>Google's icon service</strong> — receives the address of a site you open through Cherri, to show its icon on the tab</li>
        <li><strong>Giphy, Tidal, SoundCloud, YouTube, DuckDuckGo, EmulatorJS and similar</strong> — receive requests when you search, play or load their content. Most of these go through our server, so they see our address and your search, not you</li>
      </L>
      <P>
        Voice and video calls run on our own servers and aren't recorded.
      </P>
      <P>
        We will also hand over information where the law requires it, and we
        report child sexual abuse material to the National Center for Missing &
        Exploited Children as US law requires.
      </P>

      <H>Analytics</H>
      <P>
        Cherri uses Google Analytics to count visits and see which pages are
        used. Google's code runs on the page and receives your IP address,
        browser and device details, the pages you view, and an identifier kept
        in a cookie. Google handles that information under its own privacy
        policy. An ad or tracker blocker stops it.
      </P>

      <H>Advertising</H>
      <P>
        Cherri shows ads to keep the site free. Ads are served by Adcash, AnyClip
        (a video player in the corner of the page) and Google Ad Manager, and ad
        space is auctioned to bidders through Google AdSense and Amazon Publisher
        Services (APS).
      </P>
      <P>
        When an ad loads, these companies' code runs on the page. They receive
        your IP address, browser and device details, the page you are on, and
        identifiers kept in cookies or similar storage, and use them to choose
        which ads you see, to measure them, and to prevent fraud. They handle
        that information under their own privacy policies, not this one.
      </P>
      <P>
        You can limit personalised ads from Google at adssettings.google.com and
        from many ad companies at optout.aboutads.info. An ad blocker stops them
        altogether.
      </P>
      <P>
        No feature depends on ads being enabled. Everything Cherri offers is
        available to every account.
      </P>

      <H>The browsing and proxy features</H>
      <P>
        Cherri can load other websites for you. Those sites receive requests from
        our servers, and they set their own cookies and run their own tracking —
        this policy doesn't cover what they do. What they store in your browser
        can be included in your cloud saves. How you use these features, and
        whether you're allowed to where you use them, is your responsibility.
      </P>

      <H>How long we keep things</H>
      <L>
        <li>Account information: until your account is deleted</li>
        <li>Messages: until you or a moderator deletes them, except the copies described under Safety information</li>
        <li>Cloud saves: until you delete them or your account is deleted</li>
        <li>The staff activity log: 30 days</li>
        <li>Direct message excerpts flagged automatically or reported: 30 days</li>
        <li>Security records of sign-ups, sign-ins, blocked messages and automatic bans, including short excerpts of messages that were blocked: 180 days</li>
        <li>Network lookups for an IP address: refreshed every 7 days, and kept with the network history of the accounts that used it</li>
        <li>Profile views and last-online times: as long as the account exists</li>
        <li>Device and network history (IP addresses, device identifiers, and minimal deletion records): kept after account deletion as needed to prevent alt abuse and ban evasion</li>
        <li>Browser check records, including those of visitors who aren't signed in: kept while we need them to prevent abuse, with no fixed end date</li>
        <li>Device bans: until the ban ends. Some bans are permanent</li>
        <li>Reports, bans, ban appeals, blocked sign-ups, filtered messages, chat logs and safety records: kept as long as needed for moderation, since deleting them is how ban evasion works</li>
      </L>

      <H>Your choices</H>
      <L>
        <li>Edit or clear your profile details at any time on your profile</li>
        <li>Delete your account from your profile. You're signed out at once and the account is deleted after 7 days. During that week staff can stop the deletion</li>
        <li>Choose who sees your current activity — everyone, friends only, or nobody — on your profile</li>
        <li>Ask what we hold about you, or ask us to delete it, by emailing {CONTACT_EMAIL}</li>
      </L>
      <P>
        When an account is deleted, its messages stay in their channels but are
        shown as from a deleted user, so conversations still make sense. Some
        records — bans, reports, and safety evidence — survive account deletion.
        Without that, deleting your account would erase the record of what got
        you banned.
      </P>

      <H>If you're in the EU or UK</H>
      <P>
        We process your information because it's necessary to provide Cherri to
        you (contract), because we have a legitimate interest in keeping the
        platform safe from abuse and protecting minors, and because some of it is
        required by law. Where we rely on consent, you can withdraw it at any
        time.
      </P>
      <P>
        You have the right to access your information, correct it, delete it,
        object to or restrict how we use it, and receive a copy in a portable
        format. Email {CONTACT_EMAIL} and we'll respond within one month. You also
        have the right to complain to your national data protection authority, or
        the ICO in the UK.
      </P>
      <P>
        Cherri's servers are in {HOSTING_LOCATION}, so using Cherri means your
        information is transferred outside the EU and UK. The United States has
        no EU adequacy decision covering us, so this transfer relies on your
        consent to use the service and on the necessity of the transfer to
        provide it to you.
      </P>

      <H>If you're in California</H>
      <P>
        You can ask what personal information we've collected about you, ask us to
        delete or correct it, and not be treated differently for asking. We don't
        sell personal information for money. The ad and analytics partners named
        above may use what they collect on our pages for targeted ads, which
        California law can treat as sharing for cross-context behavioural
        advertising; the opt-outs above limit it. Requests go to{" "}
        {CONTACT_EMAIL}.
      </P>

      <H>Security</H>
      <P>
        Passwords are hashed with scrypt. Your sign-in is kept in a token in your
        browser and an HTTP-only cookie. We do our best, but no service is
        perfectly secure, and Cherri is run by a small team without a dedicated
        security staff. Please don't store anything on Cherri that would
        seriously harm you if it leaked.
      </P>
      <P>
        If a breach exposes your personal information, we'll tell affected users
        and any authority the law requires us to notify, without unreasonable
        delay once we understand what happened.
      </P>

      <H>Changes</H>
      <P>
        We'll update the date at the top when this changes. If a change
        meaningfully affects what we collect or who we send it to, we'll say so in
        the app.
      </P>

      <H>Contact</H>
      <P>Questions, requests, or complaints: {CONTACT_EMAIL}</P>

    </div>
  );
}

export function Terms() {
  return branded(
    <div>
      <P>
        These terms are the agreement between you and the company that runs
        Cherri, which is based in Delaware.
        By making an account or using the site, you accept them. Last updated{" "}
        {TERMS_UPDATED}.
      </P>
      <P>
        <strong>
          Please read "Arbitration and class action waiver" below. Unless you
          opt out, disputes with us are settled by individual arbitration, and
          you give up the right to sue in court and to a jury trial. You also
          give up the right to join a class action. These terms limit other
          rights you may have as a consumer, as far as the law allows.
        </strong>
      </P>

      <H>Who can use Cherri</H>
      <P>
        You must be at least 13. If you're under the age of majority where you
        live — 18 in most US states, 19 in Alabama and Nebraska — you should have
        a parent or guardian's permission to use Cherri, and to buy anything on
        it. A parent or guardian who gives that permission also accepts these
        terms, for themselves and for you. We can refuse or close any account.
      </P>

      <H>Your account</H>
      <L>
        <li>Keep your password to yourself; you're responsible for what happens under your account</li>
        <li>Don't make accounts to get around a ban, mute, or block</li>
        <li>Don't impersonate other people, staff, or Cherri itself</li>
        <li>Tell us at {CONTACT_EMAIL} if someone else gets into your account</li>
      </L>

      <H>Rules</H>
      <P>Don't use Cherri to:</P>
      <L>
        <li>Sexualise, groom, or prey on minors in any way. This includes sexual content involving anyone under 18, asking minors for photos, or steering minors toward private contact off Cherri. We report this to law enforcement and to NCMEC, and we ban permanently and without warning.</li>
        <li>Harass, bully, threaten, stalk, or organise pile-ons or raids against anyone</li>
        <li>Post sexual content, gore, or content that glorifies violence or self-harm</li>
        <li>Share other people's private information without their permission</li>
        <li>Break the law, or help anyone else break it</li>
        <li>Spam, scam, phish, or run bots and scrapers we haven't approved</li>
        <li>Attack, overload, or probe Cherri's infrastructure, or try to reach accounts and data that aren't yours</li>
        <li>Upload malware or anything designed to damage someone's device</li>
      </L>

      <H>Your content</H>
      <P>
        What you post stays yours. You give us permission to store, display, and
        transmit it so Cherri can work — showing your messages to the people
        you sent them to, for instance. That permission ends when you delete the
        content, except for copies kept in moderation records.
      </P>
      <P>
        You're responsible for what you post, and you confirm you have the right
        to post it.
      </P>

      <H>Moderation</H>
      <P>
        We can remove content and warn, mute, suspend, or ban accounts when we
        think these terms have been broken. For serious harm — especially anything
        involving children — we act immediately and ask questions afterwards. Most
        bans can be appealed in the app; a ban for serious harm may not be. We
        aren't obliged to review everything posted on Cherri, and we don't claim
        to catch everything.
      </P>
      <P>
        Cherri checks messages automatically, can refuse a message or ban an
        account without a person looking first, and preserves evidence attached
        to reports. These are described in the Privacy Policy.
      </P>

      {/* Copyright / DMCA section removed at the operators' request — to be
          handled later. The full text (notice elements, counter-notice, repeat
          infringer) is in git history at this point in the file; restore it
          rather than rewriting. Reinstating it only earns safe harbour
          alongside a designated-agent registration at dmca.copyright.gov. */}

      <H>Credits</H>
      <P>
        Game icons are from Twemoji, used under CC BY 4.0. Round flags are from
        circle-flags, used under the MIT License.
      </P>

      <H>Browsing and proxy features</H>
      <P>
        Cherri can load other websites. We don't control them and aren't
        responsible for what they contain. You are responsible for how you use
        these features and for following any rules that apply to you where you
        use them. That's your decision and your risk, and we offer no protection
        from the consequences.
      </P>

      <H>Coins, Plus, and purchases</H>
      <L>
        <li>Coins and cosmetics are not real money and have no cash value. They can't be exchanged, sold, or cashed out.</li>
        <li>Every Cherri Plus perk is free for everyone. Existing subscriptions are billed through Stripe and can be cancelled at any time; cancelling stops future charges but doesn't refund past ones, and it costs you no features.</li>
        <li>Purchases are generally non-refundable except where the law requires otherwise.</li>
        <li>If your account is banned for breaking these rules, you lose anything you bought, and we don't refund it.</li>
        <li>We can change prices, retire items, or shut the shop down.</li>
      </L>

      <H>Ending things</H>
      <P>
        You can delete your account at any time from your profile; it is deleted
        7 days later. We can suspend or
        close your account for breaking these terms, or if running Cherri stops
        being viable. Cherri is run by a small team — we can change or shut down any
        part of it, and we'll try to give notice when we can.
      </P>

      <H>No warranty</H>
      <P>
        <strong>
          Cherri is provided "as is" and "as available", with no guarantees. To
          the fullest extent the law allows, we disclaim all warranties, express
          or implied, including merchantability, fitness for a particular
          purpose, title, and non-infringement.
        </strong>{" "}
        We don't promise it will be available, reliable, secure, or free of bugs
        or objectionable content.
      </P>

      <H>Limits on liability</H>
      <P>
        To the fullest extent the law allows, the company that runs Cherri, and
        the people who run and moderate it, aren't liable for indirect,
        incidental, special, consequential, or punitive damages, lost profits,
        lost data, or lost content, whatever the legal theory and even if we knew
        they were possible.
      </P>
      <P>
        Our total liability for all claims about Cherri is limited to the greater
        of US$50 or what you paid us in the 12 months before the claim arose.
        Nothing here limits liability that can't legally be limited.
      </P>

      <H>Consumer rights you give up</H>
      <P>To the fullest extent the law allows, you give up:</P>
      <L>
        <li>Any right under a consumer protection law or other statute that can be given up by agreement, including any right to statutory or multiple damages</li>
        <li>Any right to cancel, withdraw from, or get a refund for a purchase once it has reached your account, including any cooling-off period</li>
        <li>Any right to have us pay your lawyer's fees</li>
        <li>Any claim you don't bring within one year of when it arose</li>
      </L>
      <P>
        Nothing in these terms takes away a right that the law where you live
        says can't be given up by agreement, or changes your rights in the
        Privacy Policy. If you live in the EU or UK, the consumer protections
        that are mandatory there still apply to you, including the right to bring
        a claim in your local courts.
      </P>

      <H>Your responsibility to us</H>
      <P>
        If someone brings a claim against us because of something you did on
        Cherri — what you posted, how you used it, or a right you broke — you
        agree to cover the resulting costs and damages, to the extent the law
        allows. This doesn't apply to claims caused by our own conduct.
      </P>

      {/* The odd-looking lines below are what keep this enforceable. The opt-out
          and the exceptions open to both sides answer an unconscionability
          challenge. Sending only the affected claim to court stops California's
          public-injunction rule (McGill v. Citibank) sinking the whole clause.
          Not applying a change to earlier disputes stops a court calling the
          promise illusory. The AAA can decline a case under a clause that isn't
          in its Consumer Clause Registry, which puts the claim back in court. */}
      <H>Arbitration and class action waiver</H>
      <P>
        These terms are governed by the laws of the State of {GOVERNING_STATE},
        United States, without regard to conflict-of-law rules. The Federal
        Arbitration Act governs this section.
      </P>
      <P>
        Before filing anything, email {CONTACT_EMAIL} and give us 30 days to sort
        it out — nearly everything is faster to fix that way. The one-year limit
        on claims pauses during those 30 days.
      </P>
      <P>
        <strong>Arbitration.</strong> Any dispute between you and us about Cherri
        or these terms, including whether it has to be arbitrated, is decided by
        binding individual arbitration and not in court. There is no judge or
        jury, and the right to appeal is limited. The American Arbitration
        Association runs it under its Consumer Arbitration Rules, and fees are
        split as those rules say. You can take part by video or phone, or in the
        county where you live.
      </P>
      <P>
        Either of us can still bring an individual claim in small claims court,
        or ask a court to stop misuse of intellectual property. Apart from small
        claims, anything that isn't arbitrated goes to the state or federal
        courts located in {GOVERNING_STATE}, and we each agree to that.
      </P>
      <P>
        <strong>
          Class action waiver. You and we can each bring claims only
          individually, never as a plaintiff or member of a class, collective,
          consolidated, or representative action. An arbitrator can't combine
          more than one person's claims, or grant relief to anyone but the person
          claiming it. In court, you and we each waive a jury trial.
        </strong>{" "}
        If this waiver can't be enforced for a particular claim or remedy, that
        claim or remedy alone goes to court, and everything else stays in
        arbitration.
      </P>
      <P>
        <strong>Opting out.</strong> You can opt out of arbitration by emailing{" "}
        {CONTACT_EMAIL} with your username and a line saying you're opting out,
        within 30 days of first accepting this version of these terms. Your
        disputes then go to the courts above. The class action waiver still
        applies, and nothing else about your account changes.
      </P>
      <P>
        If we change this section, the change doesn't apply to a dispute that
        arose before it.
      </P>

      <H>The rest</H>
      <L>
        <li>If any part of these terms is unenforceable, the rest still applies.</li>
        <li>These terms, plus the Privacy Policy, are the whole agreement between us about Cherri.</li>
        <li>If we don't enforce something straight away, we haven't given up the right to.</li>
        <li>You can't transfer your account or these terms to someone else. We may transfer them if Cherri changes hands, and we'll say so if that happens.</li>
      </L>

      <H>Changes</H>
      <P>
        We'll update the date at the top when these change. Continuing to use
        Cherri after a change means you accept it.
      </P>

      <H>Contact</H>
      <P>{CONTACT_EMAIL}</P>

    </div>
  );
}

export default function LegalSection({ initial = "privacy" }: { initial?: Doc }) {
  const [doc, setDoc] = useState<Doc>(initial);

  return (
    <div className="flex flex-col gap-3">
      {/* Fern's segmented choices are all the one slider. */}
      {typeof __FERN__ !== "undefined" && __FERN__ ? (
        <ElasticSlider options={DOCS} value={doc} onChange={setDoc} label="Document" />
      ) : (
        <div className="flex gap-1 rounded-lg bg-(--bg) p-1">
          {(
            [
              ["privacy", "Privacy Policy"],
              ["terms", "Terms of Service"],
            ] as Array<[Doc, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setDoc(id)}
              className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                doc === id
                  ? "bg-(--bg-3) text-(--bright-text)"
                  : "text-(--text-muted) hover:text-(--bright-text)"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {doc === "privacy" ? <PrivacyPolicy /> : <Terms />}
    </div>
  );
}
