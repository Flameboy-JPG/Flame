---
category: Parts
---
The faint two-line readout in the bottom-right corner of Flame's home: how long the page took to load and the build's version.

```jsx
const { SiteFrame, LatencyDisplay } = window.FlameFern;

<SiteFrame site="flame" style={{ height: 200 }}>
  <LatencyDisplay />
</SiteFrame>
```

- No props. It is `fixed right-5 bottom-5`, 25% opacity, and takes no pointer events, so inside a `SiteFrame` it sits in the frame's corner.
- `FlameHome` already includes it: add it only to a page you compose yourself.
