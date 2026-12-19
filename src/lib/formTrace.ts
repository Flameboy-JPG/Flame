// How a sign-in form was filled, as counts and two times: a person types,
// focuses fields and moves a pointer; a script sets values and submits. What
// is typed is never read. Counters live in this closure, not in React state,
// so a keystroke re-renders nothing.

export interface FormSnapshot {
  /** ms from the form appearing to the first keydown or paste, -1 if none */
  t0: number;
  /** ms from the form appearing to submit */
  t1: number;
  kd: number;
  pc: number;
  fc: number;
  /** pointer moves, capped: only "none" or "some" matters */
  pm: number;
  /** whether the submit event came from the browser rather than a script */
  it: 0 | 1;
}

const POINTER_CAP = 50;

export function createFormTrace() {
  const start = performance.now();
  let first = -1;
  let kd = 0;
  let pc = 0;
  let fc = 0;
  let pm = 0;
  const input = () => {
    if (first < 0) first = performance.now() - start;
  };
  return {
    onKeyDownCapture: () => {
      kd++;
      input();
    },
    onPaste: () => {
      pc++;
      input();
    },
    onFocusCapture: () => {
      fc++;
    },
    onPointerMove: () => {
      if (pm < POINTER_CAP) pm++;
    },
    snapshot: (submit?: { isTrusted?: boolean; nativeEvent?: { isTrusted?: boolean } }): FormSnapshot => ({
      t0: first < 0 ? -1 : Math.round(first),
      t1: Math.round(performance.now() - start),
      kd,
      pc,
      fc,
      pm,
      it: (submit?.nativeEvent?.isTrusted ?? submit?.isTrusted) ? 1 : 0,
    }),
  };
}
