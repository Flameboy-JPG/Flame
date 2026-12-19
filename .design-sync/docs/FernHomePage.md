---
category: Built pages
---
Fern's whole home screen, built: the shell (sidebar of tabs and links, top bar with the address pill, the rounded content panel) around the new tab, drawn from the exact markup the site's own build renders at 1440x900.

```jsx
const { FernHomePage } = window.CherriFern;

<FernHomePage />
```

- **Start here to redesign Fern's home.** Its markup is in `guidelines/docs/homepage-source/fern-built.md` as flat HTML with the real class strings: copy it and change it. It needs this system's stylesheet and no script.
- A still picture, 1440x900, of one moment: nothing is clickable, the dock does not grow, and markup the site hides at this width is not in it. Only the starfield is live: the real `Starfield` is mounted where the site's canvas stood. Scale it with a CSS `transform` to show it smaller.
- It shows what a new visitor to Fern sees: Fern's own default shortcuts with their favicons, signed out.
- It needs no `SiteFrame`: its own outer `<div>` carries the theme, radii and font. `className` and `style` go on a wrapper around that.
- For a new tab that works (typing, the dock, the starfield) use `FernNewTab` inside a `SiteFrame`; it has no shell around it.
