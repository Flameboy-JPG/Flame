let root: ShadowRoot | HTMLElement = document.body;

export function setAppRoot(next: ShadowRoot | HTMLElement): void {
  root = next;
}

export function appRoot(): ShadowRoot | HTMLElement {
  return root;
}

// The closed shadow retargets events seen by window/document listeners to the
// host, so e.target can never identify what the user actually focused. The
// ShadowRoot reference is the only way back in.
export function deepActiveElement(): Element | null {
  return root instanceof ShadowRoot ? root.activeElement : document.activeElement;
}
