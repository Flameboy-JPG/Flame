---
category: Parts
---
Fern's row of round shortcut icons on a pill, which grow as the mouse nears them; the new tab's shortcuts.

```jsx
const { SiteFrame, Dock } = window.CherriFern;

<SiteFrame site="fern" style={{ height: 200 }}>
  <Dock
    items={[
      { key: "games", label: "Games", icon: <GamesIcon />, onClick: () => {} },
      { key: "music", label: "Music", icon: <MusicIcon />, onClick: () => {} },
      { key: "end", separator: true },
      { key: "edit", label: "Edit shortcuts", icon: <PencilIcon />, onClick: () => {} },
    ]}
  />
</SiteFrame>
```

- `items` is the whole dock, in order. An entry is a button (`key`, `label`, `icon`, `onClick`, optional `extra`) or `{ key, separator: true }`, a thin gap.
- `icon` is any node about 20px across; the button is a 44px `rounded-full bg-(--bg-3)` circle. `label` is the tooltip and the accessible name.
- `extra` is drawn over the icon and grows with it: a remove badge while editing.
- It sizes itself to its items; centre it with a flex parent. Below `sm` it wraps onto rows.
- The growth follows a mouse only, and is off under reduced motion.
