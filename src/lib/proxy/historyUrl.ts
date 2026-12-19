// history.pushState/replaceState treat a missing or null url as "stay on the
// current document". Scramjet 2.0.67-alpha.2 instead runs String(url) and
// navigates to "/undefined", which SPA routers (React Router, aether.ist) hit
// on their first load. Spelling out the current url is equivalent per spec.
export function fillHistoryUrl(
  args: unknown[],
  currentHref: string,
): [unknown, string, string | URL] {
  const [state, title = "", url] = args as [unknown, string?, (string | URL | null)?];
  if (url !== undefined && url !== null) return [state, title, url];
  return [state, title, currentHref];
}
