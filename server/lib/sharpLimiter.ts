import { ConcurrencyGate, GateBusyError } from "./concurrencyGate";

/**
 * Process-wide cap on concurrent sharp transforms. Each one decodes a whole
 * image in native memory, so two at a time is the budget; the queue behind
 * them is bounded too, because an unbounded queue under an upload burst is
 * just the same memory spike arriving a few seconds later. A caller refused
 * by the gate gets GateBusyError and should answer 503.
 */
const MAX_SHARP_TRANSFORMS = 2;
const MAX_WAITING = 16;
const gate = new ConcurrencyGate(MAX_SHARP_TRANSFORMS, MAX_WAITING);

export { GateBusyError as SharpBusyError };

export function withSharpTransform<T>(work: () => Promise<T>): Promise<T> {
  return gate.run(work);
}
