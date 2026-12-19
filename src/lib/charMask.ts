import { appRoot } from "./app-root";
import { tagIs } from "./domTags";
import { onSettingsChange, readSettings } from "./settings";

const HOMOGLYPHS: Record<string, string> = {
  a: "а", // Cyrillic а
  c: "с", // Cyrillic с
  e: "е", // Cyrillic е
  o: "о", // Cyrillic о
  p: "р", // Cyrillic р
  x: "х", // Cyrillic х
  y: "у", // Cyrillic у
  s: "ѕ", // Cyrillic ѕ
  i: "і", // Cyrillic і
  j: "ј", // Cyrillic ј
  h: "һ", // Cyrillic һ
  A: "А", // Cyrillic А
  B: "В", // Cyrillic В
  C: "С", // Cyrillic С
  E: "Е", // Cyrillic Е
  H: "Н", // Cyrillic Н
  K: "К", // Cyrillic К
  M: "М", // Cyrillic М
  O: "О", // Cyrillic О
  P: "Р", // Cyrillic Р
  T: "Т", // Cyrillic Т
  X: "Х", // Cyrillic Х
};

const ELIGIBLE = new Set(Object.keys(HOMOGLYPHS));
const REVERSE = new Map(Object.entries(HOMOGLYPHS).map(([k, v]) => [v, k]));

function maskText(text: string, level: number): string {
  if (level <= 0) return text;
  const ratio = level / 100;
  let out = "";
  for (const ch of text) {
    if (ELIGIBLE.has(ch) && Math.random() < ratio) {
      out += HOMOGLYPHS[ch];
    } else {
      out += ch;
    }
  }
  return out;
}

function unmaskText(text: string): string {
  let out = "";
  for (const ch of text) {
    out += REVERSE.get(ch) ?? ch;
  }
  return out;
}

const originals = new WeakMap<Text, string>();

function processNode(node: Text, level: number) {
  if (!node.data || !node.parentElement) return;
  if (tagIs(node.parentElement, "script", "style", "textarea", "input")) return;

  if (!originals.has(node)) {
    originals.set(node, unmaskText(node.data));
  }
  const original = originals.get(node)!;
  node.data = level > 0 ? maskText(original, level) : original;
}

function walkTextNodes(root: Node, level: number) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Text | null;
  while ((node = walker.nextNode() as Text | null)) {
    processNode(node, level);
  }
}

let currentLevel = 0;

export function startCharMask() {
  currentLevel = readSettings().charMaskLevel;

  const root = appRoot();
  if (currentLevel > 0) walkTextNodes(root, currentLevel);

  const observer = new MutationObserver((mutations) => {
    if (currentLevel <= 0) return;
    for (const mut of mutations) {
      if (mut.type === "characterData" && mut.target.nodeType === Node.TEXT_NODE) {
        const text = mut.target as Text;
        if (!originals.has(text)) {
          processNode(text, currentLevel);
        }
      }
      for (const added of mut.addedNodes) {
        if (added.nodeType === Node.TEXT_NODE) {
          processNode(added as Text, currentLevel);
        } else if (added.nodeType === Node.ELEMENT_NODE) {
          walkTextNodes(added, currentLevel);
        }
      }
    }
  });
  // Off is the default, and a subtree observer on the app root queues a
  // record for every DOM change in every pane, so it is attached only while
  // the mask is on. Nothing is lost while it is off: turning the mask on
  // walks the whole tree anyway.
  const watch = () => {
    if (currentLevel > 0) {
      observer.observe(root, { childList: true, subtree: true, characterData: true });
    } else {
      observer.disconnect();
    }
  };
  watch();

  onSettingsChange((s) => {
    const newLevel = s.charMaskLevel;
    if (newLevel === currentLevel) return;
    currentLevel = newLevel;
    walkTextNodes(root, currentLevel);
    watch();
  });
}
