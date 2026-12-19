import { readSettings } from "./settings";

export interface SearchEngine {
  id: string;
  label: string;
  /** %s is replaced with the URI-encoded query. */
  template: string;
  /** Shown under the label in the settings picker. */
  hint: string;
}

export const SEARCH_ENGINES: readonly SearchEngine[] = [
  {
    id: "brave",
    label: "Brave",
    template: "https://search.brave.com/search?q=%s",
    hint: "Independent index",
  },
  {
    id: "duckduckgo",
    label: "DuckDuckGo",
    template: "https://duckduckgo.com/?q=%s",
    hint: "Private, Bing-backed",
  },
  {
    id: "google",
    label: "Google",
    template: "https://www.google.com/search?q=%s",
    hint: "Most results",
  },
  {
    id: "bing",
    label: "Bing",
    template: "https://www.bing.com/search?q=%s",
    hint: "Microsoft",
  },
  {
    id: "startpage",
    label: "Startpage",
    template: "https://www.startpage.com/sp/search?query=%s",
    hint: "Google results, no tracking",
  },
  {
    id: "ecosia",
    label: "Ecosia",
    template: "https://www.ecosia.org/search?q=%s",
    hint: "Plants trees",
  },
  {
    id: "wikipedia",
    label: "Wikipedia",
    template: "https://en.wikipedia.org/w/index.php?search=%s",
    hint: "Encyclopedia only",
  },
  {
    id: "custom",
    label: "Custom",
    template: "",
    hint: "Your own URL with %s",
  },
];

export const DEFAULT_SEARCH_ENGINE_ID = "brave";

export const DEFAULT_SEARCH_TEMPLATE =
  SEARCH_ENGINES.find((e) => e.id === DEFAULT_SEARCH_ENGINE_ID)?.template ??
  "https://search.brave.com/search?q=%s";

export function searchEngineById(id: string): SearchEngine | undefined {
  return SEARCH_ENGINES.find((e) => e.id === id);
}

/**
 * Resolve a stored engine id (plus the custom template, when the id is
 * "custom") down to the template string. Anything unrecognised, or a custom
 * entry missing its %s placeholder, falls back to the default rather than
 * silently producing a URL that drops the query.
 */
export function resolveSearchTemplate(
  id: string | undefined,
  customTemplate?: string,
): string {
  if (id === "custom") {
    const t = (customTemplate || "").trim();
    if (t.includes("%s")) return t;
    return DEFAULT_SEARCH_TEMPLATE;
  }
  return searchEngineById(id || "")?.template || DEFAULT_SEARCH_TEMPLATE;
}

/** The active template, read from settings each call so a change in the
 * settings modal takes effect on the next search with no reload. */
export function activeSearchTemplate(): string {
  const s = readSettings();
  return resolveSearchTemplate(s.searchEngine, s.customSearchTemplate);
}

/** Build a search URL for a query using the configured engine. */
export function searchUrl(query: string): string {
  return activeSearchTemplate().replace("%s", encodeURIComponent(query));
}

/** Human-readable name for the active engine, for UI like "Search Brave". */
export function searchEngineLabel(): string {
  const template = activeSearchTemplate();
  return (
    SEARCH_ENGINES.find((e) => e.template !== "" && e.template === template)
      ?.label ?? "the web"
  );
}
