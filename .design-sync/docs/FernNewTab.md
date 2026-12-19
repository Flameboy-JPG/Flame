---
category: Homepages
---
Fern's whole new-tab page as the site ships it: the script wordmark, a search pill and a dock of shortcuts over a starfield, and nothing else.

```jsx
const { SiteFrame, FernNewTab } = window.CherriFern;

<SiteFrame site="fern" style={{ height: 800 }}>
  <FernNewTab />
</SiteFrame>
```

- No props. The shortcut list comes from the visitor's saved settings (localStorage) and is the same list Cherri's home reads.
- It must be inside a `SiteFrame`. Use `site="fern"`: the pills and the Google Sans Flex face come from the frame.
- Top to bottom, centred with `gap-8`: `h1.home-wordmark-script` (empty: "fern" is drawn by CSS in Euphoria Script, loaded from Google Fonts), the search `form` (`rounded-pill bg-(--bg-2)/80`, a 32px accent send button), then `Dock` with the shortcuts, a separator and the edit button. Behind: `Starfield`, unless a wallpaper is set.
- It enters once: the column fades down from `y: -10`, its children on a 0.065s stagger, the wordmark from a blur.
- The dock here shows the saved shortcut list, or Cherri's defaults (Games, AI, Music, Chat, Hellfire): this bundle is built as Cherri. Fern's own defaults, with their favicons, are in `FernHomePage`.

**Redesigning it.** This component is the finished, working page and cannot be restyled from outside. Start from `FernHomePage` instead: the whole screen, shell included, as flat markup to copy and change (`guidelines/docs/homepage-source/fern-built.md`). This page's own source, for its logic, is `guidelines/docs/homepage-source/fern-new-tab.md`.
