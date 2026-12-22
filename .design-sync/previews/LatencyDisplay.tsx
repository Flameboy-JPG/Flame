import { LatencyDisplay, SiteFrame } from "flame-v3";

// Faint by design (25% opacity), in the frame's bottom-right corner.
export const Corner = () => (
  <SiteFrame site="flame" style={{ height: 120 }}>
    <LatencyDisplay />
  </SiteFrame>
);
