// Draws the winter pack of chat emoji (the dominum cat dressed for winter) and
// writes them as 128px webp into public/elements/emoji/winter/. The art lives
// here as SVG so a new pose is a few lines, not a trip to an image editor.
// Register a new file in src/lib/customEmoji.ts.
//   bun scripts/draw-winter-emoji.ts [sheet.png]   (optional preview sheet)
import sharp from "sharp";
import { mkdirSync } from "fs";
import { join } from "path";

const outDir = join(import.meta.dir, "../public/elements/emoji/winter");
const sheetPath = process.argv[2];
mkdirSync(outDir, { recursive: true });

const CY = "#3ee8ff";
const defs = `<defs>
  <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
    <feGaussianBlur stdDeviation="2.2" result="b"/>
    <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
  </filter>
</defs>`;

const head = `<path fill="#000" d="M18,80 C18,54 23,43 29,36 L26,12 Q27,6 33,9 L54,31 C60,30 68,30 74,31 L95,9 Q101,6 102,12 L99,36 C105,43 110,54 110,80 C110,102 90,114 64,114 C38,114 18,102 18,80 Z"/>`;
const body = `<path fill="#000" d="M32,104 C27,116 26,128 26,128 L102,128 C102,128 101,116 96,104 Z"/>`;
const innerEars = `<path fill="#161616" d="M32,16 L50,33 L35,40 Z M96,16 L78,33 L93,40 Z"/>`;
const cat = body + head + innerEars;

const eyesOpen = (dx = 0, dy = 0) => `<g filter="url(#glow)">
  <circle cx="${46 + dx}" cy="${77 + dy}" r="10" fill="${CY}"/><circle cx="${82 + dx}" cy="${77 + dy}" r="10" fill="${CY}"/>
</g>
<circle cx="${47 + dx}" cy="${78 + dy}" r="4.5" fill="#06303a"/><circle cx="${83 + dx}" cy="${78 + dy}" r="4.5" fill="#06303a"/>
<circle cx="${43 + dx}" cy="${73 + dy}" r="2.6" fill="#fff"/><circle cx="${79 + dx}" cy="${73 + dy}" r="2.6" fill="#fff"/>`;
const eyesHappy = `<g filter="url(#glow)" fill="none" stroke="${CY}" stroke-width="4.5" stroke-linecap="round">
  <path d="M37,80 Q46,69 55,80"/><path d="M73,80 Q82,69 91,80"/></g>`;
const eyesSleepy = `<g filter="url(#glow)" fill="none" stroke="${CY}" stroke-width="4.5" stroke-linecap="round">
  <path d="M37,76 Q46,84 55,76"/><path d="M73,76 Q82,84 91,76"/></g>`;
const eyesSmirk = `<g filter="url(#glow)"><path fill="${CY}" d="M36,74 L56,74 Q56,86 46,86 Q36,86 36,74 Z"/><path fill="${CY}" d="M72,74 L92,74 Q92,86 82,86 Q72,86 72,74 Z"/></g>
<circle cx="49" cy="79" r="3.6" fill="#06303a"/><circle cx="85" cy="79" r="3.6" fill="#06303a"/>`;
const eyesUp = `<g filter="url(#glow)"><circle cx="46" cy="77" r="10" fill="${CY}"/><circle cx="82" cy="77" r="10" fill="${CY}"/></g>
<circle cx="50" cy="72" r="4.5" fill="#06303a"/><circle cx="78" cy="72" r="4.5" fill="#06303a"/>
<circle cx="42" cy="74" r="2.4" fill="#fff"/><circle cx="78" cy="80" r="0" fill="#fff"/>`;
const eyesSqueeze = `<g filter="url(#glow)" fill="none" stroke="${CY}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M38,71 L53,78 L38,85"/><path d="M90,71 L75,78 L90,85"/></g>`;
const mouth = `<path d="M57,92 q3.5,4 7,0 q3.5,4 7,0" fill="none" stroke="${CY}" stroke-width="2.4" stroke-linecap="round" filter="url(#glow)"/>`;
const blush = `<ellipse cx="33" cy="90" rx="7" ry="3.5" fill="#ff7aa8" opacity=".65"/><ellipse cx="95" cy="90" rx="7" ry="3.5" fill="#ff7aa8" opacity=".65"/>`;
const paw = (x: number, y: number) => `<ellipse cx="${x}" cy="${y}" rx="11" ry="9" fill="#000"/>
<g fill="#5c6370"><ellipse cx="${x}" cy="${y + 2}" rx="4.2" ry="3.4"/><circle cx="${x - 5.5}" cy="${y - 4}" r="2"/><circle cx="${x}" cy="${y - 6}" r="2"/><circle cx="${x + 5.5}" cy="${y - 4}" r="2"/></g>`;
const FLAKE_D = "M0,-10 V10 M-8.7,-5 L8.7,5 M-8.7,5 L8.7,-5 M-3,-7 L0,-10 L3,-7 M-3,7 L0,10 L3,7";
const flake = (x: number, y: number, s: number, c = "#dff7ff") => `<g transform="translate(${x},${y}) scale(${s})" stroke-linecap="round" stroke-linejoin="round" fill="none">
  <path d="${FLAKE_D}" stroke="#1d5a78" stroke-width="5"/><path d="${FLAKE_D}" stroke="${c}" stroke-width="2.2"/></g>`;

// Sits between the ears, slightly tilted, and flops over to the right so the
// pompom hangs beside the head instead of sticking straight up off the frame.
const santaHat = `<g transform="rotate(-8 64 44)">
  <path fill="#e5394f" d="M36,46 C34,28 46,14 64,12 C80,10 94,16 102,28 C108,37 112,48 111,60 L103,58 C102,50 99,43 94,39 C92,42 92,45 92,46 Z"/>
  <path fill="#b82a3e" d="M94,39 C99,43 102,50 103,58 L111,60 C111,52 109,44 104,36 C101,36 97,37 94,39 Z"/>
  <path fill="#f05a6e" opacity=".55" d="M46,40 C46,28 54,19 66,17 C58,22 53,30 52,41 Z"/>
  <circle cx="107" cy="63" r="8.5" fill="#fff6f6" stroke="#e4d8d8" stroke-width="1.5"/>
  <path d="M30,50 Q64,34 98,48" fill="none" stroke="#e4d8d8" stroke-width="15" stroke-linecap="round"/>
  <path d="M30,48 Q64,32 98,46" fill="none" stroke="#fff6f6" stroke-width="12" stroke-linecap="round"/>
</g>`;
const BAND = "M26,98 C40,108 88,108 102,98 L104,111 C88,121 40,121 24,111 Z";
const TAIL = "M78,110 L92,109 L97,128 L80,128 Z";
const scarf = `<defs><clipPath id="band"><path d="${BAND}"/></clipPath><clipPath id="tail"><path d="${TAIL}"/></clipPath></defs>
<path fill="#e5394f" d="${BAND}"/>
<g clip-path="url(#band)" fill="#2fae66"><rect x="36" y="90" width="7" height="40"/><rect x="52" y="90" width="7" height="40"/><rect x="68" y="90" width="7" height="40"/><rect x="84" y="90" width="7" height="40"/></g>
<path fill="#e5394f" d="${TAIL}"/>
<g clip-path="url(#tail)" fill="#2fae66"><rect x="70" y="114" width="40" height="5"/><rect x="70" y="122" width="40" height="5"/></g>`;
const mug = `<g transform="translate(64,108)">
  <path d="M22,-6 q12,0 12,10 q0,10 -12,10" fill="none" stroke="#f3f0ea" stroke-width="5"/>
  <rect x="-24" y="-14" width="48" height="34" rx="8" fill="#f3f0ea" stroke="#cfc6b6" stroke-width="1.5"/>
  <ellipse cx="0" cy="-12" rx="22" ry="5" fill="#7b4a2e"/>
  <path d="M-12,-2 h24" stroke="#e5394f" stroke-width="5" stroke-linecap="round"/>
  <g fill="none" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" opacity=".85">
    <path d="M-8,-22 q-4,-6 0,-12 q4,-6 0,-12"/><path d="M6,-22 q-4,-6 0,-12 q4,-6 0,-12"/></g>
</g>`;
const gift = `<g transform="translate(64,110)">
  <rect x="-26" y="-18" width="52" height="38" rx="5" fill="#e5394f"/>
  <rect x="-5" y="-18" width="10" height="38" fill="#ffd166"/><rect x="-26" y="-6" width="52" height="9" fill="#ffd166"/>
  <path d="M0,-18 C-14,-34 -26,-20 -10,-18 Z M0,-18 C14,-34 26,-20 10,-18 Z" fill="#ffd166"/>
</g>`;
const earmuffs = `<path d="M22,58 C24,24 104,24 106,58" fill="none" stroke="#ff8fb8" stroke-width="7" stroke-linecap="round"/>
<circle cx="20" cy="66" r="13" fill="#ffd6e6"/><circle cx="108" cy="66" r="13" fill="#ffd6e6"/>
<circle cx="20" cy="66" r="8" fill="#fff"/><circle cx="108" cy="66" r="8" fill="#fff"/>`;
const bulb = (x: number, y: number, c: string, r = 0) => `<g transform="translate(${x},${y}) rotate(${r})"><rect x="-2.5" y="-9" width="5" height="5" fill="#666"/><ellipse cx="0" cy="0" rx="5" ry="7" fill="${c}" filter="url(#glow)"/></g>`;
const lights = `<path d="M14,58 C34,72 50,52 64,64 C80,78 94,54 116,66" fill="none" stroke="#2f7a46" stroke-width="2.6"/>
<path d="M18,104 C38,94 52,112 66,100 C82,88 96,108 112,98" fill="none" stroke="#2f7a46" stroke-width="2.6"/>
${bulb(24, 69, "#ff5a6e", -20)}${bulb(44, 64, "#ffd166", 10)}${bulb(64, 70, "#4ade80", -5)}${bulb(86, 68, "#60a5fa", 15)}${bulb(106, 66, "#ff5a6e", -10)}
${bulb(28, 106, "#60a5fa", 15)}${bulb(50, 108, "#ff5a6e", -10)}${bulb(76, 98, "#ffd166", 10)}${bulb(100, 104, "#4ade80", -15)}`;
const snowball = `<circle cx="100" cy="100" r="15" fill="#f4fbff" stroke="#a9c7d6" stroke-width="2"/><path d="M90,96 q5,-6 12,-4" stroke="#cfe6f2" stroke-width="2.5" fill="none" stroke-linecap="round"/>`;
const snowCap = `<path fill="#f4fbff" d="M30,46 C40,36 52,40 60,36 C70,32 80,40 92,36 C100,34 104,42 100,48 C90,44 80,50 66,46 C52,44 42,52 30,46 Z"/>`;
const text = (t: string, x: number, y: number, r = -12) => `<text x="${x}" y="${y}" transform="rotate(${r} ${x} ${y})" font-family="Arial Black, Arial, sans-serif" font-weight="900" font-size="22" fill="${CY}" filter="url(#glow)">${t}</text>`;
const SHIVER_D = "M6,70 l7,-4 M5,84 l8,0 M6,98 l7,4 M122,70 l-7,-4 M123,84 l-8,0 M122,98 l-7,4";
const shiver = `<g stroke-linecap="round" fill="none"><path d="${SHIVER_D}" stroke="#1d5a78" stroke-width="5.5"/><path d="${SHIVER_D}" stroke="#9fdfff" stroke-width="3"/></g>`;
const teeth = `<rect x="52" y="90" width="24" height="10" rx="3" fill="#fff"/><path d="M58,90 v10 M64,90 v10 M70,90 v10" stroke="#9aa" stroke-width="1.2"/>`;
const icicles = `<path fill="#bfeaff" d="M40,113 l3,9 l3,-9 Z M58,114 l3,11 l3,-11 Z M76,113 l3,8 l3,-8 Z"/>`;
const tree = `<g transform="translate(98,84)">
  <path fill="#1f8a4c" d="M0,-34 L16,-8 L8,-8 L20,10 L-20,10 L-8,-8 L-16,-8 Z"/>
  <rect x="-4" y="10" width="8" height="10" fill="#7b4a2e"/>
  <path d="M0,-42 l2.5,5 5.5,.8 -4,3.9 .9,5.5 -4.9,-2.6 -4.9,2.6 .9,-5.5 -4,-3.9 5.5,-.8 Z" fill="#ffd166" filter="url(#glow)"/>
  <circle cx="-6" cy="-2" r="2.6" fill="#ff5a6e"/><circle cx="7" cy="2" r="2.6" fill="#60a5fa"/><circle cx="2" cy="-16" r="2.4" fill="#ffd166"/>
</g>`;

const EMOJI: Record<string, string> = {
  santa: cat + santaHat + eyesHappy + mouth + blush,
  scarf: cat + scarf + eyesOpen() + blush + mouth,
  cocoa: cat + eyesHappy + blush + mouth + paw(38, 104) + paw(90, 104) + mug,
  snowball: cat + eyesSmirk + mouth + paw(100, 112) + snowball,
  cold: cat + snowCap + eyesSqueeze + teeth + icicles + shiver + flake(16, 30, 0.8) + flake(112, 108, 0.7),
  gift: cat + eyesOpen() + blush + mouth + paw(36, 106) + paw(92, 106) + gift,
  snowflake: cat + eyesUp + mouth + flake(64, 60, 0.9, "#ffffff") + flake(18, 24, 0.6) + flake(110, 26, 0.5),
  lights: cat + eyesOpen(0, 2) + mouth + lights,
  earmuffs: cat + earmuffs + eyesSleepy + blush + text("z", 98, 30, -10) + text("z", 108, 16, -10),
  tree: cat + eyesHappy + blush + mouth + tree,
  wave: cat + santaHat + eyesOpen() + mouth + paw(104, 92) + flake(16, 104, 0.7),
};

const order = Object.keys(EMOJI);
const pngs: Buffer[] = [];
for (const name of order) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="512" height="512">${defs}${EMOJI[name]}</svg>`;
  await sharp(Buffer.from(svg)).resize(128, 128).webp({ quality: 90, alphaQuality: 100 }).toFile(`${outDir}/${name}.webp`);
  pngs.push(await sharp(Buffer.from(svg)).resize(160, 160).png().toBuffer());
}
if (!sheetPath) {
  console.log(order.join(" "));
  process.exit(0);
}
// Preview: each on a dark and a light tile, like the chat on both kinds of theme.
const cols = order.length;
const tiles = [];
for (let i = 0; i < cols; i++) {
  tiles.push({ input: pngs[i], left: i * 170 + 5, top: 5 });
  tiles.push({ input: pngs[i], left: i * 170 + 5, top: 175 });
}
await sharp({ create: { width: cols * 170, height: 340, channels: 4, background: "#170a0d" } })
  .composite([
    { input: { create: { width: cols * 170, height: 170, channels: 4, background: "#f7f2f3" } }, left: 0, top: 170 },
    ...tiles,
  ])
  .png()
  .toFile(sheetPath);
console.log(order.join(" "));
