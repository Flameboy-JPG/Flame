import { createContext } from "react";
import type { Track } from "../../lib/music";

/** The track menu's recommendation items. The Music page provides them, so
 * every menu inside it (rows, cards, the album and artist pages, the queue,
 * the player) offers them without three more props on each memo'd row. A
 * missing one is hidden: no radio without the shell's player, nothing about
 * taste for a guest. */
export interface TrackTasteActions {
  startRadio?: (track: Track) => void;
  /** Opens the mix page for the track's lead artist. Needs no player or
   * account, so it is there for guests and standalone too. */
  artistMix?: (track: Track) => void;
  notInterested?: (track: Track) => void;
  hideArtist?: (track: Track) => void;
}

export const TrackTasteContext = createContext<TrackTasteActions>({});
