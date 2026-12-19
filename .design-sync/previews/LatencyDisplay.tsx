import { LatencyDisplay, SiteFrame } from "cherri-v3";

// Faint by design (25% opacity), in the frame's bottom-right corner.
export const Corner = () => (
  <SiteFrame site="cherri" style={{ height: 120 }}>
    <LatencyDisplay />
  </SiteFrame>
);
