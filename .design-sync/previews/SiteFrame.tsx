import { FERN_UI, SiteFrame } from "cherri-v3";

// The same markup in each frame: what changes is the frame's theme, radii and
// font. Both sites draw their controls from FERN_UI (Cherri wears it squarer).
const Sample = () => (
  <div style={{ padding: 24, maxWidth: 380 }}>
    <div className={FERN_UI.CARD}>
      <p className="mb-3 text-sm font-semibold text-(--bright-text)">Add shortcut</p>
      <label className={FERN_UI.FIELD_LABEL}>Name</label>
      <input className={FERN_UI.INPUT} placeholder="YouTube" />
      <div className="mt-3 flex items-center gap-2">
        <button type="button" className={FERN_UI.BTN_PRIMARY}>
          Add
        </button>
        <button type="button" className={FERN_UI.BTN_SECONDARY}>
          Cancel
        </button>
        <span className={FERN_UI.ACCENT_TAG}>NEW</span>
      </div>
    </div>
  </div>
);

export const Cherri = () => (
  <SiteFrame site="cherri" style={{ height: 240 }}>
    <Sample />
  </SiteFrame>
);

export const Fern = () => (
  <SiteFrame site="fern" style={{ height: 240 }}>
    <Sample />
  </SiteFrame>
);

export const CherriLight = () => (
  <SiteFrame site="cherri" theme="light" style={{ height: 240 }}>
    <Sample />
  </SiteFrame>
);

export const FernNord = () => (
  <SiteFrame site="fern" theme="nord" style={{ height: 240 }}>
    <Sample />
  </SiteFrame>
);
