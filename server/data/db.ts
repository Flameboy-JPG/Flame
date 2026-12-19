import { drizzle } from "drizzle-orm/bun-sqlite";
import { Database, type Statement } from "bun:sqlite";
import * as schema from "./schema";

// Exported for the shutdown path only (PRAGMA optimize on the way out).
// Everything else goes through drizzle.
export const sqlite = new Database("./server/data/db/cherri.db");
// WAL allows one writer at a time. Without a busy timeout SQLite gives up the
// instant it hits a held write lock and throws SQLITE_BUSY ("database is
// locked") rather than waiting -- with chat, presence and SSE all writing
// concurrently that surfaces as random 500s under load. Wait instead. Set
// before journal_mode: v3 and v3-media open the file together on a deploy,
// and the second one's journal_mode died on SQLITE_BUSY_RECOVERY.
sqlite.exec("PRAGMA busy_timeout = 5000");
sqlite.exec("PRAGMA journal_mode = WAL");
sqlite.exec("PRAGMA synchronous = NORMAL");
// The default (1,000 pages) made whichever commit crossed it copy the WAL back
// and fsync the whole file inside a request. Checkpoints run from
// lib/dbMaintenanceWorker.ts instead; this only bounds the WAL if it stops.
sqlite.exec("PRAGMA wal_autocheckpoint = 10000");
// The file was 3 GB (43 GB by 2026-11) and the default page cache is 2 MB, so the hot tables
// (users, roles, sessions, recent messages) were re-read from the OS cache
// on most queries. 64 MB keeps them resident in-process. temp_store keeps
// ORDER BY spill files off the disk. The mmap window is small on purpose:
// it counts toward RSS (file-backed, so not toward the watchdog's anonymous
// figure) and the box has no swap.
sqlite.exec("PRAGMA cache_size = -65536");
sqlite.exec("PRAGMA temp_store = MEMORY");
sqlite.exec("PRAGMA mmap_size = 134217728");
// Drizzle calls prepare() for every query it runs and bun's prepare() compiles
// a new statement each time (only query() caches, and only 20 of them), so each
// request paid a native compile per query and left a statement behind for the
// collector to finalize. Same SQL text, same compiled statement: safe because
// every caller drains a statement synchronously (all/values/run, never
// iterate). Bounded because an IN list is a different text for each length;
// what falls out is left to the collector, never finalized here, in case
// something still holds it.
export const STATEMENT_CACHE_MAX = 1000;
const statements = new Map<string, Statement>();
const compile = sqlite.prepare.bind(sqlite);
sqlite.prepare = ((text: string, ...rest: unknown[]) => {
  if (rest.length) return (compile as (...a: unknown[]) => Statement)(text, ...rest);
  let stmt = statements.get(text);
  if (stmt) {
    // Re-insert so the Map's order is least recently used first.
    statements.delete(text);
  } else {
    stmt = compile(text);
    if (statements.size >= STATEMENT_CACHE_MAX) statements.delete(statements.keys().next().value!);
  }
  statements.set(text, stmt);
  return stmt;
}) as typeof sqlite.prepare;

export const db = drizzle(sqlite, { schema });