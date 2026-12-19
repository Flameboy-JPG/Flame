import { FernNewTab, MotionGlobalConfig, SiteFrame } from "cherri-v3";

// A card is a still picture. The page fades in from opacity 0, and the capture
// harness freezes the clock, so without this it is photographed invisible.
MotionGlobalConfig.skipAnimations = true;

export const Mint = () => (
  <SiteFrame site="fern">
    <FernNewTab />
  </SiteFrame>
);

export const Midnight = () => (
  <SiteFrame site="fern" theme="midnight">
    <FernNewTab />
  </SiteFrame>
);

export const Light = () => (
  <SiteFrame site="fern" theme="light">
    <FernNewTab />
  </SiteFrame>
);
