

import { asNative } from "./nativize";

const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "emoji",
  "math",
  "fangsong",
]);


function parseFamilies(fontSpec: string): string[] {
  const sizeMatch = /\d+(?:\.\d+)?(?:px|pt|em|rem|%)(?:\/[\d.]+)?\s+(.+)$/i.exec(fontSpec);
  const familyPart = sizeMatch ? sizeMatch[1] : fontSpec;
  return familyPart
    .split(",")
    .map((f) => f.trim().replace(/^['"]|['"]$/g, "").toLowerCase())
    .filter(Boolean);
}

function isDeclaredWebFont(fontSet: FontFaceSet, family: string): boolean {
  for (const face of fontSet) {
    if (face.family.toLowerCase().replace(/^['"]|['"]$/g, "") === family) return true;
  }
  return false;
}

export function installFontSpoof(win: Window, availableFonts: string[]): void {
  const lower = new Set(availableFonts.map((f) => f.toLowerCase()));
  // `FontFaceSet` isn't reliably exposed as a named global (confirmed: some
  
  
  
  const fontsInstance = (win.document as Document & { fonts?: FontFaceSet }).fonts;
  const proto = fontsInstance && (Object.getPrototypeOf(fontsInstance) as FontFaceSet | null);
  if (!proto) return;

  const origCheck = proto.check;
  const patched = function (this: FontFaceSet, font: string, text?: string): boolean {
    const families = parseFamilies(font);
    const deferToReal = families.some(
      (f) => GENERIC_FAMILIES.has(f) || isDeclaredWebFont(this, f),
    );
    if (deferToReal) return origCheck.call(this, font, text);
    return families.some((f) => lower.has(f));
  };

  try {
    proto.check = asNative(patched, "function check() { [native code] }") as typeof origCheck;
  } catch {
    
  }
}
