import { Suspense, lazy, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { motion, AnimatePresence } from "motion/react";
import { CLOUD_SAVE_RESTORED } from "../lib/cloudSave";
import { getSessionToken } from "../lib/session";
import { FERN, NAME } from "../lib/brand";
import { SCHEME } from "../lib/internalPages";
import { launchQuery } from "../lib/assetUrl";
import {
  Sparkles,
  MessagesSquare,
  Music,
  Palette,
  ArrowRight,
  Check,
  X,
  UserPlus,
} from "lucide-react";

const KEY = "cherri_onboarded";

// Fern draws the tour as a stepper of its own. Lazy and behind the build-time
// global, so Cherri's bundle never carries it. The brand and not the look:
// Cherri wearing the look keeps its own welcome.
const FernTour = __FERN_BRAND__ ? lazy(() => import("../v2/Tour")) : null;

// /p too: someone opening a friend's game link has come to play, right now.
// /legal is where the browser check's gate sends someone who asked to read
// the privacy policy or the terms: that is what they came for.
const SUPPRESSED_ROUTES = new Set(["/login", "/reset", "/p", "/legal"]);

interface Step {
  icon: React.ReactNode;
  /** One word for the track of Fern's stepper. */
  short: string;
  title: string;
  body: string;
  cta?: { label: string; href: string };
  /** Promotes the CTA to the accent button and drops the plain Next, for
   * steps where following the link is the whole point. */
  ctaPrimary?: boolean;
}

const STEPS: Step[] = [
  {
    icon: <Sparkles size={FERN ? 16 : 22} className="text-(--accent)" />,
    short: "Welcome",
    title: `Welcome to ${NAME}`,
    body:
      "A browser, a music player, some games, and a chat all in one tab. Take 30 seconds to get comfortable.",
  },
  {
    icon: <MessagesSquare size={FERN ? 16 : 22} className="text-(--accent)" />,
    short: "Chat",
    title: "Say hi in chat",
    body:
      "Text channels and voice rooms live under Chat. Add someone as a friend from their profile and you'll see what they're up to in real time.",
    cta: { label: "Open chat", href: SCHEME + "chat" },
  },
  {
    icon: <Music size={FERN ? 16 : 22} className="text-(--accent)" />,
    short: "Play",
    title: "Play something",
    body:
      "The full Tidal catalog lives under Music. Games has retro emulators and web games. Everything streams instantly.",
    cta: { label: "Open music", href: SCHEME + "music" },
  },
  {
    icon: <Palette size={FERN ? 16 : 22} className="text-(--accent)" />,
    short: "Style",
    title: "Make it yours",
    body:
      "Pick a theme, drop in a background, or set a custom Google Font from Settings. While you're there, add a recovery email on your profile so you never get locked out.",
  },
];

// Only shown to signed-out visitors, as the last thing they read. Everything
// the tour just described needs an account, so this is where the pitch lands.
const SIGNUP_STEP: Step = {
  icon: <UserPlus size={FERN ? 16 : 22} className="text-(--accent)" />,
  short: "Account",
  title: "Grab a username",
  body:
    "An account keeps your saves, playlists, and friends wherever you sign in, and it's what gets you into chat. Takes about ten seconds and an email is optional.",
  cta: { label: "Create account", href: SCHEME + "login?register=1" },
  ctaPrimary: true,
};

export default function Onboarding({ onNavigate }: { onNavigate?: (url: string) => void }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const navigate = useNavigate();
  const { pathname } = useLocation();

  // Shown to signed-out visitors too — it's the pitch for what Cherri is,
  // so it has to land before anyone decides whether to make an account.
  // Suppressed only on the auth pages, where a modal over the form would
  // block the thing the tour is trying to talk you into.
  const suppressed = SUPPRESSED_ROUTES.has(pathname);

  const [signedIn, setSignedIn] = useState(true);

  useEffect(() => {
    if (suppressed) return;
    try {
      setSignedIn(!!getSessionToken());
      if (localStorage.getItem(KEY) !== "1") setOpen(true);
    } catch {
      /* private mode etc, just skip */
    }
  }, [suppressed]);

  const steps = signedIn ? STEPS : [...STEPS, SIGNUP_STEP];

  // The cloud save restores localStorage a moment after load, so someone
  // who finished the tour on another device briefly looks new. Close it
  // again once their real state lands.
  useEffect(() => {
    const onRestored = () => {
      try {
        if (localStorage.getItem(KEY) === "1") setOpen(false);
      } catch {
        /* ignore */
      }
    };
    window.addEventListener(CLOUD_SAVE_RESTORED, onRestored);
    return () => window.removeEventListener(CLOUD_SAVE_RESTORED, onRestored);
  }, []);

  // Inside the browser shell, cherri:// URLs open a tab. Everywhere else
  // (e.g. /profile, where signup drops you) there's no shell, so hand the
  // URL to the shell as its launch target instead.
  const go = (href: string) => {
    // Plain app routes (the signup CTA) are ordinary navigations — they
    // aren't shell tabs and must not be wrapped in ?w=.
    if (href.startsWith("/")) return navigate(href);
    if (onNavigate) return onNavigate(href);
    if (window.__cherriNavigate) return window.__cherriNavigate(href);
    navigate(`/?${launchQuery(href)}`);
  };

  const finish = () => {
    try {
      localStorage.setItem(KEY, "1");
    } catch {
      /* ignore */
    }
    setOpen(false);
  };

  useEffect(() => {
    if (!open || suppressed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, suppressed]);

  const next = () => {
    if (step < steps.length - 1) setStep(step + 1);
    else finish();
  };

  const s = steps[step];

  if (__FERN_BRAND__ && FernTour)
    return (
      <Suspense fallback={null}>
        <AnimatePresence>
          {open && !suppressed && (
            <FernTour key="tour" steps={steps} step={step} setStep={setStep} finish={finish} go={go} />
          )}
        </AnimatePresence>
      </Suspense>
    );

  return (
    <AnimatePresence>
      {open && !suppressed && (
        <motion.div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={finish}
        >
          <motion.div
            onClick={(e) => e.stopPropagation()}
            initial={{ scale: 0.95, y: 12, opacity: 0 }}
            animate={{ scale: 1, y: 0, opacity: 1 }}
            exit={{ scale: 0.95, y: 12, opacity: 0 }}
            transition={{ type: "spring", duration: 0.4, bounce: 0.25 }}
            className="w-full max-w-md rounded-2xl border border-(--border-4) bg-(--bg-1) shadow-2xl"
          >
            <div className="flex items-center justify-between px-5 pt-4">
              <div className="flex items-center gap-1.5">
                {steps.map((_, i) => (
                  <span
                    key={i}
                    className={`h-1.5 rounded-full transition-all ${
                      i === step
                        ? "w-6 bg-(--accent)"
                        : i < step
                          ? "w-1.5 bg-(--accent)/60"
                          : "w-1.5 bg-(--bg-3)"
                    }`}
                  />
                ))}
              </div>
              <button
                type="button"
                onClick={finish}
                aria-label="Skip"
                className="rounded-md p-1.5 text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
              >
                <X size={14} />
              </button>
            </div>

            <div className="px-6 pt-4 pb-5">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-(--bg-2)">
                {s.icon}
              </div>
              <h2 className="text-lg font-semibold text-(--bright-text)">{s.title}</h2>
              <p className="mt-2 text-sm leading-relaxed text-(--text)">{s.body}</p>
            </div>

            <div className="flex items-center justify-between border-t border-(--border-4) px-5 py-3">
              <button
                type="button"
                onClick={finish}
                className="text-xs text-(--text-muted) hover:text-(--bright-text)"
              >
                Skip tour
              </button>
              <div className="flex items-center gap-2">
                {s.cta && !s.ctaPrimary && (
                  <button
                    type="button"
                    onClick={() => {
                      finish();
                      go(s.cta!.href);
                    }}
                    className="h-8 rounded-xl border border-(--border-4) px-3 text-xs font-medium text-(--text) hover:bg-(--bg-2) hover:text-(--bright-text)"
                  >
                    {s.cta.label}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (s.ctaPrimary && s.cta) {
                      finish();
                      go(s.cta.href);
                      return;
                    }
                    next();
                  }}
                  className="flex h-8 items-center gap-1 rounded-xl bg-(--accent) px-3 text-xs font-semibold text-black hover:brightness-110"
                >
                  {s.ctaPrimary && s.cta ? (
                    <>
                      {s.cta.label} <ArrowRight size={12} />
                    </>
                  ) : step === steps.length - 1 ? (
                    <>
                      Get started <Check size={12} />
                    </>
                  ) : (
                    <>
                      Next <ArrowRight size={12} />
                    </>
                  )}
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
