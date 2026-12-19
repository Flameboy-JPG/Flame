---
category: Parts
---
The row of widgets on Cherri's home: a clock, a to-do list and notes, each a card the visitor can drag and resize.

```jsx
const { SiteFrame, HomeWidgets } = window.CherriFern;

<SiteFrame site="cherri" style={{ height: 400 }}>
  <HomeWidgets />
</SiteFrame>
```

- No props. Which widgets show, their sizes and what they hold come from the visitor's saved settings (localStorage); a new visitor has the clock alone.
- A card is `rounded-xl border border-(--border-4) bg-(--bg-2)/80 p-3` with a `text-[10px] uppercase` title; the row is three columns wide and centres itself.
- It brings its own top margin (`mt-6`) and width (`w-2xl`, centred). Widgets are switched on and off in Settings, not here. Place it under the page's main content, as the home does.
