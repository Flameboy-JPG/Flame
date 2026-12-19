import { useEffect, useRef } from "react";
import { appRoot } from "../lib/app-root";
import { isTypingElement } from "../lib/domTags";
import { applyCloak, onSettingsChange, openInAboutBlank, readSettings } from "../lib/settings";
import { CLOUD_SAVE_RESTORED } from "../lib/cloudSave";
import { viewAs } from "../lib/viewAs";
import { allowLeave } from "../lib/shellNavigate";

function isTypingTarget(el: EventTarget | null): boolean {
  return isTypingElement(el as HTMLElement | null);
}

export function useCloaking(): void {
  const settings = readSettings();

  useEffect(() => {
    applyCloak(settings.cloak);
  }, [settings.cloak]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    // Followed live: read once at render, the toggle did nothing until a
    // reload. Re-read rather than taken from the event, for the same reasons
    // as the panic key below.
    const sync = () => {
      if (readSettings().confirmBeforeLeave) window.addEventListener("beforeunload", onBeforeUnload);
      else window.removeEventListener("beforeunload", onBeforeUnload);
    };
    sync();
    const off = onSettingsChange(sync);
    window.addEventListener(CLOUD_SAVE_RESTORED, sync);
    return () => {
      off();
      window.removeEventListener(CLOUD_SAVE_RESTORED, sync);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, []);

  const triggered = useRef(false);
  useEffect(() => {
    // A view-as window carries someone else's settings; theirs must not
    // move it into about:blank or send it to their panic site.
    if (!settings.autoCoverFrame || triggered.current || viewAs) return;
    if (window.self !== window.top) return;
    triggered.current = true;
    openInAboutBlank(location.href, settings.panicUrl || undefined);
  }, [settings.autoCoverFrame, settings.panicUrl]);
}

export function usePanicKeyInRoot(): void {
  useEffect(() => {
    // Read once and kept current, not per keypress: the settings blob can
    // carry a multi-MB wallpaper data URL, and parsing it on every keystroke
    // made typing in chat lag on Chromebooks.
    let s = readSettings();
    // Re-read rather than trusting the event payload: an import hands over a
    // partial object, and a cloud-save pull writes the key directly with no
    // settings event at all.
    const refresh = () => {
      s = readSettings();
    };
    const off = onSettingsChange(refresh);
    window.addEventListener(CLOUD_SAVE_RESTORED, refresh);
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!s.panicKey || e.key !== s.panicKey) return;
      if (isTypingTarget(e.target)) return;
      if (document.body.dataset.cherriModalOpen === "true") return;
      if (!s.panicUrl) return;
      e.preventDefault();
      allowLeave();
      try {
        window.top!.location.href = s.panicUrl;
      } catch {
        window.location.href = s.panicUrl;
      }
    };
    const root = appRoot();
    root.addEventListener("keydown", onKey as EventListener, true);
    return () => {
      off();
      window.removeEventListener(CLOUD_SAVE_RESTORED, refresh);
      root.removeEventListener("keydown", onKey as EventListener, true);
    };
  }, []);
}
