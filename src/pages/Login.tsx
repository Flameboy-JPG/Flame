import { Suspense, lazy, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useSearchParams, Link } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import { ArrowRight, User, Lock, Mail, X } from "lucide-react";
import { appRoot } from "../lib/app-root";
import { adoptDid } from "../lib/deviceId";
import { markChecked, runCheck } from "../lib/check";
import { deviceFields, primeDeviceToken } from "../lib/fingerprint";
import { createFormTrace } from "../lib/formTrace";
import { setSessionToken } from "../lib/session";
import { patchSettings, readSettings } from "../lib/settings";
import { confirmDialog } from "../lib/dialog";
import { FERN, NAME } from "../lib/brand";
import { BTN_ICON, BTN_PRIMARY, BTN_SECONDARY, ERROR_BANNER, INPUT, MODAL_BACKDROP, MODAL_PANEL, btnCta, btnDense } from "../lib/ui";

// Shown once, right after a successful sign-up. Nothing is stored: the Terms
// agreement is the record, this is only so the rules get read.
// No site name in here: both brands render it.
const HOUSE_RULES = [
  "Be kind. No harassment, bullying or hate.",
  "Nothing sexual or gory.",
  "Don't share anyone's private information.",
  "No spam or scams.",
  "Staff decide what breaks the rules. The full Terms are in Settings, under Legal.",
]
  .map((r) => `• ${r}`)
  .join("\n");

// Most of Login's visitors never open the legal text, so it isn't in this chunk.
// Caught here and not with ErrorBoundary: a chunk that won't load after a deploy
// must not take the form down, and importing the boundary would split it into a
// chunk of its own that every Cherri visitor then loads.
const LegalSection = lazy(() =>
  import("../components/Legal").catch(() => ({
    default: () => <div className={ERROR_BANNER}>This couldn't load. Reload the page to read it.</div>,
  })),
);

const AGE_REFUSED = `You need to be 13 or older to make a ${NAME} account.`;

// A court looks for whether a reasonable person would have seen the terms and
// understood that signing up accepts them. So the line names the button, sits
// right above it in body text rather than the muted hint color, and its links
// are underlined. Keep all of that when restyling it.
const LEGAL_LINK = "text-(--accent) underline underline-offset-2";

// A dialog and not a link away: the form sits in a tab on Cherri and in the
// sign-in dialog on Fern, and leaving it would lose what has been typed.
function LegalDialog({ doc, onClose }: { doc: "terms" | "privacy" | null; onClose: () => void }) {
  useEffect(() => {
    if (!doc) return;
    // Capture phase and stopped, so Escape closes this and not Fern's sign-in
    // dialog underneath, which listens in the bubble phase.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [doc, onClose]);

  return createPortal(
    <AnimatePresence>
      {doc && (
        <motion.div
          className={MODAL_BACKDROP.replace("z-50", "z-[100]")}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Legal"
            onClick={(e) => e.stopPropagation()}
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            className={`${MODAL_PANEL.replace("max-w-md", "max-w-lg")} flex max-h-[85vh] flex-col overflow-hidden`}
          >
            <div className="flex items-center gap-2 border-b border-(--border-4) px-4 py-3">
              <h2 className="flex-1 text-base font-semibold text-(--bright-text)">Legal</h2>
              <button type="button" autoFocus onClick={onClose} aria-label="Close" title="Close" className={BTN_ICON}>
                <X size={16} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              <Suspense fallback={null}>
                <LegalSection initial={doc} />
              </Suspense>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    appRoot(),
  );
}

// The word that switches between signing in and signing up. On Fern it alone
// answers a hover; the sentence before it stays as it is.
const SWAP_WORD = FERN
  ? "font-medium text-(--accent) underline-offset-4 group-hover/swap:underline"
  : "text-(--accent)";

export default function Login() {
  const navigate = useNavigate();
  
  
  // Read through the router, not window.location: inside a Cherri browser
  // tab this page runs on a memory router, where the address bar still
  // shows whatever the shell is on and carries none of our params.
  const [params] = useSearchParams();
  const nextParam = params.get("next");
  const next = nextParam && nextParam.startsWith("/") ? nextParam : "/profile";
  // ?register=1 opens straight on the signup form — the onboarding tour's
  // "Create account" button links here, and landing on the login form
  // would send new users looking for a link they just clicked past.
  const [isRegister, setIsRegister] = useState(params.get("register") === "1");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // Neither answer starts picked: a preselected "yes" is not a question.
  const [over13, setOver13] = useState<boolean | null>(null);
  const [ageBlocked, setAgeBlocked] = useState(() => readSettings().ageBlocked);
  const ageQuestionId = useId();
  const [legalDoc, setLegalDoc] = useState<"terms" | "privacy" | null>(null);
  const [{ snapshot, ...traceHandlers }] = useState(createFormTrace);
  // Collected while the person types, so a submit does not wait on it.
  useEffect(() => primeDeviceToken(), []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (isRegister) {
      if (ageBlocked) return;
      if (over13 === null) return setError("Tell us whether you're 13 or older.");
      if (!over13) {
        patchSettings({ ageBlocked: true });
        setAgeBlocked(true);
        return;
      }
    }
    setLoading(true);

    const endpoint = isRegister ? "/api/auth/register" : "/api/auth/login";
    const { fingerprint, hardware, d } = await deviceFields(snapshot(e));
    // `chk` is sent empty: it tells the server this build can do the browser
    // check, so it may ask for one.
    const payload: Record<string, string> = { username, password, fingerprint, hardware, d, chk: "" };
    if (isRegister && email.trim()) payload.email = email.trim();
    // The line above the button is the agreement. The server records one only
    // when told, so an account made on a build without that line gets asked.
    if (isRegister) payload.acceptTerms = "1";

    try {
      const send = async () => {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const text = await res.text();
        return { ok: res.ok, data: text ? JSON.parse(text) : {} };
      };
      let { ok, data } = await send();
      // The server asks for the browser check once the form itself is fine,
      // so a taken username never costs anyone a captcha. A check that could
      // not run at all (no pass) is sent again as a build without one would
      // send it, and the server decides whether that is enough. Someone who
      // closed the puzzle (null) is left with the server's "finish the check".
      if (!ok && (data.check === "signup" || data.check === "login")) {
        const pass = await runCheck(data.check, { d });
        if (pass !== null) {
          if (pass) payload.chk = pass;
          else delete payload.chk;
          ({ ok, data } = await send());
        }
      }
      // Before the error check: a refused sign-up still names this browser,
      // and the next attempt has to come from the same id.
      void adoptDid(data.did);

      if (!ok) {
        throw new Error(data.error || "Authentication failed");
      }

      if (data.token) {
        setSessionToken(data.token);
        if (payload.chk) markChecked();
        // The shell read the token once when it mounted. This is how it hears
        // of a sign-in made inside one of its tabs, instead of staying signed
        // out (no staff entries, no cloud save) until a manual reload.
        window.dispatchEvent(new Event("cherri:session"));
      }

      // Not awaited: the dialog sits over the page they land on.
      if (isRegister && data.token) {
        void confirmDialog({ title: "House rules", message: HOUSE_RULES, confirmText: "Got it", cancelText: null });
      }

      navigate(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    // Fern draws this inside its sign-in dialog's card, which already has the
    // background and the rounded corners; the card has no padding of its own.
    <div
      className={
        // The card is the Fern shell's. In a tab the form centres itself.
        typeof __FERN_SHELL__ !== "undefined" && __FERN_SHELL__
          ? "p-6 text-(--bright-text)"
          : "flex min-h-full items-center justify-center bg-(--bg) p-6 text-(--bright-text)"
      }
    >
      <div className={FERN ? "mx-auto w-full max-w-sm" : "w-full max-w-sm"}>
        <div className={FERN ? "mb-5" : "mb-9 text-center"}>
          <h1
            className={
              FERN
                ? "text-base font-semibold tracking-tight text-(--bright-text)"
                : "text-2xl font-semibold tracking-tight"
            }
          >
            {isRegister ? "Create your account" : "Welcome back"}
          </h1>
          <p
            className={
              FERN
                ? "mt-1 text-[13px] text-(--text-muted)"
                : "mt-1.5 text-sm text-(--text-muted)"
            }
          >
            {isRegister
              ? FERN
                ? `Join ${NAME}`
                : "Join cherri"
              : "Sign in to continue"}
          </p>
        </div>

        <form onSubmit={handleSubmit} {...traceHandlers} className="space-y-3">
          <div className="group relative">
            <User
              size={16}
              className="absolute left-4 top-1/2 -translate-y-1/2 text-(--text-muted) transition-colors group-focus-within:text-(--accent)"
            />
            <input
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className={
                FERN
                  ? `${INPUT} pl-10`
                  : "h-12 w-full rounded-2xl border border-(--border-4) bg-(--bg-2) pl-11 pr-4 text-sm text-(--bright-text) outline-none transition-colors placeholder:text-(--text-muted) focus:border-(--accent)"
              }
              placeholder="Username"
            />
          </div>

          {isRegister && (
            <div className="group relative">
              <Mail
                size={16}
                className="absolute left-4 top-1/2 -translate-y-1/2 text-(--text-muted) transition-colors group-focus-within:text-(--accent)"
              />
              <input
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={
                  FERN
                    ? `${INPUT} pl-10`
                    : "h-12 w-full rounded-2xl border border-(--border-4) bg-(--bg-2) pl-11 pr-4 text-sm text-(--bright-text) outline-none transition-colors placeholder:text-(--text-muted) focus:border-(--accent)"
                }
                placeholder="Email (optional, for password reset)"
              />
            </div>
          )}

          <div className="group relative">
            <Lock
              size={16}
              className="absolute left-4 top-1/2 -translate-y-1/2 text-(--text-muted) transition-colors group-focus-within:text-(--accent)"
            />
            <input
              type="password"
              required
              autoComplete={isRegister ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={
                FERN
                  ? `${INPUT} pl-10`
                  : "h-12 w-full rounded-2xl border border-(--border-4) bg-(--bg-2) pl-11 pr-4 text-sm text-(--bright-text) outline-none transition-colors placeholder:text-(--text-muted) focus:border-(--accent)"
              }
              placeholder="Password"
            />
          </div>

          {/* Fern keeps this by the field it is about, so the foot of the card
              is one line and not two links side by side. */}
          {FERN && !isRegister && (
            <div className="-mt-1 flex justify-end pr-1">
              <Link
                to="/reset"
                className="text-xs text-(--text-muted) transition-colors hover:text-(--bright-text)"
              >
                Forgot password?
              </Link>
            </div>
          )}

          {isRegister && !ageBlocked && (
            <div className="flex items-center justify-between gap-3 pl-1">
              <span id={ageQuestionId} className="text-sm text-(--text)">
                Are you 13 or older?
              </span>
              <div role="radiogroup" aria-labelledby={ageQuestionId} className="flex gap-1.5">
                {([["Yes", true], ["No", false]] as const).map(([label, value]) => (
                  <button
                    key={label}
                    type="button"
                    role="radio"
                    aria-checked={over13 === value}
                    onClick={() => setOver13(value)}
                    className={btnDense(over13 === value ? BTN_PRIMARY : BTN_SECONDARY)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {(error || (isRegister && ageBlocked)) && (
            <div
              className={
                FERN
                  ? ERROR_BANNER
                  : "rounded-2xl border border-rose-500/20 bg-rose-500/10 px-3 py-2.5 text-center text-xs font-medium text-rose-400"
              }
            >
              {isRegister && ageBlocked ? AGE_REFUSED : error}
            </div>
          )}

          {isRegister && !ageBlocked && (
            <p className="px-1 text-xs leading-relaxed text-(--text)">
              By clicking Sign up, you agree to our{" "}
              <button type="button" onClick={() => setLegalDoc("terms")} className={LEGAL_LINK}>
                Terms of Service
              </button>
              , including binding arbitration and a class action waiver, and acknowledge our{" "}
              <button type="button" onClick={() => setLegalDoc("privacy")} className={LEGAL_LINK}>
                Privacy Policy
              </button>
              .
            </p>
          )}

          <button
            type="submit"
            disabled={loading || (isRegister && ageBlocked)}
            className={
              FERN
                ? `${btnCta(BTN_PRIMARY)} flex w-full items-center justify-center gap-1.5`
                : "flex h-12 w-full items-center justify-center gap-1.5 rounded-2xl bg-(--accent) text-sm font-semibold text-black transition-all hover:brightness-110 disabled:opacity-50"
            }
          >
            {loading ? "Processing…" : isRegister ? "Sign up" : "Sign in"}
            {!loading && <ArrowRight size={15} />}
          </button>
        </form>

        <footer
          className={
            FERN
              ? "mt-5 text-center"
              : "mt-7 flex flex-col items-center gap-2 text-center"
          }
        >
          <button
            type="button"
            onClick={() => {
              setIsRegister(!isRegister);
              setError("");
            }}
            className={
              FERN
                ? "group/swap text-[13px] text-(--text-muted)"
                : "text-xs text-(--text-muted) transition-colors hover:text-(--bright-text)"
            }
          >
            {isRegister ? (
              <>
                Already have an account?{" "}
                <span className={SWAP_WORD}>Sign in</span>
              </>
            ) : (
              <>
                Don&apos;t have an account?{" "}
                <span className={SWAP_WORD}>Sign up</span>
              </>
            )}
          </button>
          {!FERN && !isRegister && (
            <Link
              to="/reset"
              className="text-xs text-(--text-muted) transition-colors hover:text-(--bright-text)"
            >
              Forgot password?
            </Link>
          )}
        </footer>
      </div>
      <LegalDialog doc={legalDoc} onClose={() => setLegalDoc(null)} />
    </div>
  );
}
