// Saved sets of tabs. A workspace is a name and the addresses its tabs were
// on; it lives in the settings blob, so it follows the account to another
// device. Opening one adds its tabs and closes nothing.

export interface Workspace {
  id: string;
  name: string;
  /** Addresses as the address bar shows them: a web URL or `<scheme>://page`. */
  tabs: string[];
}

export const MAX_WORKSPACES = 12;
export const MAX_WORKSPACE_TABS = 20;
export const MAX_WORKSPACE_NAME = 40;

export function normalizeWorkspaces(raw: unknown): Workspace[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (w): w is Workspace =>
        typeof w?.id === "string" && typeof w?.name === "string" && Array.isArray(w?.tabs),
    )
    .map((w) => ({
      id: w.id,
      name: w.name.slice(0, MAX_WORKSPACE_NAME),
      tabs: w.tabs.filter((t): t is string => typeof t === "string" && t.length > 0).slice(0, MAX_WORKSPACE_TABS),
    }))
    .filter((w) => w.tabs.length > 0)
    .slice(0, MAX_WORKSPACES);
}

/** The addresses worth saving from the open tabs: blank new tabs are left out
 * (reopening five of them is not a workspace), and so are repeats. */
export function addressesToSave(
  addresses: string[],
  newTabAddress: string | string[],
): string[] {
  const blank = new Set(
    Array.isArray(newTabAddress) ? newTabAddress : [newTabAddress],
  );
  return [...new Set(addresses.filter((a) => a && !blank.has(a)))].slice(0, MAX_WORKSPACE_TABS);
}

/**
 * The list with a workspace saved under `name`. A name that is already taken
 * (ignoring case) is overwritten in place, so saving "Study" again updates it
 * instead of making a second one. Null when there is nothing to save or no
 * room for a new name.
 */
export function saveWorkspace(list: Workspace[], name: string, tabs: string[], id: string): Workspace[] | null {
  const clean = name.trim().slice(0, MAX_WORKSPACE_NAME);
  if (!clean || tabs.length === 0) return null;
  const at = list.findIndex((w) => w.name.toLowerCase() === clean.toLowerCase());
  if (at >= 0) return list.map((w, i) => (i === at ? { ...w, name: clean, tabs } : w));
  if (list.length >= MAX_WORKSPACES) return null;
  return [...list, { id, name: clean, tabs }];
}
