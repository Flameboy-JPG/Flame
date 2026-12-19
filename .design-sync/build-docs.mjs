// buildCmd for /design-sync. Run before every build. Writes, all gitignored:
//
//   .design-sync/pages/pages.generated.ts   the two built screens as strings,
//                                           for kit.tsx to render
//   .design-sync/pages/app.generated.css    src/App.css without its font files
//   docs/homepage-source/<site>-built.md    each built screen as markup to read
//                                           and edit: pictures emptied, the
//                                           marquee and the canvas named as parts
//   docs/homepage-source/<name>.md          each homepage's own source
//
// They are guideline pages because a component doc is cut at 8,000 characters.
// The screens themselves (.design-sync/pages/*.html) come from
// snapshot-pages.mjs and are committed.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const OUT = "docs/homepage-source";
mkdirSync(OUT, { recursive: true });

const SOURCES = [
  ["cherri-home", "src/pages/Home.tsx", "Cherri's new tab", "CherriHome"],
  ["fern-new-tab", "src/v2/NewTab.tsx", "Fern's new tab", "FernNewTab"],
];
for (const [name, path, title, component] of SOURCES) {
  writeFileSync(
    `${OUT}/${name}.md`,
    `# ${title}: source\n\n` +
      `\`${path}\` as the site ships it, and what \`${component}\` in this design system renders. ` +
      `It shows the page's logic; for markup to edit, start from the built screen ` +
      `(\`${name.split("-")[0]}-built.md\`, beside this page). Imports from \`../components\`, \`../lib\` and \`./\` are the app's own.\n\n` +
      "````tsx\n" + readFileSync(path, "utf8").trimEnd() + "\n````\n",
  );
}

const FONTS =
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Google+Sans+Flex:wght@400..800&display=swap">';
const SCREENS = {
  cherri: {
    title: "Cherri", component: "CherriHomePage", fonts: FONTS,
    canvas: '<DotGrid dotSize={2} gap={32} baseColor="#ffffff10" className="z-0 fixed" />',
    named: "the testimonial marquee (`Testimonials`) and the dot-grid backdrop (`DotGrid`) are",
  },
  fern: {
    title: "Fern", component: "FernHomePage",
    fonts: FONTS + '\n<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Euphoria+Script&text=efnr&display=block">',
    canvas: "<Starfield />",
    named: "the starfield backdrop (`Starfield`) is",
  },
};

// src/App.css without its 30 @font-face blocks. Both sites set in Google Sans
// Flex from Google Fonts, so SF Compact Text and Adwaita Sans are fallbacks no
// frame in the kit names, and inlined they were 2.9 MB of the stylesheet.
writeFileSync(
  ".design-sync/pages/app.generated.css",
  "/* src/App.css less its @font-face blocks. Written by .design-sync/build-docs.mjs. */\n" +
    readFileSync("src/App.css", "utf8").replace(/@font-face\s*\{[^}]*\}\s*/g, ""),
);

// A picture drawn more than once (the marquee holds every avatar twice) is
// stored once and put back when the module loads.
const pictures = [];
const lift = (html) =>
  html.replace(/src="(data:[^"]*)"/g, (_, uri) => {
    let n = pictures.indexOf(uri);
    if (n < 0) n = pictures.push(uri) - 1;
    return `src="@@PICTURE${n}@@"`;
  });
let generated = "";
for (const [site, s] of Object.entries(SCREENS)) {
  const html = readFileSync(`.design-sync/pages/${site}-home.html`, "utf8");
  // The canvas's picture stays in the committed .html for reference; the kit
  // mounts the real part in its place, so the string carries only the marker.
  const marked = html.replace(/(<img data-canvas="[^"]*"[^>]*?) src="data:[^"]*"/g, "$1");
  generated += `export const ${site.toUpperCase()}_HOME_HTML = fill(${JSON.stringify(lift(marked))});\n`;

  const readable = html
    .replace(/^<!--.*?-->\n/, "")
    .replace(/<!-- part:(\w+) -->[\s\S]*?<!-- \/part:\1 -->/g, (_, part) => `<!-- ${part}: the real part goes here, <${part} /> from window.CherriFern -->`)
    .replace(/<img data-canvas="[^"]*"[^>]*>/g, `<!-- backdrop canvas: the real part goes here, ${s.canvas} from window.CherriFern -->`)
    .replace(/src="data:[^"]*"/g, 'src=""');
  writeFileSync(
    `${OUT}/${site}-built.md`,
    `# ${s.title}'s home screen, built\n\n` +
      `The whole screen (browser shell and new tab) exactly as ${s.title}'s build renders it at 1440x900, as flat HTML. ` +
      `\`${s.component}\` in this design system draws this same markup, pictures included. ` +
      `**To redesign the screen, copy this markup and change it**: it needs only this system's stylesheet, no script.\n\n` +
      `- The outer \`<div>\` carries everything a \`SiteFrame\` would: the theme (\`data-theme\`), the radius variables and the font. Keep it, or swap \`data-theme\` for another theme id.\n` +
      `- Fonts come from Google Fonts. Add to the page:\n\n\`\`\`html\n${s.fonts}\n\`\`\`\n\n` +
      `- Every class here exists in \`components/bundle.css\`. A class you invent does nothing: use these, or an inline \`style\` with the tokens.\n` +
      `- Pictures are emptied here (\`src=""\`) to keep the page readable: favicons, avatars. Leave them empty, or give your own.\n` +
      `- Named in a comment instead of written out: ${s.named} drawn by a real component on \`window.CherriFern\`. Mount it at the comment, or leave it out of an HTML-only mock-up.\n` +
      `- It is a picture of one moment at one size: no hover menus, no phone layout (markup hidden at this width is left out), nothing clickable.\n\n` +
      "````html\n" + readable.trimEnd() + "\n````\n",
  );
}
// The analytics tags externals.ts would load, for no-analytics.ts to hold back.
const externals = readFileSync("src/lib/externals.ts", "utf8");
const gtm = /const GTM = `([^`$]+)\$\{GA_ID\}`/.exec(externals)?.[1];
const ids = [...new Set(externals.match(/"G-[A-Z0-9]+"/g) ?? [])].map((id) => id.slice(1, -1));
if (!gtm || !ids.length) {
  throw new Error("build-docs: could not read the analytics tag out of src/lib/externals.ts; see .design-sync/no-analytics.ts");
}
generated += `export const ANALYTICS_TAGS: string[] = ${JSON.stringify(ids.map((id) => gtm + id))};\n`;

writeFileSync(
  ".design-sync/pages/pages.generated.ts",
  "// Written by .design-sync/build-docs.mjs from .design-sync/pages/*.html. Do not edit.\n" +
    `const PICTURES: string[] = ${JSON.stringify(pictures)};\n` +
    "const fill = (html: string) => html.replace(/@@PICTURE(\\d+)@@/g, (_, n) => PICTURES[Number(n)]);\n" +
    generated,
);
console.log(`wrote ${SOURCES.length + 2} pages to ${OUT}/ and pages.generated.ts`);
