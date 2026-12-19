---
category: Parts
---
Fern's new-tab backdrop: a canvas of slowly twinkling stars, a few constellations and the odd meteor, in the theme's own colours.

```jsx
const { SiteFrame, Starfield } = window.CherriFern;

<SiteFrame site="fern" style={{ height: 400 }}>
  <Starfield />
  <div className="relative">content over the stars</div>
</SiteFrame>
```

- No props. It is `absolute inset-0` and takes no pointer events: put it first in a positioned parent and give what sits over it `relative`.
- The only thing on Fern that loops. Use one per page, behind a new tab or an empty state, never behind text-heavy content.
