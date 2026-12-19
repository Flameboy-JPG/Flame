---
category: Parts
---
Cherri's home marquee: a row of quote cards that scrolls sideways and pauses on hover.

```jsx
const { SiteFrame, Testimonials } = window.CherriFern;

<SiteFrame site="cherri" style={{ height: 200 }}>
  <div className="w-full mask-x-from-90% mask-x-to-100%">
    <Testimonials />
  </div>
</SiteFrame>
```

- No props: the 23 quotes are in the component.
- Each card is `h-30 w-80 rounded-xl border border-(--border-4) bg-(--bg-2) p-3`: avatar, name and role on one line, then up to three lines of quote.
- Give it the full width of the page; the home fades its two edges with `mask-x-from-90% mask-x-to-100%`.
- Outside the site the avatars do not load (they are files on the site); the rest of the card is as shipped.
