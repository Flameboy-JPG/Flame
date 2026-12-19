/**
 * Every row/card of the playing track renders one of these, and the same track
 * can be on screen a dozen times (browse rows, liked list, queue). The old
 * version animated `height` through motion, which is main-thread layout on
 * every frame for every copy, and kept running in a tab hidden with
 * display:none. scaleY is compositor-only and pauses with the tab.
 */
export default function NowPlayingBars({ playing }: { playing: boolean }) {
  return (
    // mx-auto: the album and artist rows centre their index column with
    // text-align, which moves a number and not a block like this one.
    <div className="mx-auto flex items-end gap-px h-3.5 w-3.5">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className={`block h-full w-0.75 origin-bottom rounded-md bg-(--accent) ${playing ? "now-playing-bar" : ""}`}
          style={
            playing
              ? { animationDuration: `${1 + i * 0.2}s`, animationDelay: `${i * 0.15}s` }
              : { transform: "scaleY(0.4)" }
          }
        />
      ))}
    </div>
  );
}
