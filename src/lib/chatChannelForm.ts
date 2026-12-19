// What the channel form sends to make a channel. POST /api/chat/channels takes
// the name, the type and the two role lists and nothing else, so every other
// setting is a PATCH afterwards, sent only when it was moved off the value a
// new channel starts with.

export interface ChannelOptions {
  categoryId: number | null;
  allowMedia: boolean;
  allowAnyLink: boolean;
  wordFilter: boolean;
  trustedOnly: boolean;
  slowmode: number;
}

/** The column defaults of `channels` in server/data/schema.ts. */
export const NEW_CHANNEL_OPTIONS: ChannelOptions = {
  categoryId: null,
  allowMedia: true,
  allowAnyLink: false,
  wordFilter: true,
  trustedOnly: false,
  slowmode: 0,
};

export interface NewChannel {
  name: string;
  kind: "text" | "voice";
  postRoleIds: number[];
  viewRoleIds: number[];
}

export type CreatedChannel = NewChannel &
  Partial<ChannelOptions> & { private: boolean; canPost?: boolean };

/** Resolves null for a request that never got an answer. */
export type SendJson = (
  method: "POST" | "PATCH",
  path: string,
  body: unknown,
) => Promise<Response | null>;

export function changedOptions(options: ChannelOptions): Partial<ChannelOptions> {
  return Object.fromEntries(
    Object.entries(options).filter(
      ([key, value]) => value !== NEW_CHANNEL_OPTIONS[key as keyof ChannelOptions],
    ),
  );
}

const reason = async (res: Response | null, fallback: string) =>
  ((await res?.json().catch(() => null)) as { error?: string } | null)?.error || fallback;

/**
 * `created: null` means nothing was made. `created` together with an `error`
 * means the channel exists but its options did not save: reported as a plain
 * failure, the obvious retry would be answered "Channel already exists".
 */
export async function createChannel(
  send: SendJson,
  draft: NewChannel,
  options: ChannelOptions,
): Promise<{ created: CreatedChannel | null; error: string | null }> {
  const res = await send("POST", "/api/chat/channels", draft);
  if (!res?.ok) return { created: null, error: await reason(res, "Couldn't create the channel.") };
  // A filter that answers 200 with its own page never reached the server.
  const created = (await res.json().catch(() => null)) as CreatedChannel | null;
  if (!created?.name) return { created: null, error: "Couldn't create the channel." };

  const extra = changedOptions(options);
  if (Object.keys(extra).length === 0) return { created, error: null };
  // The name as the server stored it (lower case, dashes), not as typed.
  const patched = await send(
    "PATCH",
    `/api/chat/channels/${encodeURIComponent(created.name)}`,
    extra,
  );
  if (patched?.ok) return { created: { ...created, ...extra }, error: null };
  return {
    created,
    error: `#${created.name} was created, but its settings were not saved: ${await reason(patched, "the request failed")}. Check them below and press Save.`,
  };
}
