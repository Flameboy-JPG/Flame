

const nativeFns = new WeakMap<object, string>();

export function asNative<T extends object>(fn: T, nativeSig: string): T {
  nativeFns.set(fn, nativeSig);
  return fn;
}

export function installNativeToString(win: Window): void {
  const proto = (win as unknown as { Function: FunctionConstructor }).Function
    .prototype;
  if (nativeFns.has(proto.toString)) return; 
  const orig = proto.toString;
  const patched = function (this: unknown): string {
    if (
      (typeof this === "function" || typeof this === "object") &&
      this !== null &&
      nativeFns.has(this as object)
    ) {
      return nativeFns.get(this as object)!;
    }
    return orig.call(this);
  };
  asNative(patched, "function toString() { [native code] }");
  try {
    proto.toString = patched;
  } catch {
    
  }
}


export function define(
  target: object,
  key: string,
  getter: () => unknown,
): void {
  try {
    asNative(getter, `function get ${key}() { [native code] }`);
    Object.defineProperty(target, key, { get: getter, configurable: true });
  } catch {
    
  }
}
