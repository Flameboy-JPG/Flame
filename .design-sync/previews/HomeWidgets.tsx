import { HomeWidgets, SiteFrame } from "cherri-v3";

// A new visitor's row: the clock alone.
export const Default = () => (
  <SiteFrame site="cherri" style={{ height: 260 }}>
    <HomeWidgets />
  </SiteFrame>
);

export const Light = () => (
  <SiteFrame site="cherri" theme="light" style={{ height: 260 }}>
    <HomeWidgets />
  </SiteFrame>
);
