---
category: Built pages
---
Cherri's whole home screen, built: the browser shell (icon sidebar, tab strip, toolbar with the address bar and media controls) around the new tab, drawn from the exact markup the site's own build renders at 1440x900.

```jsx
const { CherriHomePage } = window.CherriFern;

<CherriHomePage />
```

- **Start here to redesign Cherri's home.** Its markup is in `guidelines/docs/homepage-source/cherri-built.md` as flat HTML with the real class strings: copy it and change it. It needs this system's stylesheet and no script.
- A still picture, 1440x900, of one moment: nothing is clickable, the clock and the splash line are the ones it was taken with, and markup the site hides at this width is not in it. Only the dot-grid backdrop is live: the real `DotGrid` is mounted where the site's canvas stood. Scale it with a CSS `transform` to show it smaller.
- It needs no `SiteFrame`: its own outer `<div>` carries the theme, radii and font. `className` and `style` go on a wrapper around that.
- For a new tab that works (typing, tiles, widgets) use `CherriHome` inside a `SiteFrame`; it has no shell around it.
