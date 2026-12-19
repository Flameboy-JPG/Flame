

import { define } from "./nativize";

export interface IdentityTable {
  realToVirtual: WeakMap<object, object>;
  virtualToReal: WeakMap<object, object>;
}

export function createIdentityTable(): IdentityTable {
  return { realToVirtual: new WeakMap(), virtualToReal: new WeakMap() };
}


export function wrapObject<R extends object, V extends object>(
  table: IdentityTable,
  real: R,
  factory: (real: R) => V,
): V {
  const existing = table.realToVirtual.get(real);
  if (existing) return existing as V;
  const virtual = factory(real);
  table.realToVirtual.set(real, virtual);
  table.virtualToReal.set(virtual, real);
  return virtual;
}


export function unwrapObject(table: IdentityTable, maybeVirtual: object): object {
  return table.virtualToReal.get(maybeVirtual) ?? maybeVirtual;
}


export function virtualizeRoot(
  target: object,
  getters: Record<string, () => unknown>,
): void {
  for (const [key, getter] of Object.entries(getters)) define(target, key, getter);
}
