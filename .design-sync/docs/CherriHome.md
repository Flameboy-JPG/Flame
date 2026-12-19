---
category: Homepages
---
Cherri's whole new-tab page as the site ships it: the CSS wordmark, a random splash line, the search pill, shortcut tiles, the online and Discord chips, the widgets row, a testimonial marquee and the dot-grid backdrop.

```jsx
const { SiteFrame, CherriHome } = window.CherriFern;

<SiteFrame site="cherri" style={{ height: 800 }}>
  <CherriHome />
</SiteFrame>
```

- No props. Shortcuts, widgets and wallpaper come from the visitor's saved settings (localStorage); a new visitor gets Games, AI, Music, Chat and Hellfire, and the clock widget.
- It must be inside a `SiteFrame`. Its layers are `fixed inset-0`, so it fills the frame.
- Top to bottom: `h1.home-wordmark` (empty: the word is drawn by CSS), the splash `p`, the search `form`, the shortcut row (56px `rounded-2xl` tiles, then dashed "Add" and "All Apps"), two `h-9 rounded-pill` chips, `HomeWidgets`, `Testimonials`. Behind: `DotGrid`. Bottom right: `LatencyDisplay`.
- Outside the site, three things stay at rest: the online chip reads "Checking who's online...", and the testimonial avatars and the Hellfire tile's icon do not load (they are files on the site).

**Redesigning it.** This component is the finished, working page and cannot be restyled from outside. Start from `CherriHomePage` instead: the whole screen, shell included, as flat markup to copy and change (`guidelines/docs/homepage-source/cherri-built.md`). This page's own source, for its logic, is `guidelines/docs/homepage-source/cherri-home.md`.
