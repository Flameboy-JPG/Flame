let suppressUntil = 0;

/** Ignore extension-created tabs briefly while an extension is being installed. */
export function suppressExtensionTabsFor(durationMs = 5000): void {
  suppressUntil = Math.max(suppressUntil, Date.now() + durationMs);
}

export function shouldSuppressExtensionTabs(): boolean {
  return Date.now() < suppressUntil;
}
