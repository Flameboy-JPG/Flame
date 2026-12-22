import { SiteFrame, Starfield } from "flame-v3";

export const Mint = () => (
  <SiteFrame site="fern" style={{ height: 360 }}>
    <Starfield />
  </SiteFrame>
);

export const Midnight = () => (
  <SiteFrame site="fern" theme="midnight" style={{ height: 360 }}>
    <Starfield />
  </SiteFrame>
);
