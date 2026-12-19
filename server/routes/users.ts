import { FastifyInstance, FastifyReply } from "fastify";
import { db } from "../data/db";
import { profileViewLog, roles, users } from "../data/schema";
import { and, eq, sql, type SQL } from "drizzle-orm";
import {
  MODERATOR_PERMISSIONS,
  can,
  getEffectiveBadges,
  getEffectivePermissions,
  hasPlusEntitlement,
  isOwner,
} from "../lib/permissions";
import sharp from "sharp";
import { SharpBusyError, withSharpTransform } from "../lib/sharpLimiter";
import { promises as fs } from "fs";
import path from "path";
import {
  getTokenFromHeader,
  getUserFromAccessToken,
  normalizeUsername,
  hashPassword,
  revokeAllSessions,
  verifyPassword,
} from "../lib/auth";
import {
  MAX_BIO_LENGTH,
  MAX_PRONOUNS_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  USERNAME_REGEX,
} from "../config/constants";
import {
  decodeBudgetError,
  extFor,
  magicBytesOk,
  moderateUpload,
  rejectionFor,
  MAX_DECODE_PIXELS,
} from "../lib/imageModeration";
import { broadcastUserUpdate } from "../lib/userMeta";
import { sanitizeBanner, sanitizePfpUrl } from "../lib/avatar";
import { clampCrop, cropRegion } from "../lib/imageCrop";
import { LruCache, invalidateUser } from "../lib/userCache";
import { NAME_NOT_ALLOWED, nameBlocked } from "../lib/nameFilter";
import { LINKS_BLOCKED_HERE_ERROR, linkBlockedOutsideChat } from "../lib/linkAllow";
import { moderateBio } from "../lib/bioModeration";
import { PROFILE_IMAGE_LINKS_ERROR, scanImageForLinks } from "../lib/imageLinkScan";
import { cleanPronouns } from "../lib/pronouns";
import { badgeHolders, withMergedBadges, type BadgeSourceRow } from "../lib/userBrief";
import { onlineUserIds } from "../lib/realtime";
import {
  MEMBER_IDS_MAX,
  MEMBER_LIMIT_MAX,
  MEMBER_PAGE_MAX,
  MEMBER_PAGE_SIZE,
  MEMBER_QUERY_MAX,
  MEMBER_WORDS_MAX,
  matchesText,
  memberFilterKey,
  memberQueryNeeds,
  memberWhere,
  parseMemberQuery,
} from "../lib/memberQuery";

const UPLOADS_ROOT = path.join(process.cwd(), "public", "uploads");


async function deleteUploadByUrl(url: string | null | undefined) {
  if (!url || !url.startsWith("/uploads/")) return;
  // Stored URLs can carry a ?v= cache-buster; that's not part of the filename.
  const relative = url.slice("/uploads/".length).split("?")[0];
  const abs = path.join(UPLOADS_ROOT, relative);
  if (abs !== UPLOADS_ROOT && !abs.startsWith(UPLOADS_ROOT + path.sep)) return;
  try {
    await fs.unlink(abs);
  } catch {
    
  }
}

export const PFP_MAX_BYTES = 3 * 1024 * 1024;
export const BANNER_MAX_BYTES = 5 * 1024 * 1024;
export const STAFF_UPLOAD_MAX_BYTES = 8 * 1024 * 1024;

// The cap goes into req.file(), so the uploader has to be known before the
// body is read.
async function uploadCap(user: { id: string }, base: number) {
  return can(await getEffectivePermissions(user), MODERATOR_PERMISSIONS)
    ? STAFF_UPLOAD_MAX_BYTES
    : base;
}

// @fastify/multipart throws on an oversized file from toBuffer(), inside the
// handlers' try, which used to answer it as a 500 processing failure.
function tooLarge(err: unknown, maxBytes: number) {
  return (err as { code?: string })?.code === "FST_REQ_FILE_TOO_LARGE"
    ? `Image too large (max ${maxBytes / 1024 / 1024} MB)`
    : null;
}

/** Multipart fields ride alongside the file, so the crop comes off `fields`. */
function requestedCrop(data: { fields?: Record<string, { value?: unknown }> }) {
  return clampCrop({
    focusX: data.fields?.focusX?.value,
    focusY: data.fields?.focusY?.value,
    zoom: data.fields?.zoom?.value,
  });
}

// The count on a profile card. Even index-only it is a walk over everything
// the user has sent, and one busy profile gets opened by many people at once,
// so it is allowed to run ten minutes behind. Not user-invalidated: nothing a
// profile edit changes is in here.
const profileMessageCounts = new LruCache<number>(
  "profileMessageCounts",
  5000,
  10 * 60_000,
  Date.now,
  false,
);

// A page of the directory is one request per pause in typing and one per
// Prev/Next, where the whole list was one request per visit.
export const MEMBER_PAGE_RATE = 60;
const MEMBER_LIST_RATE = 6;

const isMemberPageRequest = (query: unknown): boolean => {
  const q = (query ?? {}) as Record<string, unknown>;
  return q.q !== undefined || q.page !== undefined || q.limit !== undefined || q.ids !== undefined;
};

type MemberRow = BadgeSourceRow & {
  username: string;
  display: string;
  pfp: string;
  banner: string | null;
  bio: string | null;
  createdAt: string;
};

const MEMBER_COLUMNS = sql.raw(
  "u.id, u.username, u.display, u.pfp, u.banner, u.bio, u.badges, u.created_at AS createdAt, " +
    "u.plus_until AS plusUntil, u.stripe_status AS stripeStatus, u.stripe_period_end AS stripePeriodEnd",
);

// users_display_idx hands rows back already in this order (rowid breaks ties
// the way the unpaged list always has), so a page stops reading after its last
// row. That is the wrong plan when few rows match: SQLite walks the whole
// index, one table lookup per entry, to find them. The unary plus takes the
// index out of play, so it filters first and sorts what is left.
const memberOrder = (filterFirst: boolean): SQL =>
  sql.raw(`ORDER BY ${filterFirst ? "+" : ""}u.display, u.rowid`);
// Above this many matches the index walk always wins: it finds a page quickly,
// and filter-first would be sorting thousands of rows to reach a deep one.
const FILTER_FIRST_MAX = 5000;

// How many members a query matches, for the pager. Counting a text search
// reads every row, so it is done once a minute per query, not once per page.
const memberTotals = new LruCache<number>("memberTotals", 500, 60_000, Date.now, false);

async function sendMemberPage(query: Record<string, unknown>, mayListIds: boolean, reply: FastifyReply) {
  const q = String(query.q ?? "").trim();
  if (q.length > MEMBER_QUERY_MAX)
    return reply.status(400).send({ error: `Search must be ${MEMBER_QUERY_MAX} characters or fewer.` });
  // LIKE reads its pattern as far as the first NUL, so the rest of the word
  // would silently not be searched.
  if (q.includes("\0")) return reply.status(400).send({ error: "Invalid search." });
  const page = query.page === undefined ? 1 : Number(query.page);
  if (!Number.isInteger(page) || page < 1 || page > MEMBER_PAGE_MAX)
    return reply.status(400).send({ error: "Invalid page." });
  const limit = query.limit === undefined ? MEMBER_PAGE_SIZE : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MEMBER_LIMIT_MAX)
    return reply.status(400).send({ error: `limit must be between 1 and ${MEMBER_LIMIT_MAX}.` });
  const wantIds = query.ids !== undefined;
  if (wantIds && !mayListIds) return reply.status(403).send({ error: "Owner only" });

  const filters = parseMemberQuery(q);
  if (filters.text.length > MEMBER_WORDS_MAX)
    return reply.status(400).send({ error: `Search for ${MEMBER_WORDS_MAX} words or fewer.` });
  const needs = memberQueryNeeds(filters);
  const online = onlineUserIds();
  const { where, residual } = memberWhere(filters, {
    roles: needs.roles ? await db.select({ id: roles.id, name: roles.name }).from(roles) : [],
    online,
    holders: needs.holders ? await badgeHolders() : [],
  });
  const count = async () =>
    (await db.all<{ n: number }>(sql`SELECT COUNT(*) AS n FROM users u WHERE ${where}`))[0].n;

  // A word with a letter SQLite cannot fold case for. The clause has narrowed
  // to rows holding any non-ASCII text, which are few; they are read in full
  // and matched here, on every request for that query. ponytail: no cache,
  // add one keyed like memberTotals if such searches ever show up in a profile.
  const hits = residual.length
    ? (
        await db.all<{ id: string; display: string; username: string; bio: string | null }>(
          sql`SELECT u.id, u.display, u.username, u.bio FROM users u WHERE ${where} ${memberOrder(true)}`,
        )
      )
        .filter((row) => matchesText(row, residual))
        .map((row) => row.id)
    : null;

  if (wantIds) {
    const ids =
      hits?.slice(0, MEMBER_IDS_MAX) ??
      (
        await db.all<{ id: string }>(
          sql`SELECT u.id FROM users u WHERE ${where} ${memberOrder(true)} LIMIT ${MEMBER_IDS_MAX}`,
        )
      ).map((row) => row.id);
    const total = hits ? hits.length : ids.length < MEMBER_IDS_MAX ? ids.length : await count();
    return reply.send({ ids, total, cap: MEMBER_IDS_MAX });
  }

  const offset = (page - 1) * limit;
  const key = memberFilterKey(filters);
  let total = hits ? hits.length : memberTotals.get(key);
  if (total === undefined) memberTotals.set(key, (total = await count()));

  let rows: MemberRow[] = [];
  if (hits)
    rows = await db.all<MemberRow>(
      sql`SELECT ${MEMBER_COLUMNS} FROM users u WHERE u.id IN (SELECT value FROM json_each(${JSON.stringify(hits.slice(offset, offset + limit))})) ${memberOrder(true)}`,
    );
  else if (total > 0)
    rows = await db.all<MemberRow>(
      sql`SELECT ${MEMBER_COLUMNS} FROM users u WHERE ${where} ${memberOrder(total <= Math.min(4 * (offset + limit), FILTER_FIRST_MAX))} LIMIT ${limit} OFFSET ${offset}`,
    );

  if (!hits) {
    // The count may be a minute old and the rows are not. A short page ends
    // the list, so it gives the exact total for free; a page the count says
    // should not be empty, or one that reaches past it, means count again.
    const seen = offset + rows.length;
    const fresh =
      rows.length < limit && (rows.length > 0 || offset === 0)
        ? seen
        : total < seen || (rows.length === 0 && total > 0)
          ? await count()
          : total;
    if (fresh !== total) memberTotals.set(key, (total = fresh));
  }

  const isOnline = new Set(online);
  return reply.send({
    users: (await withMergedBadges(rows)).map(
      ({ id, username, display, pfp, banner, bio, badges, createdAt }) => ({
        id,
        username,
        display,
        pfp,
        banner,
        bio,
        badges,
        createdAt,
        online: isOnline.has(id),
      }),
    ),
    total,
    page,
    limit,
    unknown: filters.unknown,
  });
}

export async function usersRoutes(fastify: FastifyInstance) {
  fastify.patch("/api/users/settings", async (req, reply) => {
    const {
      bio,
      pronouns,
      pfp,
      username: rawUsername,
      password,
      currentPassword,
      display,
      banner,
    } = req.body as {
      bio?: string;
      pronouns?: string;
      pfp?: string;
      username?: string;
      password?: string;
      currentPassword?: string;
      display?: string;
      banner?: string;
    };

    const authUser = await getUserFromAccessToken(req);
    if (!authUser) {
      return reply.status(401).send({ error: "Unauthorized" });
    }
    const userId = authUser.id;

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user) {
      return reply.status(404).send({ error: "User not found" });
    }

    const updateFields: Partial<{
      banner: string;
      bio: string;
      pronouns: string | null;
      pfp: string;
      display: string;
      passwordHash: string;
      username: string;
      usernameChangedAt: string;
      updatedAt: string;
    }> = {
      updatedAt: new Date().toISOString(),
    };

    if (banner !== undefined) {
      const clean = sanitizeBanner(banner);
      if (clean === null)
        return reply.status(400).send({
          error: "Banner must be a color, a gradient, or an https image URL.",
        });
      updateFields.banner = clean;
    }
    if (bio !== undefined) {
      // Enforced here rather than only on the textarea: maxLength is a
      // convenience for the person typing, and a direct PATCH ignores it.
      // Trimmed first so trailing newlines can't push an otherwise-valid bio
      // over the limit, and so a whitespace-only bio stores as empty.
      const trimmed = bio.trim();
      if (trimmed.length > MAX_BIO_LENGTH)
        return reply.status(400).send({
          error: `Bio must be ${MAX_BIO_LENGTH} characters or fewer.`,
        });
      // Strict bio automod (no links/domains/invites, no emails/phones, no
      // slurs/NSFW/hate/prompt-injection; staff exempt). Only a changed
      // non-empty bio is checked, so clearing a bio always succeeds and older
      // bios don't block unrelated settings saves.
      if (trimmed && trimmed !== (user.bio ?? "")) {
        const bioMod = await moderateBio(user, trimmed, { log: fastify.log });
        if (!bioMod.allowed) {
          return reply.status(bioMod.unavailable ? 503 : 400).send({ error: bioMod.error });
        }
      }
      updateFields.bio = trimmed;
    }
    if (pronouns !== undefined) {
      if (typeof pronouns !== "string")
        return reply.status(400).send({ error: "Pronouns must be text." });
      const clean = cleanPronouns(pronouns);
      if ("tooLong" in clean)
        return reply.status(400).send({
          error: `Pronouns must be ${MAX_PRONOUNS_LENGTH} characters or fewer.`,
        });
      // Shown beside the name, so held to the same list as display names.
      // Only a changed value is checked, as with the display name below.
      if (clean.value && clean.value !== user.pronouns && (await nameBlocked(clean.value)))
        return reply.status(400).send({ error: NAME_NOT_ALLOWED });
      if (
        clean.value &&
        clean.value !== user.pronouns &&
        (await linkBlockedOutsideChat(user, clean.value))
      )
        return reply.status(400).send({ error: LINKS_BLOCKED_HERE_ERROR });
      updateFields.pronouns = clean.value;
    }
    if (pfp !== undefined) {
      // Only a URL our own upload endpoint produced. A pfp shows up beside
      // every message the account has sent, so accepting an arbitrary one is
      // an image post that skips upload moderation entirely.
      const clean = sanitizePfpUrl(pfp);
      if (!clean)
        return reply.status(400).send({
          error: "Use the upload button to change your profile picture.",
        });
      updateFields.pfp = clean;
    }
    if (display !== undefined) {
      // Same reasoning as the bio above: the input's maxLength is a courtesy to
      // whoever is typing, and a direct PATCH ignores it. Newlines and other
      // control characters are stripped too — a display name renders inline
      // beside every message, so one containing a newline breaks the row.
      const trimmed = display.replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
      if (!trimmed)
        return reply.status(400).send({ error: "Display name can't be empty." });
      if (trimmed.length > MAX_DISPLAY_NAME_LENGTH)
        return reply.status(400).send({
          error: `Display name must be ${MAX_DISPLAY_NAME_LENGTH} characters or fewer.`,
        });
      // Only a new name is checked: the settings page sends the display name
      // with every save, and a word added to the list later shouldn't lock
      // someone out of changing their bio.
      if (trimmed !== user.display && (await nameBlocked(trimmed)))
        return reply.status(400).send({ error: NAME_NOT_ALLOWED });
      if (trimmed !== user.display && (await linkBlockedOutsideChat(user, trimmed)))
        return reply.status(400).send({ error: LINKS_BLOCKED_HERE_ERROR });
      updateFields.display = trimmed;
    }

    if (password !== undefined) {
      if (!currentPassword) {
        return reply
          .status(400)
          .send({ error: "Current password is required to update your password" });
      }
      if (!(await verifyPassword(currentPassword, user.passwordHash))) {
        return reply.status(401).send({ error: "Current password is incorrect" });
      }
      if (password.length < 8) {
        return reply
          .status(400)
          .send({ error: "New password must be at least 8 characters long" });
      }
      updateFields.passwordHash = await hashPassword(password);
    }

    // Compared lower-cased: the profile form sends the current name back with
    // every save, and an account from before sign-up lower-cased would
    // otherwise spend its 14-day change on a rename it never asked for.
    const username = normalizeUsername(rawUsername);
    if (username && username !== user.username.toLowerCase()) {
      if (!USERNAME_REGEX.test(username)) {
        return reply.status(400).send({ error: "Username must be 1-24 characters and only contain letters, numbers, or underscores" });
      }
      if (await nameBlocked(username)) {
        return reply.status(400).send({ error: NAME_NOT_ALLOWED });
      }

      // Owners skip the cooldown. It exists to stop name-churn confusion,
      // which isn't a concern for the account running the place.
      if (!(await isOwner(user))) {
        // Null means the username has never been changed, so the first
        // change is always free. Only a real username change sets this.
        const lastChanged = user.usernameChangedAt
          ? new Date(user.usernameChangedAt).getTime()
          : 0;
        const daysSinceChange =
          (Date.now() - lastChanged) / (1000 * 60 * 60 * 24);

        if (lastChanged && daysSinceChange < 14) {
          const daysLeft = Math.ceil(14 - daysSinceChange);
          return reply.status(400).send({
            error: `You can only change your username once every 14 days. Try again in ${daysLeft} days.`,
          });
        }
      }

      const [existingUser] = await db
        .select()
        .from(users)
        .where(eq(users.username, username))
        .limit(1);

      if (existingUser) {
        return reply.status(409).send({ error: "Username already exists" });
      }

      updateFields.username = username;
      updateFields.usernameChangedAt = new Date().toISOString();
    }

    await db.update(users).set(updateFields).where(eq(users.id, userId));
    invalidateUser(userId);
    // A new password has to end what the old one opened, as /api/auth/reset
    // does: changing it is what someone does when another person got in, and
    // that person's session used to carry on. The token this request came
    // with keeps working so the change does not sign its own device out. No
    // push to the account's sockets: the client treats one as "sign out", and
    // this device's tabs are listening too.
    if (updateFields.passwordHash !== undefined)
      await revokeAllSessions(userId, getTokenFromHeader(req.headers.authorization));
    // Message headers read display names from this event, so a rename has to
    // reach open clients the same way an avatar change does.
    if (
      updateFields.pfp !== undefined ||
      updateFields.display !== undefined ||
      updateFields.username !== undefined
    )
      await broadcastUserUpdate(userId);

    return { message: "Settings updated successfully" };
  });

  fastify.post("/api/users/upload-pfp", {
    config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    const authUser = await getUserFromAccessToken(req);
    if (!authUser) {
      return reply.status(401).send({ error: "Unauthorized" });
    }
    const userId = authUser.id;

    const maxBytes = await uploadCap(authUser, PFP_MAX_BYTES);
    const data = await req.file({ limits: { fileSize: maxBytes } });
    if (!data) {
      return reply.status(400).send({ error: "No file uploaded" });
    }
    const ext = extFor(data.mimetype);
    if (!ext)
      return reply
        .status(400)
        .send({ error: "Only JPEG, PNG, GIF or WebP images are allowed" });

    // Animated pfps are a Plus perk, and Plus has three sources: a badge, a
    // purchased day-pass, and a live Stripe subscription (plus badges granted
    // by a role). Only the badge column used to be checked here, so a paying
    // subscriber — whose PLUS badge is synthesised at read time and never
    // stored on users.badges — silently had their upload flattened to a
    // single frame. hasPlusEntitlement is the one check that sees all of them.
    const canAnimate = await hasPlusEntitlement(authUser);

    const uploadDir = path.join(process.cwd(), "public", "uploads", "pfps");
    await fs.mkdir(uploadDir, { recursive: true });

    const filename = `${userId}-${Date.now()}.webp`;
    const outputPath = path.join(uploadDir, filename);
    // Every pfp used to live at this one path, and messages snapshot the
    // avatar URL at send time, so chat history still points here. Keep it
    // written with the latest image so those old references resolve.
    const legacyPath = path.join(uploadDir, `${userId}.webp`);

    try {
      const fileBuffer = await data.toBuffer();
      if (!magicBytesOk(fileBuffer, data.mimetype))
        return reply
          .status(400)
          .send({ error: "File content doesn't match its type" });

      // Header-only read, with sharp's own per-page guard on top. The budget
      // check below is what actually protects the process: libvips decodes an
      // animation as every frame at once, natively, so an unbounded upload can
      // allocate gigabytes that neither the JS heap nor `external` reports.
      const srcMeta = await sharp(fileBuffer, {
        animated: true,
        limitInputPixels: MAX_DECODE_PIXELS,
      }).metadata();
      const budgetError = decodeBudgetError(srcMeta);
      if (budgetError) return reply.status(413).send({ error: budgetError });

      const isAnimated = (srcMeta.pages ?? 1) > 1;
      const useAnimated = isAnimated && canAnimate;
      const crop = requestedCrop(data);
      // pageHeight, not height: on an animation the latter is every frame
      // stacked, so extracting against it would crop into frame two.
      const sourceWidth = srcMeta.width ?? 0;
      const sourceHeight = srcMeta.pageHeight ?? srcMeta.height ?? 0;
      if (!sourceWidth || !sourceHeight)
        return reply.status(400).send({ error: "Image dimensions could not be read" });

      let processed: Buffer;
      try {
  processed = await withSharpTransform(() =>
          sharp(fileBuffer, {
            animated: useAnimated,
            limitInputPixels: MAX_DECODE_PIXELS,
          })
            .extract(cropRegion(sourceWidth, sourceHeight, 1, crop))
            .resize(150, 150, { fit: "cover" })
            .toFormat("webp", {
              quality: 40,
              effort: 6,
              smartSubsample: true,
              loop: useAnimated ? 0 : undefined,
            })
            .toBuffer(),
        );
      } catch (e) {
        if (e instanceof SharpBusyError) return reply.status(503).send({ error: "Image processing is busy, try again in a moment" });
        throw e;
      }

      const mod = await moderateUpload({
        processed,
        processedMime: "image/webp",
        original: fileBuffer,
        filename,
        uploaderId: userId,
        uploaderUsername: authUser?.username ?? userId,
        threshold: 0.9,
      });
      if (mod.flagged) {
        const { status, error } = rejectionFor(mod);
        return reply.status(status).send({ error });
      }
      if (!can(await getEffectivePermissions(authUser), MODERATOR_PERMISSIONS)) {
        const linkScan = await scanImageForLinks(processed, { mode: "profile", log: fastify.log });
        if (linkScan.blocked) {
          return reply
            .status(linkScan.unavailable ? 503 : 422)
            .send({ error: linkScan.unavailable ? linkScan.reason : PROFILE_IMAGE_LINKS_ERROR });
        }
      }

      await fs.writeFile(outputPath, processed);
      await fs.writeFile(legacyPath, processed);

      // Each upload gets its own path. A ?v= query on a fixed path isn't
      // enough: the caches in front of us in prod key on the path alone and
      // kept serving the previous image, so a new pfp never showed up.
      const publicUrl = `/uploads/pfps/${filename}`;

      const [prev] = await db
        .select({ pfp: users.pfp })
        .from(users)
        .where(eq(users.id, userId));

      await db
        .update(users)
        .set({ pfp: publicUrl })
        .where(eq(users.id, userId));
      invalidateUser(userId);

      // Never unlink the legacy shared path — chat history depends on it.
      const prevIsLegacy = prev?.pfp?.split("?")[0] === `/uploads/pfps/${userId}.webp`;
      if (prev?.pfp && !prevIsLegacy && prev.pfp !== publicUrl) {
        await deleteUploadByUrl(prev.pfp);
      }
      await broadcastUserUpdate(userId);

      return { success: true, pfpUrl: publicUrl };
    } catch (err) {
      const big = tooLarge(err, maxBytes);
      if (big) return reply.status(413).send({ error: big });
      fastify.log.error(err);
      return reply
        .status(500)
        .send({ error: "Failed to process image compression" });
    }
  });
  
  fastify.post("/api/users/upload-banner", {
    config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    const authUser = await getUserFromAccessToken(req);
    if (!authUser) {
      return reply.status(401).send({ error: "Unauthorized" });
    }
    const userId = authUser.id;

    const maxBytes = await uploadCap(authUser, BANNER_MAX_BYTES);
    const data = await req.file({ limits: { fileSize: maxBytes } });
    if (!data) {
      return reply.status(400).send({ error: "No file uploaded" });
    }
    if (!extFor(data.mimetype))
      return reply
        .status(400)
        .send({ error: "Only JPEG, PNG, GIF or WebP images are allowed" });

    const uploadDir = path.join(process.cwd(), "public", "uploads", "banners");
    await fs.mkdir(uploadDir, { recursive: true });

    const filename = `${userId}-${Date.now()}.webp`;
    const outputPath = path.join(uploadDir, filename);

    try {
      const fileBuffer = await data.toBuffer();
      if (!magicBytesOk(fileBuffer, data.mimetype))
        return reply
          .status(400)
          .send({ error: "File content doesn't match its type" });

      // Banners are flattened to a still, but an animated source still decodes
      // every frame on the way in, so it needs the same budget as avatars.
      const bannerMeta = await sharp(fileBuffer, {
        animated: true,
        limitInputPixels: MAX_DECODE_PIXELS,
      }).metadata();
      const bannerBudgetError = decodeBudgetError(bannerMeta);
      if (bannerBudgetError)
        return reply.status(413).send({ error: bannerBudgetError });
      const sourceWidth = bannerMeta.width ?? 0;
      const sourceHeight = bannerMeta.pageHeight ?? bannerMeta.height ?? 0;
      if (!sourceWidth || !sourceHeight)
        return reply.status(400).send({ error: "Image dimensions could not be read" });
      const crop = requestedCrop(data);

      let processed: Buffer;
      try {
  processed = await withSharpTransform(() =>
          sharp(fileBuffer, { limitInputPixels: MAX_DECODE_PIXELS })
            .extract(cropRegion(sourceWidth, sourceHeight, 10 / 3, crop))
            .resize(1200, 360, { fit: "cover" })
            .toFormat("webp", {
              quality: 72,
              effort: 6,
              smartSubsample: true,
            })
            .toBuffer(),
        );
      } catch (e) {
        if (e instanceof SharpBusyError) return reply.status(503).send({ error: "Image processing is busy, try again in a moment" });
        throw e;
      }

      const mod = await moderateUpload({
        processed,
        processedMime: "image/webp",
        original: fileBuffer,
        filename,
        uploaderId: userId,
        uploaderUsername: authUser?.username ?? userId,
        threshold: 0.9,
      });
      if (mod.flagged) {
        const { status, error } = rejectionFor(mod);
        return reply.status(status).send({ error });
      }
      if (!can(await getEffectivePermissions(authUser), MODERATOR_PERMISSIONS)) {
        const linkScan = await scanImageForLinks(processed, { mode: "profile", log: fastify.log });
        if (linkScan.blocked) {
          return reply
            .status(linkScan.unavailable ? 503 : 422)
            .send({ error: linkScan.unavailable ? linkScan.reason : PROFILE_IMAGE_LINKS_ERROR });
        }
      }
      await fs.writeFile(outputPath, processed);

      const publicUrl = `/uploads/banners/${filename}`;

      const [prev] = await db
        .select({ banner: users.banner })
        .from(users)
        .where(eq(users.id, userId));

      await db
        .update(users)
        .set({ banner: publicUrl })
        .where(eq(users.id, userId));
      invalidateUser(userId);

      if (prev?.banner && prev.banner !== publicUrl) {
        await deleteUploadByUrl(prev.banner);
      }

      return { success: true, bannerUrl: publicUrl };
    } catch (err) {
      const big = tooLarge(err, maxBytes);
      if (big) return reply.status(413).send({ error: big });
      fastify.log.error(err);
      return reply.status(500).send({ error: "Failed to process banner image" });
    }
  });

  fastify.get("/api/users/profile/:username", async (req, reply) => {
    const { username } = req.params as { username: string };

    const [foundUser] = await db
      .select({
        id: users.id,
        username: users.username,
        display: users.display,
        pfp: users.pfp,
        banner: users.banner,
        bio: users.bio,
        pronouns: users.pronouns,
        badges: users.badges,
        accountNumber: users.accountNumber,
        profileViews: users.profileViews,
        plusUntil: users.plusUntil,
        cardGradient: users.cardGradient,
        usernameStyle: users.usernameStyle,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);

    if (!foundUser) {
      return reply.status(404).send({ error: "User not found" });
    }

    // Channel messages only. DMs live in the same table keyed by conversation
    // id, so counting every row would publish how much someone DMs on their
    // public profile. Backed by messages_from_user_room_idx, which covers it.
    const messageCount = await profileMessageCounts.getOrLoad(foundUser.id, async () => {
      const [{ count } = { count: 0 }] = await db.all<{ count: number }>(sql`
        SELECT COUNT(*) AS count
        FROM messages
        WHERE from_user_id = ${foundUser.id}
          AND room IN (SELECT name FROM channels WHERE kind != 'match')
      `);
      return count;
    });

    return {
      ...foundUser,
      messageCount,
      badges: await getEffectiveBadges(foundUser),
    };
  });

  // Plus-only: two-stop vertical gradient on the profile card. Accepts
  // { colors: [top, bottom] } as hex strings, or null to clear.
  fastify.post("/api/users/card-gradient", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!(await hasPlusEntitlement(me)))
      return reply.status(403).send({ error: "Plus only" });
    const body = (req.body as { colors?: [string, string] | null }) ?? {};
    if (body.colors === null) {
      await db
        .update(users)
        .set({ cardGradient: null })
        .where(eq(users.id, me.id));
      invalidateUser(me.id);
      return reply.send({ ok: true, cardGradient: null });
    }
    const cols = body.colors;
    const isHex = (s: unknown) =>
      typeof s === "string" && /^#[0-9a-fA-F]{3,8}$/.test(s);
    if (!Array.isArray(cols) || cols.length !== 2 || !isHex(cols[0]) || !isHex(cols[1]))
      return reply.status(400).send({ error: "Two hex colors required" });
    const value = JSON.stringify([cols[0], cols[1]]);
    await db.update(users).set({ cardGradient: value }).where(eq(users.id, me.id));
    invalidateUser(me.id);
    return reply.send({ ok: true, cardGradient: value });
  });

  // Plus-only: freeform username style — replaces the old paid presets.
  // Accepts { color?, glow?, gradient?: [hex, hex], font? }, or null to
  // clear. Every field is optional; only the fields present are stored.
  fastify.post("/api/users/username-style", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!(await hasPlusEntitlement(me)))
      return reply.status(403).send({ error: "Plus only" });
    const body = (req.body as {
      style?: {
        color?: string;
        glow?: string;
        gradient?: [string, string];
        font?: string;
      } | null;
    }) ?? {};
    if (body.style === null || body.style === undefined) {
      await db
        .update(users)
        .set({ usernameStyle: null })
        .where(eq(users.id, me.id));
      invalidateUser(me.id);
      // Open clients cache the style; without this they keep the old one
      // until a reload.
      broadcastUserUpdate(me.id).catch(() => {});
      return reply.send({ ok: true, usernameStyle: null });
    }
    const isHex = (s: unknown) =>
      typeof s === "string" && /^#[0-9a-fA-F]{3,8}$/.test(s);
    const s: {
      color?: string;
      glow?: string;
      gradient?: [string, string];
      font?: string;
    } = {};
    if (body.style.color != null) {
      if (!isHex(body.style.color))
        return reply.status(400).send({ error: "Invalid color" });
      s.color = body.style.color;
    }
    if (body.style.glow != null) {
      if (!isHex(body.style.glow))
        return reply.status(400).send({ error: "Invalid glow" });
      s.glow = body.style.glow;
    }
    if (body.style.gradient != null) {
      const g = body.style.gradient;
      if (!Array.isArray(g) || g.length !== 2 || !isHex(g[0]) || !isHex(g[1]))
        return reply.status(400).send({ error: "Invalid gradient" });
      s.gradient = [g[0], g[1]];
    }
    if (body.style.font != null) {
      const clean = String(body.style.font).replace(/[^A-Za-z0-9 ]/g, "").trim();
      if (clean.length > 60)
        return reply.status(400).send({ error: "Font name too long" });
      if (clean) s.font = clean;
    }
    const value = JSON.stringify(s);
    await db.update(users).set({ usernameStyle: value }).where(eq(users.id, me.id));
    invalidateUser(me.id);
    broadcastUserUpdate(me.id).catch(() => {});
    return reply.send({ ok: true, usernameStyle: value });
  });

  // Bumps profileViews with 24h dedup per viewer. Skips self-views.
  fastify.post("/api/users/:username/view", async (req, reply) => {
    const viewer = await getUserFromAccessToken(req);
    if (!viewer) return reply.status(401).send({ error: "Unauthorized" });
    const { username } = req.params as { username: string };
    const [target] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);
    if (!target) return reply.status(404).send({ error: "User not found" });
    if (target.id === viewer.id) return reply.send({ ok: true, counted: false });

    const now = new Date();
    const cutoff = new Date(now.getTime() - 24 * 3600_000).toISOString();
    const [prev] = await db
      .select({ last: profileViewLog.lastViewedAt })
      .from(profileViewLog)
      .where(
        and(
          eq(profileViewLog.profileUserId, target.id),
          eq(profileViewLog.viewerUserId, viewer.id),
        ),
      )
      .limit(1);
    if (prev && prev.last > cutoff)
      return reply.send({ ok: true, counted: false });

    await db
      .insert(profileViewLog)
      .values({
        profileUserId: target.id,
        viewerUserId: viewer.id,
        lastViewedAt: now.toISOString(),
      })
      .onConflictDoUpdate({
        target: [profileViewLog.profileUserId, profileViewLog.viewerUserId],
        set: { lastViewedAt: now.toISOString() },
      });
    await db
      .update(users)
      .set({ profileViews: sql`profile_views + 1` })
      .where(eq(users.id, target.id));
    // No invalidateUser: it dropped the member snapshot (and, back then, the
    // 9 MB /api/users/list) on every first daily view. The owner's own count
    // can lag a minute in the session cache.
    return reply.send({ ok: true, counted: true });
  });

  // The member directory. With any of q, page, limit or ids it is one page of
  // a search (sendMemberPage above), which is all the page asks for now.
  //
  // With none of them it is still every account (66k+) with merged badges,
  // ~14 MB serialized: a tab loaded before the paged directory shipped filters
  // in the browser and asks for the whole thing at once. Cached as a string
  // for a minute, and rate limited per caller far below a page, because
  // building and serializing it stalls the process for everyone else.
  //
  // Expires by age only. It used to drop on every invalidateUser(), and with
  // someone always editing a profile or changing a role that meant a rebuild
  // on nearly every Members open. The directory may now lag a change by up to
  // LIST_TTL_MS, which the owner accepted; chat reads badges from
  // /api/members and /api/members/brief, which still drop at once.
  const LIST_TTL_MS = 60_000;
  let listCache: { at: number; json: string } | null = null;
  fastify.get(
    "/api/users/list",
    {
      config: {
        rateLimit: {
          max: (req: { query: unknown }) =>
            isMemberPageRequest(req.query) ? MEMBER_PAGE_RATE : MEMBER_LIST_RATE,
          timeWindow: "1 minute",
        },
      },
    },
    async (req, reply) => {
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Unauthorized" });
      if (isMemberPageRequest(req.query)) {
        const query = req.query as Record<string, unknown>;
        // "Select all N matching" feeds the bulk routes, so it takes what they take.
        return sendMemberPage(query, query.ids !== undefined && (await isOwner(me)), reply);
      }
      if (!listCache || Date.now() - listCache.at > LIST_TTL_MS) {
        const allUsers = await db
          .select({
            id: users.id,
            username: users.username,
            display: users.display,
            pfp: users.pfp,
            banner: users.banner,
            bio: users.bio,
            badges: users.badges,
            createdAt: users.createdAt,
            // Entitlement columns, not display data: they exist only to
            // synthesise the PLUS badge and are stripped before the row leaves.
            plusUntil: users.plusUntil,
            stripeStatus: users.stripeStatus,
            stripePeriodEnd: users.stripePeriodEnd,
          })
          .from(users)
          .orderBy(users.display);
        const merged = await withMergedBadges(allUsers, true);
        listCache = {
          at: Date.now(),
          json: JSON.stringify({
            users: merged.map(({ id, username, display, pfp, banner, bio, badges, createdAt }) => ({
              id,
              username,
              display,
              pfp,
              banner,
              bio,
              badges,
              createdAt,
            })),
          }),
        };
      }
      // Lets the browser keep it for as long as this copy has left, so going
      // back to the page does not download the whole list again. Not a flat 60:
      // a copy fetched at 59 s old would then be shown until it was 119 s old,
      // twice the lag that was agreed. Private: it needs a session.
      const secondsLeft = Math.max(0, Math.ceil((LIST_TTL_MS - (Date.now() - listCache.at)) / 1000));
      return reply
        .header("Cache-Control", `private, max-age=${secondsLeft}`)
        .type("application/json")
        .send(listCache.json);
    },
  );
}
