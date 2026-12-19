// Curated marketplace of Chrome extensions installable into Sapphire.
//
// Deliberately NOT a mirror of the whole Chrome Web Store. Sapphire implements
// a subset of the Chrome extension API, so most Web Store entries would install
// but silently half-work. Everything here is a specific extension ID picked
// because it leans on APIs Sapphire supports (content scripts, user styles,
// userscripts, DNR-style blocking) and is broadly useful in a proxied browser.
//
// The CRX is fetched from the Web Store's update endpoint and streamed through
// our own /crx proxy — see server/routes/extensions.ts. We never rehost it.

export interface CatalogExtension {
  /** Chrome Web Store extension id (32 chars, a–p). */
  id: string;
  name: string;
  author: string;
  /** One-line, factual. Shown on the gallery card. */
  description: string;
  category: string;
  /** Emoji used as the card icon — extension icons aren't fetchable pre-install. */
  icon: string;
  /**
   * Manifest version. Purely informational for the card; MV2 and MV3 both
   * install. Flagged because MV3 service-worker extensions are the ones most
   * likely to hit gaps in Sapphire's API coverage.
   */
  mv: 2 | 3;
}

// Every id below was verified to download a valid CRX from the Web Store
// update endpoint. Keep this list curated and small; a broken entry is worse
// than a missing one.
export const EXTENSION_CATALOG: CatalogExtension[] = [
  {
    id: "eimadpbcbfnmbkopoojfekhnkhdbieeh",
    name: "Dark Reader",
    author: "Dark Reader Ltd",
    description: "Dark mode for every website, generated on the fly.",
    category: "Appearance",
    icon: "🌙",
    mv: 3,
  },
  {
    id: "clngdbkpkpeebahjckkjfobafhncgmne",
    name: "Stylus",
    author: "Stylus",
    description: "Apply custom CSS themes and userstyles to any site.",
    category: "Appearance",
    icon: "🎨",
    mv: 3,
  },
  {
    id: "dhdgffkkebhmkfjojejmpbldmpobfkfo",
    name: "Tampermonkey",
    author: "Jan Biniok",
    description: "Run userscripts to customise how pages look and behave.",
    category: "Productivity",
    icon: "🐵",
    mv: 3,
  },
  {
    id: "nffaoalbilbmmfgbnbgppjihopabppdk",
    name: "Video Speed Controller",
    author: "github.com/igrigorik",
    description: "Speed up, slow down, and skip through any HTML5 video.",
    category: "Media",
    icon: "⏩",
    mv: 2,
  },
  {
    id: "ddkjiahejlhfcafbddmgiahcphecmpfh",
    name: "uBlock Origin Lite",
    author: "Raymond Hill",
    description: "MV3 content blocker with a lighter, declarative ruleset.",
    category: "Privacy",
    icon: "🛡️",
    mv: 3,
  },
  {
    id: "bhlhnicpbhignbdhedgjhgdocnmhomnp",
    name: "ColorZilla",
    author: "colorzilla.com",
    description: "Eyedropper, color picker, and gradient generator for the web.",
    category: "Developer",
    icon: "💧",
    mv: 3,
  },
];

// Web Store update/download endpoint. A high prodversion is deliberate: MV3
// entries return an empty 204 for older Chrome versions and only serve the CRX
// when the caller claims to be recent enough.
export const CRX_ENDPOINT = "https://clients2.google.com/service/update2/crx";
export const CRX_PRODVERSION = "9999.0.0.0";

// Chrome extension ids are exactly 32 chars in a–p.
export const isValidExtensionId = (id: string) => /^[a-p]{32}$/.test(id);

export function crxUrl(id: string): string {
  const x = `id=${id}&installsource=ondemand&uc`;
  return (
    `${CRX_ENDPOINT}?response=redirect&acceptformat=crx2,crx3` +
    `&prodversion=${CRX_PRODVERSION}&x=${encodeURIComponent(x)}`
  );
}
