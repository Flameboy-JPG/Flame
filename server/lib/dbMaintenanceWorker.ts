import { Database } from "bun:sqlite";

// Runs in a Worker with its own connection, so the slow parts of keeping the
// database healthy (copying the WAL back into a 3 GB file and fsyncing it,
// sampling indexes for the planner) happen off the thread that serves chat.
// The main connection keeps a large wal_autocheckpoint as the safety net if
// this worker ever stops.

const CHECKPOINT_EVERY_MS = 30_000;
// After the post-deploy reconnect storm.
const ANALYZE_AFTER_MS = 60_000;

const db = new Database("./server/data/db/cherri.db");
db.exec("PRAGMA busy_timeout = 5000");

setTimeout(() => {
  try {
    // Prod has never had planner statistics (no sqlite_stat1). A sampled
    // ANALYZE of every table that needs one, bounded per index.
    db.exec("PRAGMA analysis_limit = 1000");
    db.exec("PRAGMA optimize = 0x10002");
  } catch (err) {
    console.error("[db-maintenance] optimize failed", err);
  }
}, ANALYZE_AFTER_MS);

setInterval(() => {
  try {
    // PASSIVE never blocks the writer; whatever it can't copy now waits for
    // the next round.
    db.exec("PRAGMA wal_checkpoint(PASSIVE)");
  } catch (err) {
    console.error("[db-maintenance] checkpoint failed", err);
  }
}, CHECKPOINT_EVERY_MS);
