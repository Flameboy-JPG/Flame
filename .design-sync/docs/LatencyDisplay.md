---
category: Parts
---
The faint two-line readout in the bottom-right corner of Cherri's home: how long the page took to load and the build's version.

```jsx
const { SiteFrame, LatencyDisplay } = window.CherriFern;

<SiteFrame site="cherri" style={{ height: 200 }}>
  <LatencyDisplay />
</SiteFrame>
```

- No props. It is `fixed right-5 bottom-5`, 25% opacity, and takes no pointer events, so inside a `SiteFrame` it sits in the frame's corner.
- `CherriHome` already includes it: add it only to a page you compose yourself.
