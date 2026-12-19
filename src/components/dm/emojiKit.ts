import type { ReactNode } from "react";

/** The channel page's emoji pieces, handed to the DM components as props
 * because they live in Chat.tsx and the DM files must not import the page. */
export interface DmEmojiKit {
  /** The compact reaction picker, anchored to its nearest `relative` parent. */
  renderPicker: (onPick: (emoji: string) => void, onClose: () => void, below?: boolean) => ReactNode;
  /** The composer's full categorized emoji panel, the one channels open. */
  renderComposerPicker: (onPick: (emoji: string) => void, onClose: () => void) => ReactNode;
  /** `:shortcode` matches as [name, text to insert], the same ones the channel composer suggests. */
  suggest: (query: string) => [string, string][];
  /** The suggestion list the channel composer draws. */
  renderSuggest: (
    query: string,
    matches: [string, string][],
    sel: number,
    onHover: (i: number) => void,
    onPick: (text: string) => void,
  ) => ReactNode;
  /** Image for a unicode emoji or a `:d_name:` pack shortcode. */
  src: (token: string) => string;
}

export type DmReactor = { name: string; avatar: string };
