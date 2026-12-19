import { DotGrid, SiteFrame } from "cherri-v3";

// As the home draws it.
export const Home = () => (
  <SiteFrame site="cherri" style={{ height: 280 }}>
    <DotGrid dotSize={2} gap={32} baseColor="#ffffff10" className="z-0 fixed" />
  </SiteFrame>
);

export const Dense = () => (
  <SiteFrame site="cherri" style={{ height: 280 }}>
    <DotGrid dotSize={3} gap={16} baseColor="#ffffff24" className="z-0 fixed" />
  </SiteFrame>
);

export const Accent = () => (
  <SiteFrame site="cherri" style={{ height: 280 }}>
    <DotGrid dotSize={2} gap={24} baseColor="#ff6b8b66" className="z-0 fixed" />
  </SiteFrame>
);
