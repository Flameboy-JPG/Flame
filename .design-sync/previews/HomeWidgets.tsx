import { HomeWidgets, SiteFrame } from "flame-v3";

// A new visitor's row: the clock alone.
export const Default = () => (
  <SiteFrame site="flame" style={{ height: 260 }}>
    <HomeWidgets />
  </SiteFrame>
);

export const Light = () => (
  <SiteFrame site="flame" theme="light" style={{ height: 260 }}>
    <HomeWidgets />
  </SiteFrame>
);
