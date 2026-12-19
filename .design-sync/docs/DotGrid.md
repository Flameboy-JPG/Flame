---
category: Parts
---
Cherri's home backdrop: a still grid of small dots drawn once on a canvas.

```jsx
const { SiteFrame, DotGrid } = window.CherriFern;

<SiteFrame site="cherri" style={{ height: 400 }}>
  <DotGrid dotSize={2} gap={32} baseColor="#ffffff10" className="z-0 fixed" />
</SiteFrame>
```

- `dotSize` is a dot's diameter and `gap` the distance between dots, both in px; `baseColor` is any CSS colour (the home uses white at 6%).
- It fills its parent (`h-full w-full`) with 16px of padding; `className` positions it. The home passes `z-0 fixed` so it sits behind the page.
- It does not react to the pointer and takes no pointer events.
