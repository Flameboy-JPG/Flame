import { replayMoves } from "./chess";
import { REVIEW_LINES, REVIEW_NODES, gameFacts, readPosition, sideNumbers, type PlyFacts, type PositionRead, type SideNumbers } from "./review";

// Runs in a Worker and owns one Stockfish process, so a search never touches the thread that
// serves chat. It has no database connection on purpose: a second writer can fail the main
// connection's read-then-write transactions with SQLITE_BUSY_SNAPSHOT, so results go back to
// the main thread, which writes them (reviewRunner.ts).

export type ReviewJob = { matchId: string; moves: string[] };
export type ReviewSide = SideNumbers & { plies: PlyFacts[] };
export type ReviewResult =
  | { matchId: string; ok: true; engine: string; white: ReviewSide; black: ReviewSide }
  /** `again`: nothing is wrong with the game, so it stays queued. `down`: no engine to run. */
  | { matchId: string; ok: false; again: boolean; down: boolean; error: string };

/** Far past what REVIEW_NODES takes. Only a stuck engine gets here. */
const POSITION_TIMEOUT_MS = 60_000;
const START_TIMEOUT_MS = 10_000;

declare const self: Worker;

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

class EngineDown extends Error {
  constructor(message: string, readonly neverStarted = false) {
    super(message);
  }
}

class Engine {
  private readonly proc;
  private readonly reader;
  private readonly decoder = new TextDecoder();
  private buffered = "";
  name = "";

  constructor(path: string) {
    // Niced, because the box's real work is everything else on it. It quits by itself when
    // stdin closes, which is what cleans it up when the server restarts.
    this.proc = Bun.spawn(["nice", "-n", "19", path], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    this.reader = this.proc.stdout.getReader();
  }

  send(command: string) {
    this.proc.stdin.write(`${command}\n`);
    // An engine that has died is found by `until`, which sees its output end.
    void Promise.resolve(this.proc.stdin.flush()).catch(() => {});
  }

  /** Lines up to and including the first that starts with `prefix`. */
  async until(prefix: string, timeoutMs: number): Promise<string[]> {
    const out: string[] = [];
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      let end: number;
      while ((end = this.buffered.indexOf("\n")) >= 0) {
        const line = this.buffered.slice(0, end).trimEnd();
        this.buffered = this.buffered.slice(end + 1);
        out.push(line);
        if (line.startsWith(prefix)) return out;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()));
      });
      const chunk = await Promise.race([this.reader.read(), late]);
      clearTimeout(timer);
      if (!chunk) throw new EngineDown("the engine stopped answering");
      if (chunk.done) throw new EngineDown("the engine exited");
      this.buffered += this.decoder.decode(chunk.value, { stream: true });
    }
  }

  kill() {
    this.proc.kill();
  }
}

let engine: Engine | null = null;

async function openEngine(): Promise<Engine> {
  if (engine) return engine;
  let opened: Engine | null = null;
  try {
    opened = new Engine(process.env.STOCKFISH_PATH || "stockfish");
    opened.send("uci");
    const hello = await opened.until("uciok", START_TIMEOUT_MS);
    opened.name = hello.find((l) => l.startsWith("id name "))?.slice(8) ?? "unknown";
    // One thread and fixed nodes: the same game gives the same numbers on a rerun, which
    // threads racing each other would not.
    opened.send("setoption name Threads value 1");
    opened.send("setoption name Hash value 64");
    opened.send(`setoption name MultiPV value ${REVIEW_LINES}`);
    opened.send("isready");
    await opened.until("readyok", START_TIMEOUT_MS);
  } catch (err) {
    opened?.kill();
    throw new EngineDown(messageOf(err), true);
  }
  engine = opened;
  return opened;
}

async function review(job: ReviewJob): Promise<ReviewResult> {
  const { matchId } = job;
  const moves = replayMoves(job.moves);
  if (!moves) return { matchId, ok: false, again: false, down: false, error: "the moves don't replay" };
  try {
    const sf = await openEngine();
    sf.send("ucinewgame");
    sf.send("isready");
    await sf.until("readyok", START_TIMEOUT_MS);
    const positions: PositionRead[] = [];
    // The move list and not a FEN, so the engine knows what would be a repetition.
    for (let i = 0; i <= moves.length; i++) {
      sf.send(i ? `position startpos moves ${moves.slice(0, i).join(" ")}` : "position startpos");
      sf.send(`go nodes ${REVIEW_NODES}`);
      positions.push(readPosition(await sf.until("bestmove", POSITION_TIMEOUT_MS)));
    }
    const { white, black } = gameFacts(positions, moves);
    return {
      matchId,
      ok: true,
      engine: `${sf.name}, ${REVIEW_NODES} nodes`,
      white: { ...sideNumbers(white), plies: white },
      black: { ...sideNumbers(black), plies: black },
    };
  } catch (err) {
    engine?.kill();
    engine = null;
    return { matchId, ok: false, again: true, down: err instanceof EngineDown && err.neverStarted, error: messageOf(err) };
  }
}

self.onmessage = (event: MessageEvent<ReviewJob>) => {
  void review(event.data).then((result) => self.postMessage(result));
};
