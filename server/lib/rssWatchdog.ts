/**
 * In-process memory watchdog.
 *
 * pm2 has a max_memory_restart, but it measures RSS, which counts file-backed
 * pages: the SQLite mmap window and the bun binary itself inflate it without
 * costing the box anything. This guard measures anonymous memory from
 * /proc/self/status (falling back to RSS where /proc is unavailable),
 * which is the number the kernel's OOM killer actually cares about.
 *
 * pm2 restarts a process that exits, so the guard only has to notice and quit.
 * `min_uptime: 30s` means an hourly restart does not count toward
 * `max_restarts` -- only a genuine boot crash-loop does.
 *
 * This is a backstop, not a fix. It keeps the box alive while a leak is being
 * diagnosed, and it dumps the in-flight route table on the way out, which is
 * the forensics we actually want from an OOM event.
 */

import { readFileSync } from "fs";
import { requestStats } from "./requestStats";

const DEFAULT_LIMIT_MB = 2048;
const CHECK_INTERVAL_MS = 30_000;

/** Parses the `RssAnon:` line of /proc/self/status, or the `Anonymous:` line
 * of a smaps_rollup dump, into bytes. Null when neither is there. */
export function parseAnonymousBytes(procText: string): number | null {
  const m = procText.match(/^(?:RssAnon|Anonymous):\s+(\d+)\s*kB$/m);
  return m ? Number(m[1]) * 1024 : null;
}

// status first: its RssAnon is a counter the kernel already keeps, while
// reading smaps_rollup makes it walk the whole page table, synchronously, on
// the thread that serves every socket. smaps_rollup stays for kernels whose
// status has no RssAnon line (before 4.5).
const PROC_FILES = ["/proc/self/status", "/proc/self/smaps_rollup"];

/**
 * Anonymous memory when /proc is readable, otherwise RSS. The second field
 * says which one was used so the exit line is not misread later.
 */
export function measureMemory(): { bytes: number; kind: "anonymous" | "rss" } {
  for (const file of PROC_FILES) {
    try {
      const anon = parseAnonymousBytes(readFileSync(file, "utf-8"));
      if (anon !== null) return { bytes: anon, kind: "anonymous" };
    } catch {
      /* non-Linux, or /proc unavailable */
    }
  }
  return { bytes: process.memoryUsage().rss, kind: "rss" };
}

export function startRssWatchdog(): void {
  const raw = process.env.RSS_LIMIT_MB;
  const limitMb = raw === undefined ? DEFAULT_LIMIT_MB : Number(raw);

  // RSS_LIMIT_MB=0 disables the guard outright, for anyone who would rather
  // let it grow than take a restart.
  if (!Number.isFinite(limitMb) || limitMb <= 0) return;

  const limitBytes = limitMb * 1024 * 1024;

  const timer = setInterval(() => {
    const { bytes, kind } = measureMemory();
    if (bytes < limitBytes) return;

    const usedMb = Math.round(bytes / 1024 / 1024);
    const rssMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
    const stats = requestStats();

    // One structured line, not a stack trace: this is the last thing written
    // before the process dies, so it has to carry the diagnosis on its own.
    console.error(
      `[rss-watchdog] ${kind} ${usedMb}MB (rss ${rssMb}MB) exceeded limit ${limitMb}MB — exiting for pm2 restart. ` +
        `liveRequests=${stats.liveTotal} atCapacity=${stats.atCapacity} ` +
        `inFlight=${JSON.stringify(stats.inFlight)}`,
    );

    clearInterval(timer);
    // Give stderr a tick to flush through pm2's pipe before the process goes.
    setTimeout(() => process.exit(1), 250);
  }, CHECK_INTERVAL_MS);

  // Never hold the event loop open on the watchdog's account: if every other
  // handle is done, the server should be allowed to exit normally.
  timer.unref?.();
}
